/**
 * MSW 목 API 핸들러(임시 계약). 브라우저 워커와 테스트(msw/node)가 같은 핸들러를 쓴다.
 */
import { http, HttpResponse } from 'msw';
import {
  ACCOUNT_PATHS,
  ADMIN_MEMBER_PATHS,
  ADMIN_MENU_SETTINGS_PATHS,
  ADMIN_PERMISSION_PATHS,
  ADMIN_RAW_DATA_PATHS,
  ADMIN_REQUEST_PATHS,
  ADMIN_RESULT_PATHS,
  ADMIN_ZONES_PATH,
  API_BASE_URL,
  AUTH_PATHS,
  BIN_PATHS,
  DASHBOARD_PATHS,
  INSPECTION_REQUESTS_PATH,
} from '../api/config';
import {
  isAdminRole,
  type ApiErrorBody,
  type LoginRequest,
  type MenuAction,
  type Role,
} from '../api/types';
import { formatKst } from '../lib/kst';
import { ADMIN_RAW_DATA_PATH, ADMIN_REQUESTS_PATH, findMenuByPath } from '../routes/paths';
import {
  validatePasswordChange,
  validateProfileUpdate,
  validateSignup,
  validateTemporaryPasswordChange,
} from '../features/account/validation';
import type { FieldErrors } from '../components/form/formErrors';
import {
  binDetailFor,
  binFiltersFor,
  binListFor,
  createInspectionFor,
  hasBinsAction,
} from './binsMock';
import {
  dashboardBinHourlyFor,
  dashboardFiltersFor,
  dashboardSummaryFor,
  type MockDashboardOutcome,
} from './dashboardMock';
import { mockDb } from './db';
import type { MockAccount } from './fixtures';
import {
  adminZones,
  assignMemberZones,
  changeMemberRole,
  changeMemberStatus,
  createMember,
  deleteMember,
  issueTemporaryPassword,
  memberDetail,
  memberHistory,
  memberZones,
  searchMembers,
  updateMember,
} from './membersMock';
import {
  changePermission,
  createDelegation,
  listRoles,
  menuTree,
  rolePermissions,
  searchDelegations,
  searchHistory,
  updateDelegation,
  updateMenu,
} from './permissionsMock';
import { mockRawData, type MockRawOutcome } from './rawDataStore';
import {
  changeRequestStatusFor,
  requestDetailFor,
  requestListFor,
  type MockRequestsOutcome,
} from './requestsMock';
import { mockResults, type MockResultsOutcome } from './resultsStore';

export function apiUrl(path: string): string {
  return `${API_BASE_URL}${path}`;
}

function errorResponse(status: number, body: ApiErrorBody) {
  return HttpResponse.json(body, { status });
}

const noContent = () => new HttpResponse(null, { status: 204 });

const unauthorized = () =>
  errorResponse(401, { code: 'UNAUTHORIZED', message: '로그인이 필요합니다.' });

/** 관리자 역할·없는 아이디·틀린 비밀번호·다른 영역 계정 모두 같은 응답이다. */
const invalidCredentials = () =>
  errorResponse(401, {
    code: 'INVALID_CREDENTIALS',
    message: '아이디 또는 비밀번호가 올바르지 않습니다.',
  });

function isLoginRequest(value: unknown): value is LoginRequest {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.login_id === 'string' && typeof record.password === 'string';
}

async function readJson(request: Request): Promise<unknown> {
  return request.json().catch(() => null);
}

/** 본문에서 문자열 항목을 꺼낸다. 없거나 문자열이 아니면 빈 값(=필수 누락)으로 본다. */
function stringField(body: unknown, key: string): string {
  if (typeof body !== 'object' || body === null) return '';
  const value = (body as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : '';
}

/** 서버도 화면과 같은 규칙으로 다시 검사한다. 첫 오류 항목을 field로 돌려준다(400). */
function validationError(errors: FieldErrors<string>) {
  const [field, message] = Object.entries(errors)[0] as [string, string];
  return errorResponse(400, { code: 'VALIDATION_ERROR', message, field });
}

/** 로그인 영역 분리(R-1 ①②): 영역에 맞지 않는 역할은 비밀번호가 맞아도 401이고 세션을 만들지 않는다. */
function loginHandler(path: string, callKey: string, allowRole: (role: Role) => boolean) {
  return http.post(apiUrl(path), async ({ request }) => {
    const body = await readJson(request);
    mockDb.recordCall(callKey, body);
    const account = isLoginRequest(body) ? mockDb.authenticate(body.login_id, body.password) : null;
    if (!account || !allowRole(account.user.role)) return invalidCredentials();
    return HttpResponse.json(mockDb.signIn(account));
  });
}

type DashboardArea = keyof typeof DASHBOARD_PATHS;

/**
 * 대시보드 호출 기록 키(mockDb.recordCall·callCount·requestBodies).
 * 사용자 영역은 접두사 없이 `dashboard:<name>`, 관리자 영역은 `admin-dashboard:<name>`이다
 * (예: `dashboard:bin-hourly`, `admin-dashboard:summary`). 테스트에서 호출을 직접 기록할 때도
 * 문자열을 손으로 쓰지 말고 이 함수를 쓴다.
 */
export function dashboardCallKey(area: DashboardArea, name: 'filters' | 'summary' | 'bin-hourly') {
  return `${area === 'admin' ? 'admin-dashboard' : 'dashboard'}:${name}`;
}

/**
 * 대시보드 API의 인증·영역 확인. 미인증은 401, 영역에 맞지 않는 역할은 403이다.
 * 통과하면 현재 계정을 돌려준다.
 */
function dashboardAccount(area: DashboardArea): MockAccount | Response {
  const account = mockDb.currentAccount();
  if (!account) return unauthorized();
  if (isAdminRole(account.user.role) !== (area === 'admin')) {
    return errorResponse(403, { code: 'FORBIDDEN', message: '권한이 없습니다.' });
  }
  return account;
}

function outcomeResponse<T extends object>(outcome: MockDashboardOutcome<T>, successStatus = 200) {
  return outcome.ok
    ? HttpResponse.json(outcome.data, { status: successStatus })
    : errorResponse(outcome.status, outcome.body);
}

/** 대시보드(S3): 사용자·관리자 경로가 같은 형태로 응답하고, 사용자는 담당 구역만 집계한다. */
function dashboardHandlers(area: DashboardArea) {
  const paths = DASHBOARD_PATHS[area];
  return [
    http.get(apiUrl(paths.filters), () => {
      mockDb.recordCall(dashboardCallKey(area, 'filters'));
      const account = dashboardAccount(area);
      if (account instanceof Response) return account;
      return HttpResponse.json(dashboardFiltersFor(account));
    }),
    http.post(apiUrl(paths.summary), async ({ request }) => {
      const body = await readJson(request);
      mockDb.recordCall(dashboardCallKey(area, 'summary'), body);
      const account = dashboardAccount(area);
      if (account instanceof Response) return account;
      return outcomeResponse(dashboardSummaryFor(account, body));
    }),
    http.post(apiUrl(paths.binHourly), async ({ request }) => {
      const body = await readJson(request);
      mockDb.recordCall(dashboardCallKey(area, 'bin-hourly'), body);
      const account = dashboardAccount(area);
      if (account instanceof Response) return account;
      return outcomeResponse(dashboardBinHourlyFor(account, body));
    }),
  ];
}

type BinsArea = keyof typeof BIN_PATHS;

/**
 * 수거함 호출 기록 키. 사용자 영역은 `bins:<name>`, 관리자 영역은 `admin-bins:<name>`이다
 * (예: `bins:list`, `admin-bins:detail`, `bins:inspection-requests`).
 */
export function binsCallKey(area: BinsArea, name: 'filters' | 'list' | 'detail' | 'inspection-requests') {
  return `${area === 'admin' ? 'admin-bins' : 'bins'}:${name}`;
}

const forbidden = () => errorResponse(403, { code: 'FORBIDDEN', message: '권한이 없습니다.' });

/** 수거함 API의 인증·영역·메뉴 실행권 확인. 통과하면 현재 계정을 돌려준다. */
function binsAccount(area: BinsArea, action: 'read' | 'create'): MockAccount | Response {
  const account = dashboardAccount(area);
  if (account instanceof Response) return account;
  return hasBinsAction(account, area, action) ? account : forbidden();
}

/** 수거함 목록·상세(S4): 사용자·관리자 경로가 같은 형태로 응답하고, 사용자는 담당 구역만 본다. */
function binsHandlers(area: BinsArea) {
  const paths = BIN_PATHS[area];
  return [
    http.get(apiUrl(paths.filters), () => {
      mockDb.recordCall(binsCallKey(area, 'filters'));
      const account = binsAccount(area, 'read');
      if (account instanceof Response) return account;
      return HttpResponse.json(binFiltersFor(account));
    }),
    http.post(apiUrl(paths.list), async ({ request }) => {
      const body = await readJson(request);
      mockDb.recordCall(binsCallKey(area, 'list'), body);
      const account = binsAccount(area, 'read');
      if (account instanceof Response) return account;
      return outcomeResponse(binListFor(account, body));
    }),
    http.post(apiUrl(paths.detail), async ({ request }) => {
      const body = await readJson(request);
      mockDb.recordCall(binsCallKey(area, 'detail'), body);
      const account = binsAccount(area, 'read');
      if (account instanceof Response) return account;
      return outcomeResponse(binDetailFor(account, area, body));
    }),
  ];
}

/** 점검 요청 등록(사용자 영역만, 수거함 메뉴 create) */
const inspectionRequestHandler = http.post(apiUrl(INSPECTION_REQUESTS_PATH), async ({ request }) => {
  const body = await readJson(request);
  mockDb.recordCall(binsCallKey('user', 'inspection-requests'), body);
  const account = binsAccount('user', 'create');
  if (account instanceof Response) return account;
  return outcomeResponse(createInspectionFor(account, body), 201);
});

/** 회원 관리 메뉴 경로. 이 메뉴의 실행권으로 회원 관리 API 접근을 판정한다. */
const ADMIN_MEMBERS_MENU_PATH = '/admin/members';

type MemberCallName =
  | 'search'
  | 'create'
  | 'detail'
  | 'update'
  | 'status'
  | 'role'
  | 'delete'
  | 'temporary-password'
  | 'history'
  | 'zones'
  | 'zones:update';

/**
 * 관리자 회원 관리 호출 기록 키: `admin-members:<name>`(예: `admin-members:search`, `admin-members:zones:update`).
 * 구역 목록(`GET /api/v1/admin/zones`)은 `admin-zones`다.
 */
export function membersCallKey(name: MemberCallName): string {
  return `admin-members:${name}`;
}

export const ADMIN_ZONES_CALL_KEY = 'admin-zones';

/** 관리자 영역 API의 인증·역할 확인(user 403). 통과하면 현재 계정을 돌려준다. */
function adminAccount(): MockAccount | Response {
  return dashboardAccount('admin');
}

/** 회원 관리 API: 관리자 역할 + 회원 관리 메뉴의 action 실행권 */
function membersAccount(action: MenuAction): MockAccount | Response {
  const account = adminAccount();
  if (account instanceof Response) return account;
  const menu = findMenuByPath(mockDb.menusFor(account.user.role), ADMIN_MEMBERS_MENU_PATH);
  return menu?.actions.includes(action) ? account : forbidden();
}

function memberIdOf(params: Record<string, string | readonly string[] | undefined>): string {
  const value = params.memberId;
  return typeof value === 'string' ? value : '';
}

/** 회원 한 명의 경로 패턴(경로 매개변수 memberId). 화면 쪽 ADMIN_MEMBER_PATHS와 같은 경로다. */
const MEMBER_PATH = '/api/v1/admin/members/:memberId';

/** 관리자 회원 관리(S5)와 구역 목록 */
const memberHandlers = [
  http.post(apiUrl(ADMIN_MEMBER_PATHS.search), async ({ request }) => {
    const body = await readJson(request);
    mockDb.recordCall(membersCallKey('search'), body);
    const account = membersAccount('read');
    if (account instanceof Response) return account;
    return outcomeResponse(searchMembers(account, body));
  }),
  http.post(apiUrl(ADMIN_MEMBER_PATHS.create), async ({ request }) => {
    const body = await readJson(request);
    mockDb.recordCall(membersCallKey('create'), body);
    const account = membersAccount('create');
    if (account instanceof Response) return account;
    return outcomeResponse(createMember(account, body), 201);
  }),
  http.get(apiUrl(MEMBER_PATH), ({ params }) => {
    mockDb.recordCall(membersCallKey('detail'));
    const account = membersAccount('read');
    if (account instanceof Response) return account;
    return outcomeResponse(memberDetail(account, memberIdOf(params)));
  }),
  http.patch(apiUrl(MEMBER_PATH), async ({ request, params }) => {
    const body = await readJson(request);
    mockDb.recordCall(membersCallKey('update'), body);
    const account = membersAccount('update');
    if (account instanceof Response) return account;
    return outcomeResponse(updateMember(account, memberIdOf(params), body));
  }),
  http.put(apiUrl(`${MEMBER_PATH}/status`), async ({ request, params }) => {
    const body = await readJson(request);
    mockDb.recordCall(membersCallKey('status'), body);
    const account = membersAccount('status');
    if (account instanceof Response) return account;
    return outcomeResponse(changeMemberStatus(account, memberIdOf(params), body));
  }),
  http.put(apiUrl(`${MEMBER_PATH}/role`), async ({ request, params }) => {
    const body = await readJson(request);
    mockDb.recordCall(membersCallKey('role'), body);
    const account = membersAccount('update');
    if (account instanceof Response) return account;
    return outcomeResponse(changeMemberRole(account, memberIdOf(params), body));
  }),
  http.delete(apiUrl(MEMBER_PATH), ({ params }) => {
    mockDb.recordCall(membersCallKey('delete'));
    const account = membersAccount('delete');
    if (account instanceof Response) return account;
    const outcome = deleteMember(account, memberIdOf(params));
    return outcome.ok ? noContent() : errorResponse(outcome.status, outcome.body);
  }),
  // 임시 비밀번호는 한 번만 보여 주므로 응답을 캐시하지 않게 한다(백엔드와 같은 머리글).
  http.post(apiUrl(`${MEMBER_PATH}/temporary-password`), ({ params }) => {
    mockDb.recordCall(membersCallKey('temporary-password'));
    const account = membersAccount('update');
    if (account instanceof Response) return account;
    const outcome = issueTemporaryPassword(account, memberIdOf(params));
    return outcome.ok
      ? HttpResponse.json(outcome.data, { headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' } })
      : errorResponse(outcome.status, outcome.body);
  }),
  http.post(apiUrl(`${MEMBER_PATH}/history`), async ({ request, params }) => {
    const body = await readJson(request);
    mockDb.recordCall(membersCallKey('history'), body);
    const account = membersAccount('read');
    if (account instanceof Response) return account;
    return outcomeResponse(memberHistory(memberIdOf(params), body));
  }),
  http.get(apiUrl(`${MEMBER_PATH}/zones`), ({ params }) => {
    mockDb.recordCall(membersCallKey('zones'));
    const account = membersAccount('read');
    if (account instanceof Response) return account;
    return outcomeResponse(memberZones(memberIdOf(params)));
  }),
  http.put(apiUrl(`${MEMBER_PATH}/zones`), async ({ request, params }) => {
    const body = await readJson(request);
    mockDb.recordCall(membersCallKey('zones:update'), body);
    const account = membersAccount('update');
    if (account instanceof Response) return account;
    return outcomeResponse(assignMemberZones(account, memberIdOf(params), body));
  }),
  // 구역 목록: 관리자 3역할이면 메뉴 권한 없이 쓴다.
  http.get(apiUrl(ADMIN_ZONES_PATH), () => {
    mockDb.recordCall(ADMIN_ZONES_CALL_KEY);
    const account = adminAccount();
    if (account instanceof Response) return account;
    return HttpResponse.json(adminZones());
  }),
];

/** 권한·메뉴 관리 메뉴 경로. 이 메뉴의 read·update 실행권으로 `/admin/permissions/*` 접근을 판정한다. */
const ADMIN_PERMISSIONS_MENU_PATH = '/admin/permissions';

export type PermissionCallName =
  | 'roles'
  | 'role'
  | 'access'
  | 'action'
  | 'delegations:search'
  | 'delegations:create'
  | 'delegations:update'
  | 'history';

/** 권한·메뉴 관리 호출 기록 키: `admin-permissions:<name>`(예: `admin-permissions:action`) */
export function permissionsCallKey(name: PermissionCallName): string {
  return `admin-permissions:${name}`;
}

/** 메뉴 설정 호출 기록 키: `admin-menus:tree`, `admin-menus:update` */
export function menuSettingsCallKey(name: 'tree' | 'update'): string {
  return `admin-menus:${name}`;
}

/** 권한·메뉴 관리 API: 관리자 역할 + 권한·메뉴 관리 메뉴의 read·update 실행권 */
function permissionsAccount(action: 'read' | 'update'): MockAccount | Response {
  const account = adminAccount();
  if (account instanceof Response) return account;
  const menu = findMenuByPath(mockDb.menusFor(account.user.role), ADMIN_PERMISSIONS_MENU_PATH);
  return menu?.actions.includes(action) ? account : forbidden();
}

/** 메뉴 설정 API: 최고관리자만(메뉴 권한과 무관해서 메뉴를 꺼도 다시 켤 수 있다) */
function superAdminAccount(): MockAccount | Response {
  const account = adminAccount();
  if (account instanceof Response) return account;
  return account.user.role === 'super_admin' ? account : forbidden();
}

function paramOf(params: Record<string, string | readonly string[] | undefined>, key: string): string {
  const value = params[key];
  return typeof value === 'string' ? value : '';
}

const ROLE_PERMISSION_PATH = '/api/v1/admin/permissions/roles/:role';

/** 권한·메뉴 관리(S6-2) */
const permissionHandlers = [
  http.get(apiUrl(ADMIN_PERMISSION_PATHS.roles), () => {
    mockDb.recordCall(permissionsCallKey('roles'));
    const account = permissionsAccount('read');
    if (account instanceof Response) return account;
    return HttpResponse.json(listRoles(account));
  }),
  http.get(apiUrl(ROLE_PERMISSION_PATH), ({ params }) => {
    mockDb.recordCall(permissionsCallKey('role'));
    const account = permissionsAccount('read');
    if (account instanceof Response) return account;
    return outcomeResponse(rolePermissions(account, paramOf(params, 'role')));
  }),
  http.put(apiUrl(`${ROLE_PERMISSION_PATH}/menus/:menuKey/access`), async ({ request, params }) => {
    const body = await readJson(request);
    mockDb.recordCall(permissionsCallKey('access'), body);
    const account = permissionsAccount('update');
    if (account instanceof Response) return account;
    return outcomeResponse(
      changePermission(account, paramOf(params, 'role'), paramOf(params, 'menuKey'), 'access', body),
    );
  }),
  http.put(apiUrl(`${ROLE_PERMISSION_PATH}/menus/:menuKey/actions/:action`), async ({ request, params }) => {
    const body = await readJson(request);
    mockDb.recordCall(permissionsCallKey('action'), body);
    const account = permissionsAccount('update');
    if (account instanceof Response) return account;
    const action = paramOf(params, 'action');
    // 'access'는 기능이 아니므로 경로 검사에서 거른다(백엔드 Action 열거형).
    if (action === 'access') {
      return errorResponse(400, { code: 'VALIDATION_ERROR', message: '올바른 값을 입력하세요.', field: 'action' });
    }
    return outcomeResponse(
      changePermission(account, paramOf(params, 'role'), paramOf(params, 'menuKey'), action, body),
    );
  }),
  http.post(apiUrl(ADMIN_PERMISSION_PATHS.delegationsSearch), async ({ request }) => {
    const body = await readJson(request);
    mockDb.recordCall(permissionsCallKey('delegations:search'), body);
    const account = permissionsAccount('read');
    if (account instanceof Response) return account;
    return outcomeResponse(searchDelegations(body));
  }),
  http.post(apiUrl(ADMIN_PERMISSION_PATHS.delegations), async ({ request }) => {
    const body = await readJson(request);
    mockDb.recordCall(permissionsCallKey('delegations:create'), body);
    const account = permissionsAccount('update');
    if (account instanceof Response) return account;
    return outcomeResponse(createDelegation(account, body), 201);
  }),
  http.patch(apiUrl('/api/v1/admin/permissions/delegations/:delegationId'), async ({ request, params }) => {
    const body = await readJson(request);
    mockDb.recordCall(permissionsCallKey('delegations:update'), body);
    const account = permissionsAccount('update');
    if (account instanceof Response) return account;
    return outcomeResponse(updateDelegation(account, paramOf(params, 'delegationId'), body));
  }),
  http.post(apiUrl(ADMIN_PERMISSION_PATHS.historySearch), async ({ request }) => {
    const body = await readJson(request);
    mockDb.recordCall(permissionsCallKey('history'), body);
    const account = permissionsAccount('read');
    if (account instanceof Response) return account;
    return outcomeResponse(searchHistory(body));
  }),
  http.get(apiUrl(ADMIN_MENU_SETTINGS_PATHS.tree), () => {
    mockDb.recordCall(menuSettingsCallKey('tree'));
    const account = superAdminAccount();
    if (account instanceof Response) return account;
    return HttpResponse.json(menuTree());
  }),
  http.patch(apiUrl('/api/v1/admin/menus/:menuKey'), async ({ request, params }) => {
    const body = await readJson(request);
    mockDb.recordCall(menuSettingsCallKey('update'), body);
    const account = superAdminAccount();
    if (account instanceof Response) return account;
    return outcomeResponse(updateMenu(account, paramOf(params, 'menuKey'), body));
  }),
];

/** 전처리 결과 관리 메뉴 경로. 이 메뉴의 실행권으로 결과 API 접근을 판정한다. */
const ADMIN_RESULTS_MENU_PATH = '/admin/results';

export type ResultsCallName =
  | 'upload'
  | 'batches'
  | 'batch'
  | 'cancel'
  | 'apply'
  | 'active'
  | 'bin-latest'
  | 'bin-hourly'
  | 'errors-csv';

/**
 * 전처리 결과 관리 호출 기록 키: `admin-results:<name>`(예: `admin-results:upload`, `admin-results:apply`).
 * 업로드의 요청 본문 기록은 multipart 항목을 꺼낸 `{file_name, result_type, pin_name, batch_id}`다(batch_id가 없으면 null).
 */
export function resultsCallKey(name: ResultsCallName): string {
  return `admin-results:${name}`;
}

/** 결과 API: 관리자 역할 + 전처리 결과 관리 메뉴의 action 실행권 */
function resultsAccount(action: 'read' | 'apply' | 'download'): MockAccount | Response {
  const account = adminAccount();
  if (account instanceof Response) return account;
  const menu = findMenuByPath(mockDb.menusFor(account.user.role), ADMIN_RESULTS_MENU_PATH);
  return menu?.actions.includes(action) ? account : forbidden();
}

function resultsResponse<T extends object>(outcome: MockResultsOutcome<T>, successStatus = 200) {
  if (outcome.ok) return HttpResponse.json(outcome.data, { status: successStatus });
  return HttpResponse.json(outcome.body, { status: outcome.status, headers: outcome.headers });
}

interface UploadForm {
  file: { name: string; text: string } | null;
  result_type: unknown;
  pin_name: unknown;
  batch_id: unknown;
}

/** multipart 본문에서 업로드 항목을 꺼낸다. multipart가 아니면 null */
async function readUploadForm(request: Request): Promise<UploadForm | null> {
  const form = await request.formData().catch(() => null);
  if (!form) return null;
  const file = form.get('file');
  const isBlob = typeof file === 'object' && file !== null && typeof (file as Blob).text === 'function';
  return {
    file: isBlob ? { name: (file as File).name ?? '', text: await (file as Blob).text() } : null,
    result_type: form.get('result_type'),
    pin_name: form.get('pin_name'),
    batch_id: form.get('batch_id'),
  };
}

const BATCH_PATH = '/api/v1/admin/results/batches/:batchId';

/** 전처리 결과 관리(S7) */
const resultHandlers = [
  http.post(apiUrl(ADMIN_RESULT_PATHS.uploads), async ({ request }) => {
    const form = await readUploadForm(request);
    mockDb.recordCall(resultsCallKey('upload'), {
      file_name: form?.file?.name ?? null,
      result_type: form?.result_type ?? null,
      pin_name: form?.pin_name ?? null,
      batch_id: form?.batch_id ?? null,
    });
    const account = resultsAccount('apply');
    if (account instanceof Response) return account;
    if (!form) return errorResponse(400, { code: 'VALIDATION_ERROR', message: '파일을 선택하세요.', field: 'file' });
    return resultsResponse(mockResults.upload({ ownerId: account.user.id, ...form }), 201);
  }),
  http.get(apiUrl(ADMIN_RESULT_PATHS.batches), () => {
    mockDb.recordCall(resultsCallKey('batches'));
    const account = resultsAccount('read');
    if (account instanceof Response) return account;
    return HttpResponse.json(mockResults.listBatches(account.user.id));
  }),
  http.get(apiUrl(BATCH_PATH), ({ params }) => {
    mockDb.recordCall(resultsCallKey('batch'), paramOf(params, 'batchId'));
    const account = resultsAccount('read');
    if (account instanceof Response) return account;
    return resultsResponse(mockResults.getBatch(account.user.id, paramOf(params, 'batchId')));
  }),
  http.post(apiUrl(`${BATCH_PATH}/cancel`), ({ params }) => {
    mockDb.recordCall(resultsCallKey('cancel'), paramOf(params, 'batchId'));
    const account = resultsAccount('apply');
    if (account instanceof Response) return account;
    return resultsResponse(mockResults.cancel(account.user.id, paramOf(params, 'batchId')));
  }),
  http.post(apiUrl(`${BATCH_PATH}/apply`), ({ params }) => {
    mockDb.recordCall(resultsCallKey('apply'), paramOf(params, 'batchId'));
    const account = resultsAccount('apply');
    if (account instanceof Response) return account;
    return resultsResponse(mockResults.apply(account.user.id, paramOf(params, 'batchId')));
  }),
  http.get(apiUrl(ADMIN_RESULT_PATHS.active), () => {
    mockDb.recordCall(resultsCallKey('active'));
    const account = resultsAccount('read');
    if (account instanceof Response) return account;
    return HttpResponse.json(mockResults.activeResults());
  }),
  http.post(apiUrl(ADMIN_RESULT_PATHS.binLatestSearch), async ({ request }) => {
    const body = await readJson(request);
    mockDb.recordCall(resultsCallKey('bin-latest'), body);
    const account = resultsAccount('read');
    if (account instanceof Response) return account;
    return resultsResponse(mockResults.searchRows('bin_latest', body));
  }),
  http.post(apiUrl(ADMIN_RESULT_PATHS.binHourlySearch), async ({ request }) => {
    const body = await readJson(request);
    mockDb.recordCall(resultsCallKey('bin-hourly'), body);
    const account = resultsAccount('read');
    if (account instanceof Response) return account;
    return resultsResponse(mockResults.searchRows('bin_hourly', body));
  }),
  http.get(apiUrl('/api/v1/admin/results/uploads/:uploadId/errors.csv'), ({ params }) => {
    mockDb.recordCall(resultsCallKey('errors-csv'), paramOf(params, 'uploadId'));
    const account = resultsAccount('download');
    if (account instanceof Response) return account;
    const outcome = mockResults.errorCsv(account.user.id, paramOf(params, 'uploadId'));
    if (!outcome.ok) return resultsResponse(outcome);
    return new HttpResponse(outcome.data.content, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${outcome.data.fileName}"`,
      },
    });
  }),
];

export type RawDataCallName = 'files' | 'bins' | 'measurements' | 'collections';

/** 별도 데이터 관리 호출 기록 키: `admin-raw-data:<name>`(예: `admin-raw-data:bins`). 검색은 요청 본문도 남긴다. */
export function rawDataCallKey(name: RawDataCallName): string {
  return `admin-raw-data:${name}`;
}

/** 별도 데이터 관리 API: 관리자 역할(user 403) + 별도 데이터 관리 메뉴의 read 실행권 */
function rawDataAccount(): MockAccount | Response {
  const account = adminAccount();
  if (account instanceof Response) return account;
  const menu = findMenuByPath(mockDb.menusFor(account.user.role), ADMIN_RAW_DATA_PATH);
  return menu?.actions.includes('read') ? account : forbidden();
}

function rawDataResponse<T extends object>(outcome: MockRawOutcome<T>) {
  if (outcome.ok) return HttpResponse.json(outcome.data);
  return errorResponse(outcome.status, outcome.body);
}

function rawSearchHandler(path: string, name: RawDataCallName, search: (body: unknown) => MockRawOutcome<object>) {
  return http.post(apiUrl(path), async ({ request }) => {
    const body = await readJson(request);
    mockDb.recordCall(rawDataCallKey(name), body);
    const account = rawDataAccount();
    if (account instanceof Response) return account;
    return rawDataResponse(search(body));
  });
}

/** 별도 데이터 관리(S8): 파일 목록·파일별 검색(조회만) */
const rawDataHandlers = [
  http.get(apiUrl(ADMIN_RAW_DATA_PATHS.files), () => {
    mockDb.recordCall(rawDataCallKey('files'));
    const account = rawDataAccount();
    if (account instanceof Response) return account;
    return HttpResponse.json(mockRawData.files());
  }),
  rawSearchHandler(ADMIN_RAW_DATA_PATHS.binsSearch, 'bins', (body) => mockRawData.searchBins(body)),
  rawSearchHandler(ADMIN_RAW_DATA_PATHS.measurementsSearch, 'measurements', (body) => mockRawData.searchMeasurements(body)),
  rawSearchHandler(ADMIN_RAW_DATA_PATHS.collectionsSearch, 'collections', (body) => mockRawData.searchCollections(body)),
];

export type RequestsCallName = 'list' | 'detail' | 'status';

/** 조치 요청 관리 호출 기록 키: `admin-requests:<name>`(예: `admin-requests:list`). 목록·상태 변경은 요청 본문도 남긴다. */
export function requestsCallKey(name: RequestsCallName): string {
  return `admin-requests:${name}`;
}

/** 조치 요청 관리 API: 관리자 역할(user 403) + 조치 요청 관리 메뉴의 action 실행권(조회 read, 상태 변경 status) */
function requestsAccount(action: 'read' | 'status'): MockAccount | Response {
  const account = adminAccount();
  if (account instanceof Response) return account;
  const menu = findMenuByPath(mockDb.menusFor(account.user.role), ADMIN_REQUESTS_PATH);
  return menu?.actions.includes(action) ? account : forbidden();
}

function requestsResponse<T extends object>(outcome: MockRequestsOutcome<T>) {
  if (outcome.ok) return HttpResponse.json(outcome.data);
  return HttpResponse.json(outcome.body, { status: outcome.status });
}

/** 요청 한 건의 경로 패턴(경로 매개변수 requestId). 화면 쪽 ADMIN_REQUEST_PATHS와 같은 경로다. */
const REQUEST_PATH = '/api/v1/admin/requests/:requestId';

/** 조치 요청 관리(S9): 목록·상세·상태 변경. 사용자 점검 요청(S4)과 같은 저장소를 쓴다. */
const requestHandlers = [
  http.post(apiUrl(ADMIN_REQUEST_PATHS.list), async ({ request }) => {
    const body = await readJson(request);
    mockDb.recordCall(requestsCallKey('list'), body);
    const account = requestsAccount('read');
    if (account instanceof Response) return account;
    return requestsResponse(requestListFor(body));
  }),
  http.get(apiUrl(REQUEST_PATH), ({ params }) => {
    mockDb.recordCall(requestsCallKey('detail'));
    const account = requestsAccount('read');
    if (account instanceof Response) return account;
    return requestsResponse(requestDetailFor(paramOf(params, 'requestId')));
  }),
  http.put(apiUrl(`${REQUEST_PATH}/status`), async ({ request, params }) => {
    const body = await readJson(request);
    mockDb.recordCall(requestsCallKey('status'), body);
    const account = requestsAccount('status');
    if (account instanceof Response) return account;
    return requestsResponse(changeRequestStatusFor(account.user.id, paramOf(params, 'requestId'), body));
  }),
];

export const handlers = [
  loginHandler(AUTH_PATHS.login, 'login', (role) => role === 'user'),
  loginHandler(AUTH_PATHS.adminLogin, 'admin-login', (role) => isAdminRole(role)),

  http.get(apiUrl(AUTH_PATHS.me), () => {
    mockDb.recordCall('me');
    const session = mockDb.currentSession();
    return session ? HttpResponse.json(session) : unauthorized();
  }),

  http.post(apiUrl(AUTH_PATHS.refresh), () => {
    mockDb.recordCall('refresh');
    const accessExpiresAt = mockDb.refresh();
    return accessExpiresAt
      ? HttpResponse.json({ access_expires_at: accessExpiresAt })
      : unauthorized();
  }),

  // 여러 번 불려도 204다.
  http.post(apiUrl(AUTH_PATHS.logout), () => {
    mockDb.recordCall('logout');
    mockDb.signOut();
    return noContent();
  }),

  http.get(apiUrl(AUTH_PATHS.permissions), () => {
    mockDb.recordCall('permissions');
    const session = mockDb.currentSession();
    if (!session) return unauthorized();
    // 임시 비밀번호 변경이 필요한 계정은 빈 목록이다(백엔드 my_menus).
    if (session.user.must_change_password) return HttpResponse.json({ menus: [] });
    return HttpResponse.json({ menus: mockDb.menusFor(session.user.role) });
  }),

  http.post(apiUrl(AUTH_PATHS.signup), async ({ request }) => {
    const body = await readJson(request);
    mockDb.recordCall('signup', body);
    const phone = (body as Record<string, unknown> | null)?.phone;
    const result = validateSignup({
      login_id: stringField(body, 'login_id'),
      display_name: stringField(body, 'display_name'),
      email: stringField(body, 'email'),
      phone: typeof phone === 'string' ? phone : '',
      password: stringField(body, 'password'),
      password_confirm: stringField(body, 'password_confirm'),
    });
    if (!result.ok) return validationError(result.errors);
    if (mockDb.isLoginIdTaken(result.value.login_id)) {
      return errorResponse(409, {
        code: 'DUPLICATE_LOGIN_ID',
        message: '이미 사용 중인 아이디입니다.',
        field: 'login_id',
      });
    }
    if (mockDb.isEmailTaken(result.value.email)) {
      return errorResponse(409, {
        code: 'DUPLICATE_EMAIL',
        message: '이미 사용 중인 이메일입니다.',
        field: 'email',
      });
    }
    mockDb.createAccount(result.value);
    return new HttpResponse(null, { status: 201 });
  }),

  http.get(apiUrl(ACCOUNT_PATHS.profile), () => {
    mockDb.recordCall('profile');
    const account = mockDb.currentAccount();
    return account ? HttpResponse.json(mockDb.toProfile(account)) : unauthorized();
  }),

  http.patch(apiUrl(ACCOUNT_PATHS.profile), async ({ request }) => {
    const body = await readJson(request);
    mockDb.recordCall('profile:update', body);
    const account = mockDb.currentAccount();
    if (!account) return unauthorized();
    const phone = (body as Record<string, unknown> | null)?.phone;
    const result = validateProfileUpdate({
      display_name: stringField(body, 'display_name'),
      email: stringField(body, 'email'),
      phone: typeof phone === 'string' ? phone : '',
    });
    if (!result.ok) return validationError(result.errors);
    if (mockDb.isEmailTaken(result.value.email, account.user.id)) {
      return errorResponse(409, {
        code: 'DUPLICATE_EMAIL',
        message: '이미 사용 중인 이메일입니다.',
        field: 'email',
      });
    }
    return HttpResponse.json(mockDb.toProfile(mockDb.updateProfile(account.user.id, result.value)));
  }),

  // 비밀번호 변경은 지금 세션과 다른 기기의 로그인을 유지한다(A12).
  http.put(apiUrl(ACCOUNT_PATHS.password), async ({ request }) => {
    const body = await readJson(request);
    mockDb.recordCall('password', body);
    const account = mockDb.currentAccount();
    if (!account) return unauthorized();
    const result = validatePasswordChange({
      current_password: stringField(body, 'current_password'),
      new_password: stringField(body, 'new_password'),
      new_password_confirm: stringField(body, 'new_password_confirm'),
    });
    if (!result.ok) return validationError(result.errors);
    if (result.value.current_password !== account.password) {
      return errorResponse(400, {
        code: 'CURRENT_PASSWORD_MISMATCH',
        message: '현재 비밀번호가 올바르지 않습니다.',
        field: 'current_password',
      });
    }
    mockDb.setPassword(account.user.id, result.value.new_password);
    mockDb.addHistory({
      member_id: account.user.id,
      action: 'change_password',
      changed_fields: ['password'],
      actor_id: account.user.id,
      changed_at: formatKst(Date.now()),
    });
    return noContent();
  }),

  // 임시 비밀번호 변경(A15): 성공하면 세션을 끝내고 must_change_password를 끈다.
  http.put(apiUrl(ACCOUNT_PATHS.temporaryPassword), async ({ request }) => {
    const body = await readJson(request);
    mockDb.recordCall('password:temporary', body);
    const account = mockDb.currentAccount();
    if (!account) return unauthorized();
    if (!account.user.must_change_password) {
      return errorResponse(403, {
        code: 'PASSWORD_CHANGE_NOT_REQUIRED',
        message: '임시 비밀번호를 변경할 대상이 아닙니다.',
      });
    }
    const result = validateTemporaryPasswordChange({
      new_password: stringField(body, 'new_password'),
      new_password_confirm: stringField(body, 'new_password_confirm'),
    });
    if (!result.ok) return validationError(result.errors);
    mockDb.setPassword(account.user.id, result.value.new_password, { clearMustChange: true });
    mockDb.addHistory({
      member_id: account.user.id,
      action: 'change_temporary_password',
      changed_fields: ['password'],
      actor_id: account.user.id,
      changed_at: formatKst(Date.now()),
    });
    mockDb.signOut();
    return noContent();
  }),

  ...dashboardHandlers('user'),
  ...dashboardHandlers('admin'),
  ...binsHandlers('user'),
  ...binsHandlers('admin'),
  inspectionRequestHandler,
  ...memberHandlers,
  ...permissionHandlers,
  ...resultHandlers,
  ...rawDataHandlers,
  ...requestHandlers,
];
