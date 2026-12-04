export const DEFAULT_API_BASE_URL = 'http://localhost:8000';

/** 환경 변수 값이 비어 있으면 기본 주소를 쓰고, 끝의 `/`는 뗀다. */
export function resolveApiBaseUrl(value: string | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed) return DEFAULT_API_BASE_URL;
  return trimmed.replace(/\/+$/, '');
}

export const API_BASE_URL = resolveApiBaseUrl(import.meta.env.VITE_API_BASE_URL);

export const AUTH_PATHS = {
  /** 사용자 로그인: user 역할만 허용한다. */
  login: '/api/v1/auth/login',
  /** 관리자 로그인: 관리자 역할만 허용한다. */
  adminLogin: '/api/v1/admin/auth/login',
  signup: '/api/v1/auth/signup',
  me: '/api/v1/auth/me',
  refresh: '/api/v1/auth/refresh',
  logout: '/api/v1/auth/logout',
  permissions: '/api/v1/auth/permissions',
} as const;

/** 내 정보·비밀번호 API(로그인한 본인만) */
export const ACCOUNT_PATHS = {
  profile: '/api/v1/me',
  password: '/api/v1/me/password',
  temporaryPassword: '/api/v1/me/password/temporary',
} as const;

/** 대시보드 API(S3). 영역마다 경로만 다르고 요청·응답 형태는 같다. */
export const DASHBOARD_PATHS = {
  /** 사용자: 담당 구역만 */
  user: {
    filters: '/api/v1/dashboard/filters',
    summary: '/api/v1/dashboard/summary',
    binHourly: '/api/v1/dashboard/bin-hourly',
  },
  /** 관리자: 전체 */
  admin: {
    filters: '/api/v1/admin/dashboard/filters',
    summary: '/api/v1/admin/dashboard/summary',
    binHourly: '/api/v1/admin/dashboard/bin-hourly',
  },
} as const;

/** 수거함 목록·상세 API(S4). 영역마다 경로만 다르고 요청·응답 형태는 같다. 점검 요청 등록은 사용자만 */
export const BIN_PATHS = {
  /** 사용자: 담당 구역만 */
  user: {
    filters: '/api/v1/bins/filters',
    list: '/api/v1/bins/list',
    detail: '/api/v1/bins/detail',
  },
  /** 관리자: 전체 */
  admin: {
    filters: '/api/v1/admin/bins/filters',
    list: '/api/v1/admin/bins/list',
    detail: '/api/v1/admin/bins/detail',
  },
} as const;

/** 점검 요청 등록(사용자 영역, 수거함 메뉴 create) */
export const INSPECTION_REQUESTS_PATH = '/api/v1/bins/inspection-requests';

const adminMemberPath = (memberId: string) => `/api/v1/admin/members/${encodeURIComponent(memberId)}`;

/** 관리자 회원 관리 API(S5, 회원 관리 메뉴 admin_members). 회원 ID는 경로 조각으로 인코딩한다. */
export const ADMIN_MEMBER_PATHS = {
  search: '/api/v1/admin/members/search',
  create: '/api/v1/admin/members',
  detail: adminMemberPath,
  status: (memberId: string) => `${adminMemberPath(memberId)}/status`,
  role: (memberId: string) => `${adminMemberPath(memberId)}/role`,
  temporaryPassword: (memberId: string) => `${adminMemberPath(memberId)}/temporary-password`,
  history: (memberId: string) => `${adminMemberPath(memberId)}/history`,
  zones: (memberId: string) => `${adminMemberPath(memberId)}/zones`,
} as const;

const rolePermissionPath = (role: string) =>
  `/api/v1/admin/permissions/roles/${encodeURIComponent(role)}`;

/** 권한·메뉴 관리 API(S6-2, 권한·메뉴 관리 메뉴 admin_permissions). 경로 조각은 인코딩한다. */
export const ADMIN_PERMISSION_PATHS = {
  roles: '/api/v1/admin/permissions/roles',
  role: rolePermissionPath,
  access: (role: string, menuKey: string) =>
    `${rolePermissionPath(role)}/menus/${encodeURIComponent(menuKey)}/access`,
  action: (role: string, menuKey: string, action: string) =>
    `${rolePermissionPath(role)}/menus/${encodeURIComponent(menuKey)}/actions/${encodeURIComponent(action)}`,
  delegationsSearch: '/api/v1/admin/permissions/delegations/search',
  delegations: '/api/v1/admin/permissions/delegations',
  delegation: (id: string) => `/api/v1/admin/permissions/delegations/${encodeURIComponent(id)}`,
  historySearch: '/api/v1/admin/permissions/history/search',
} as const;

/** 메뉴 설정 API(S6-2, 최고관리자만. 메뉴 권한이 아니라 역할로만 막는다) */
export const ADMIN_MENU_SETTINGS_PATHS = {
  tree: '/api/v1/admin/menus',
  menu: (menuKey: string) => `/api/v1/admin/menus/${encodeURIComponent(menuKey)}`,
} as const;

const resultBatchPath = (batchId: string) =>
  `/api/v1/admin/results/batches/${encodeURIComponent(batchId)}`;

/** 전처리 결과 관리 API(S7, 전처리 결과 관리 메뉴 admin_results). 경로 조각은 인코딩한다. */
export const ADMIN_RESULT_PATHS = {
  uploads: '/api/v1/admin/results/uploads',
  batches: '/api/v1/admin/results/batches',
  batch: resultBatchPath,
  cancel: (batchId: string) => `${resultBatchPath(batchId)}/cancel`,
  apply: (batchId: string) => `${resultBatchPath(batchId)}/apply`,
  active: '/api/v1/admin/results/active',
  binLatestSearch: '/api/v1/admin/results/bin-latest/search',
  binHourlySearch: '/api/v1/admin/results/bin-hourly/search',
  errorsCsv: (uploadId: string) =>
    `/api/v1/admin/results/uploads/${encodeURIComponent(uploadId)}/errors.csv`,
} as const;

/** 별도 데이터 관리 API(S8, 별도 데이터 관리 메뉴 admin_raw_data read). 조회만 있다. */
export const ADMIN_RAW_DATA_PATHS = {
  files: '/api/v1/admin/raw-data/files',
  binsSearch: '/api/v1/admin/raw-data/bins/search',
  measurementsSearch: '/api/v1/admin/raw-data/measurements/search',
  collectionsSearch: '/api/v1/admin/raw-data/collections/search',
} as const;

const adminRequestPath = (requestId: string) =>
  `/api/v1/admin/requests/${encodeURIComponent(requestId)}`;

/** 조치 요청 관리 API(S9, 조치 요청 관리 메뉴 admin_requests: 조회 read, 상태 변경 status). 요청 ID는 인코딩한다. */
export const ADMIN_REQUEST_PATHS = {
  list: '/api/v1/admin/requests/list',
  detail: adminRequestPath,
  status: (requestId: string) => `${adminRequestPath(requestId)}/status`,
} as const;

/** 구역 목록(관리자 3역할, 메뉴 권한 불필요) */
export const ADMIN_ZONES_PATH = '/api/v1/admin/zones';
