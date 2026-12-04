/**
 * 권한·메뉴 관리 목 서버(S6-2). 백엔드 `app/permissions/service.py`의 규칙을 흉내 낸다. 상태는 permissionsData.ts.
 *
 * - `/admin/permissions/*`의 인증·역할·메뉴 실행권(admin_permissions read·update) 확인과 `/admin/menus*`의
 *   최고관리자 확인은 handlers.ts가 하고, 여기서는 그 뒤의 검사와 응답을 만든다.
 * - 권한 변경 검사 순서: 없는 역할·메뉴(404) → 동급·상위 역할(403) → 메뉴·기능 구조 오류(400) → 위임 범위 밖(403)
 *   → 같은 값이면 변경·이력 없이 200(`changed: false`).
 * - 위임 생성: 일반 관리자 이하 403 → 메뉴 404 → 위임받는 역할이 요청자보다 높거나 같으면 403 →
 *   INVALID_DELEGATION 400 → 구조 400 → 위임 범위 밖 403 → 중복 409.
 */
import type {
  ActionCell,
  ApiErrorBody,
  AdminMenuNode,
  AdminMenuTree,
  DelegationItem,
  PageResponse,
  PermissionChangeResponse,
  PermissionHistoryItem,
  PermissionHistoryKind,
  PermissionHistoryValue,
  Role,
  RoleListResponse,
  RoleMenuPermission,
  RolePermissionsResponse,
  Scope,
} from '../api/types';
import { characterLength } from '../features/account/validation';
import { formatKst, parseKst } from '../lib/kst';
import { stripLikeServer } from '../lib/strip';
import type { MockDashboardOutcome } from './dashboardMock';
import { mockDb } from './db';
import type { MockAccount } from './fixtures';
import {
  areaOfRole,
  MOCK_ACTIONS,
  MOCK_ROLE_LEVELS,
  MOCK_ROLES,
  mockPermissions,
  type MockDelegation,
  type MockMenu,
} from './permissionsData';

type Outcome<T> = MockDashboardOutcome<T>;
type ErrorBody = Pick<ApiErrorBody, 'code' | 'message' | 'field'>;

const MAX_PAGE = 100_000;
const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 20;
const MENU_NAME_MAX = 50;
const MENU_KEY_MAX = 50;
const SORT_ORDER_MAX = 2_147_483_647;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 백엔드 ERROR_CATALOG 문구 */
export const PERMISSION_ERRORS = {
  roleNotFound: { code: 'NOT_FOUND', message: '역할을 찾을 수 없습니다.' },
  menuNotFound: { code: 'NOT_FOUND', message: '메뉴를 찾을 수 없습니다.' },
  delegationNotFound: { code: 'NOT_FOUND', message: '위임을 찾을 수 없습니다.' },
  notLowerRole: { code: 'FORBIDDEN', message: '자기보다 낮은 역할의 권한만 바꿀 수 있습니다.' },
  outOfDelegation: { code: 'FORBIDDEN', message: '위임받은 범위 밖의 권한입니다.' },
  notDelegator: { code: 'FORBIDDEN', message: '위임을 만들거나 바꿀 권한이 없습니다.' },
  granteeNotLower: { code: 'FORBIDDEN', message: '자기보다 낮은 역할에만 위임할 수 있습니다.' },
  delegateOutOfScope: { code: 'FORBIDDEN', message: '위임받은 범위 밖은 위임할 수 없습니다.' },
  menuFixed: { code: 'MENU_FIXED', message: '고정 메뉴는 권한을 바꾸거나 비활성화할 수 없습니다.' },
  menuAreaMismatch: {
    code: 'MENU_AREA_MISMATCH',
    message: '관리자 메뉴는 관리자 역할에만, 사용자 메뉴는 사용자 역할에만 줄 수 있습니다.',
  },
  parentMenu: {
    code: 'PARENT_MENU_NOT_ASSIGNABLE',
    message: '상위 메뉴에는 권한을 줄 수 없습니다. 하위 메뉴를 선택하세요.',
  },
  actionNotAvailable: { code: 'ACTION_NOT_AVAILABLE', message: '이 메뉴에서 쓰지 않는 기능입니다.' },
  invalidDelegation: {
    code: 'INVALID_DELEGATION',
    message: '위임은 사용자가 아닌 역할에, 그 역할보다 낮은 역할을 대상으로만 줄 수 있습니다.',
  },
  duplicateDelegation: { code: 'DUPLICATE_DELEGATION', message: '같은 위임이 이미 있습니다.' },
  invalidRange: { code: 'INVALID_RANGE', message: '시작 시각은 종료 시각보다 앞서야 합니다.' },
  invalidDatetime: { code: 'INVALID_DATETIME', message: 'YYYY-MM-DD HH:mm:ss 형식으로 입력하세요.' },
} as const;

const INVALID_VALUE_MESSAGE = '올바른 값을 입력하세요.';
const UNKNOWN_FIELD_MESSAGE = '알 수 없는 항목입니다.';
const MENU_NAME_REQUIRED = '메뉴 이름을 입력하세요.';
const MENU_NAME_TOO_LONG = `메뉴 이름은 ${MENU_NAME_MAX}자 이하로 입력하세요.`;

function ok<T>(data: T): Outcome<T> {
  return { ok: true, data };
}

function fail<T>(status: number, body: ErrorBody, field?: string): Outcome<T> {
  return { ok: false, status, body: field === undefined ? { ...body } : { ...body, field } };
}

function validationError<T>(field: string, message: string = INVALID_VALUE_MESSAGE): Outcome<T> {
  return fail(400, { code: 'VALIDATION_ERROR', message, field });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 본문이 객체이고 허용한 항목만 있는지(extra forbid). 아니면 400 */
function checkBody<T>(body: unknown, allowed: readonly string[]): Outcome<T> | null {
  if (!isRecord(body)) return validationError('body');
  const unknown = Object.keys(body).find((key) => !allowed.includes(key));
  return unknown ? validationError(unknown, UNKNOWN_FIELD_MESSAGE) : null;
}

function isRole(value: unknown): value is Role {
  return typeof value === 'string' && Object.hasOwn(MOCK_ROLE_LEVELS, value);
}

function isScope(value: unknown): value is Scope {
  return value === 'access' || (typeof value === 'string' && (MOCK_ACTIONS as readonly string[]).includes(value));
}

function roleName(role: Role): string {
  return MOCK_ROLES.find((item) => item.role === role)?.name ?? role;
}

function readPage(body: Record<string, unknown>): Outcome<{ page: number; size: number }> {
  const page = body.page ?? 1;
  const size = body.size ?? DEFAULT_PAGE_SIZE;
  if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > MAX_PAGE) return validationError('page');
  if (typeof size !== 'number' || !Number.isInteger(size) || size < 1 || size > MAX_PAGE_SIZE) {
    return validationError('size');
  }
  return ok({ page, size });
}

function pageOf<T>(rows: readonly T[], page: number, size: number): PageResponse<T> {
  return { items: rows.slice((page - 1) * size, page * size), total: rows.length, page, size };
}

/** 선택 조건: 없거나 null이면 null, 있으면 검사 */
function optional<T>(
  body: Record<string, unknown>,
  key: string,
  check: (value: unknown) => value is T,
): Outcome<T | null> {
  const value = body[key];
  if (value === undefined || value === null) return ok(null);
  return check(value) ? ok(value) : validationError(key);
}

const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
const isMenuKeyValue = (value: unknown): value is string =>
  typeof value === 'string' && characterLength(value) <= MENU_KEY_MAX;
const isKind = (value: unknown): value is PermissionHistoryKind =>
  value === 'permission' || value === 'menu' || value === 'delegation';

const nowKst = () => formatKst(Date.now());

function actorOf(account: MockAccount): { role: Role; id: string } {
  return { role: account.user.role, id: account.user.id };
}

/* ───── 역할·권한 ───── */

/** 요청자가 대상 역할을 관리할 수 있는지(백엔드 `_can_manage_role`) */
function canManageRole(actor: Role, target: Role): boolean {
  if (MOCK_ROLE_LEVELS[target] >= MOCK_ROLE_LEVELS[actor]) return false;
  if (actor === 'super_admin') return true;
  return mockPermissions.hasAnyActiveDelegation(actor, target);
}

/** 요청자가 이 칸을 바꿀 위임이 있는지(최고관리자는 늘 있음) */
function delegated(actor: Role, target: Role, menuKey: string, scope: Scope): boolean {
  return actor === 'super_admin' || mockPermissions.hasActiveDelegation(actor, target, menuKey, scope);
}

export function listRoles(account: MockAccount): RoleListResponse {
  const actor = account.user.role;
  return {
    roles: MOCK_ROLES.map(({ role, name }) => ({ role, name, manageable: canManageRole(actor, role) })),
  };
}

function roleOrNotFound(value: string): Outcome<Role> {
  return isRole(value) ? ok(value) : fail(404, PERMISSION_ERRORS.roleNotFound);
}

/** 백엔드 `role_permissions`: 대상 역할 영역의 메뉴 트리와 칸마다 바꿀 수 있는지 */
export function rolePermissions(account: MockAccount, roleValue: string): Outcome<RolePermissionsResponse> {
  const found = roleOrNotFound(roleValue);
  if (!found.ok) return fail(found.status, found.body);
  const target = found.data;
  const actor = account.user.role;
  const area = areaOfRole(target);
  const lower = MOCK_ROLE_LEVELS[target] < MOCK_ROLE_LEVELS[actor];
  const editable = (menu: MockMenu, scope: Scope) =>
    lower && !menu.is_fixed && delegated(actor, target, menu.key, scope);

  function node(menu: MockMenu, children: RoleMenuPermission[]): RoleMenuPermission {
    const isParent = menu.parent === null;
    const actions: ActionCell[] = isParent
      ? []
      : menu.actions.map((action) => ({
          action,
          granted: mockPermissions.isGranted(target, menu.key, action),
          editable: editable(menu, action),
        }));
    return {
      key: menu.key,
      name: menu.name,
      path: menu.path,
      is_active: menu.is_active,
      is_fixed: menu.is_fixed,
      access: isParent
        ? null
        : {
            granted: menu.is_fixed || mockPermissions.isGranted(target, menu.key, 'access'),
            editable: editable(menu, 'access'),
          },
      actions,
      children,
    };
  }

  const menus = mockPermissions
    .parents()
    .filter((parent) => parent.area === area)
    .map((parent) => node(parent, mockPermissions.childrenOf(parent.key).map((child) => node(child, []))));
  return ok({ role: target, name: roleName(target), area, manageable: canManageRole(actor, target), menus });
}

/** 권한·위임을 줄 수 있는 칸인지(백엔드 `_check_assignable`) */
function checkAssignable(
  menu: MockMenu,
  target: Role,
  scope: Scope,
  fields: { menu?: string; scope?: string } = {},
): Outcome<never> | null {
  if (menu.is_fixed) return fail(400, PERMISSION_ERRORS.menuFixed, fields.menu);
  if (menu.parent === null) return fail(400, PERMISSION_ERRORS.parentMenu, fields.menu);
  if (menu.area !== areaOfRole(target)) return fail(400, PERMISSION_ERRORS.menuAreaMismatch, fields.menu);
  if (scope !== 'access' && !menu.actions.includes(scope)) {
    return fail(400, PERMISSION_ERRORS.actionNotAvailable, fields.scope);
  }
  return null;
}

/**
 * 메뉴 접근권(scope access) 또는 기능 실행권 하나를 부여·회수한다. `scopeValue`는 경로의 기능 이름(접근권은 'access').
 */
export function changePermission(
  account: MockAccount,
  roleValue: string,
  menuKey: string,
  scopeValue: string,
  body: unknown,
): Outcome<PermissionChangeResponse> {
  const invalid = checkBody<PermissionChangeResponse>(body, ['granted']);
  if (invalid) return invalid;
  const granted = (body as Record<string, unknown>).granted;
  if (typeof granted !== 'boolean') return validationError('granted');
  if (!isScope(scopeValue)) return validationError('action');
  const scope = scopeValue;
  const found = roleOrNotFound(roleValue);
  if (!found.ok) return fail(found.status, found.body);
  const target = found.data;
  const menu = mockPermissions.menu(menuKey);
  if (!menu) return fail(404, PERMISSION_ERRORS.menuNotFound);
  const actor = actorOf(account);
  if (MOCK_ROLE_LEVELS[target] >= MOCK_ROLE_LEVELS[actor.role]) return fail(403, PERMISSION_ERRORS.notLowerRole);
  const structure = checkAssignable(menu, target, scope);
  if (structure) return structure;
  if (!delegated(actor.role, target, menu.key, scope)) return fail(403, PERMISSION_ERRORS.outOfDelegation);

  const changed = mockPermissions.isGranted(target, menu.key, scope) !== granted;
  if (changed) {
    mockPermissions.setGranted(target, menu.key, scope, granted);
    mockPermissions.addHistory({
      kind: 'permission',
      role: target,
      target_role: null,
      menu_key: menu.key,
      scope,
      granted,
      before: { granted: !granted },
      after: { granted },
      actor_id: actor.id,
      changed_at: nowKst(),
    });
  }
  return ok({ role: target, menu_key: menu.key, scope, granted, changed });
}

/* ───── 위임 ───── */

function delegationItem(delegation: MockDelegation): DelegationItem {
  const changer = delegation.changed_by ? mockDb.accountById(delegation.changed_by) : null;
  return {
    id: delegation.id,
    grantee_role: delegation.grantee,
    target_role: delegation.target,
    menu_key: delegation.menu_key,
    menu_name: mockPermissions.menu(delegation.menu_key)?.name ?? delegation.menu_key,
    scope: delegation.scope,
    is_active: delegation.is_active,
    changed_by_login_id: changer?.user.login_id ?? null,
    changed_by_display_name: changer?.user.display_name ?? null,
    changed_at: delegation.changed_at,
  };
}

/** 위임 검색: 위임받는 역할·대상 역할 높은 순, 같으면 만든 순서 */
export function searchDelegations(body: unknown): Outcome<PageResponse<DelegationItem>> {
  const invalid = checkBody<PageResponse<DelegationItem>>(body, [
    'grantee_role',
    'target_role',
    'menu_key',
    'is_active',
    'page',
    'size',
  ]);
  if (invalid) return invalid;
  const record = body as Record<string, unknown>;
  const grantee = optional(record, 'grantee_role', isRole);
  if (!grantee.ok) return fail(grantee.status, grantee.body);
  const target = optional(record, 'target_role', isRole);
  if (!target.ok) return fail(target.status, target.body);
  const menuKey = optional(record, 'menu_key', isMenuKeyValue);
  if (!menuKey.ok) return fail(menuKey.status, menuKey.body);
  const isActive = optional(record, 'is_active', isBoolean);
  if (!isActive.ok) return fail(isActive.status, isActive.body);
  const paging = readPage(record);
  if (!paging.ok) return fail(paging.status, paging.body);

  const rows = mockPermissions
    .delegations()
    .filter((delegation) => grantee.data === null || delegation.grantee === grantee.data)
    .filter((delegation) => target.data === null || delegation.target === target.data)
    .filter((delegation) => menuKey.data === null || delegation.menu_key === menuKey.data)
    .filter((delegation) => isActive.data === null || delegation.is_active === isActive.data)
    .sort(
      (a, b) =>
        MOCK_ROLE_LEVELS[b.grantee] - MOCK_ROLE_LEVELS[a.grantee] ||
        MOCK_ROLE_LEVELS[b.target] - MOCK_ROLE_LEVELS[a.target] ||
        a.seq - b.seq,
    )
    .map(delegationItem);
  return ok(pageOf(rows, paging.data.page, paging.data.size));
}

function isDelegator(role: Role): boolean {
  return role === 'super_admin' || role === 'mid_admin';
}

export function createDelegation(account: MockAccount, body: unknown): Outcome<DelegationItem> {
  const invalid = checkBody<DelegationItem>(body, ['grantee_role', 'target_role', 'menu_key', 'scope']);
  if (invalid) return invalid;
  const record = body as Record<string, unknown>;
  if (!isRole(record.grantee_role)) return validationError('grantee_role');
  if (!isRole(record.target_role)) return validationError('target_role');
  if (typeof record.menu_key !== 'string' || record.menu_key === '' || !isMenuKeyValue(record.menu_key)) {
    return validationError('menu_key');
  }
  if (!isScope(record.scope)) return validationError('scope');
  const grantee = record.grantee_role;
  const target = record.target_role;
  const scope = record.scope;

  const actor = actorOf(account);
  if (!isDelegator(actor.role)) return fail(403, PERMISSION_ERRORS.notDelegator);
  const menu = mockPermissions.menu(record.menu_key);
  if (!menu) return fail(404, PERMISSION_ERRORS.menuNotFound, 'menu_key');
  if (MOCK_ROLE_LEVELS[grantee] >= MOCK_ROLE_LEVELS[actor.role]) return fail(403, PERMISSION_ERRORS.granteeNotLower);
  if (grantee === 'user') return fail(400, PERMISSION_ERRORS.invalidDelegation, 'grantee_role');
  if (MOCK_ROLE_LEVELS[target] >= MOCK_ROLE_LEVELS[grantee]) {
    return fail(400, PERMISSION_ERRORS.invalidDelegation, 'target_role');
  }
  const structure = checkAssignable(menu, target, scope, { menu: 'menu_key', scope: 'scope' });
  if (structure) return structure;
  if (!delegated(actor.role, target, menu.key, scope)) return fail(403, PERMISSION_ERRORS.delegateOutOfScope);
  if (mockPermissions.findDelegation(grantee, target, menu.key, scope)) {
    return fail(409, PERMISSION_ERRORS.duplicateDelegation);
  }

  const now = nowKst();
  const created = mockPermissions.addDelegation({ grantee, target, menu: menu.key, scope }, actor.id, now);
  mockPermissions.addHistory({
    kind: 'delegation',
    role: grantee,
    target_role: target,
    menu_key: menu.key,
    scope,
    granted: true,
    before: null,
    after: { is_active: true },
    actor_id: actor.id,
    changed_at: now,
  });
  return ok(delegationItem(created));
}

export function updateDelegation(account: MockAccount, id: string, body: unknown): Outcome<DelegationItem> {
  if (!UUID_PATTERN.test(id)) return validationError('delegation_id');
  const invalid = checkBody<DelegationItem>(body, ['is_active']);
  if (invalid) return invalid;
  const isActive = (body as Record<string, unknown>).is_active;
  if (typeof isActive !== 'boolean') return validationError('is_active');
  const actor = actorOf(account);
  if (!isDelegator(actor.role)) return fail(403, PERMISSION_ERRORS.notDelegator);
  const delegation = mockPermissions.delegation(id);
  if (!delegation) return fail(404, PERMISSION_ERRORS.delegationNotFound);
  if (MOCK_ROLE_LEVELS[delegation.grantee] >= MOCK_ROLE_LEVELS[actor.role]) {
    return fail(403, PERMISSION_ERRORS.granteeNotLower);
  }
  if (!delegated(actor.role, delegation.target, delegation.menu_key, delegation.scope)) {
    return fail(403, PERMISSION_ERRORS.delegateOutOfScope);
  }
  if (delegation.is_active !== isActive) {
    const now = nowKst();
    mockPermissions.setDelegationActive(id, isActive, actor.id, now);
    mockPermissions.addHistory({
      kind: 'delegation',
      role: delegation.grantee,
      target_role: delegation.target,
      menu_key: delegation.menu_key,
      scope: delegation.scope,
      granted: isActive,
      before: { is_active: !isActive },
      after: { is_active: isActive },
      actor_id: actor.id,
      changed_at: now,
    });
  }
  const updated = mockPermissions.delegation(id);
  if (!updated) return fail(404, PERMISSION_ERRORS.delegationNotFound);
  return ok(delegationItem(updated));
}

/* ───── 권한 이력 ───── */

/** 선택 시각: 없거나 null이면 null, 형식이 틀리면 400 INVALID_DATETIME(field) */
function optionalDatetime(record: Record<string, unknown>, key: string): Outcome<string | null> {
  const value = record[key];
  if (value === undefined || value === null) return ok(null);
  if (typeof value !== 'string' || parseKst(value) === null) return fail(400, PERMISSION_ERRORS.invalidDatetime, key);
  return ok(value);
}

export function searchHistory(body: unknown): Outcome<PageResponse<PermissionHistoryItem>> {
  const invalid = checkBody<PageResponse<PermissionHistoryItem>>(body, [
    'role',
    'menu_key',
    'kind',
    'changed_from',
    'changed_to',
    'page',
    'size',
  ]);
  if (invalid) return invalid;
  const record = body as Record<string, unknown>;
  const role = optional(record, 'role', isRole);
  if (!role.ok) return fail(role.status, role.body);
  const menuKey = optional(record, 'menu_key', isMenuKeyValue);
  if (!menuKey.ok) return fail(menuKey.status, menuKey.body);
  const kind = optional(record, 'kind', isKind);
  if (!kind.ok) return fail(kind.status, kind.body);
  const from = optionalDatetime(record, 'changed_from');
  if (!from.ok) return fail(from.status, from.body);
  const to = optionalDatetime(record, 'changed_to');
  if (!to.ok) return fail(to.status, to.body);
  if (from.data !== null && to.data !== null && from.data >= to.data) {
    return fail(400, PERMISSION_ERRORS.invalidRange, 'changed_to');
  }
  const paging = readPage(record);
  if (!paging.ok) return fail(paging.status, paging.body);

  const rows = mockPermissions
    .history()
    .filter((entry) => role.data === null || entry.role === role.data)
    .filter((entry) => menuKey.data === null || entry.menu_key === menuKey.data)
    .filter((entry) => kind.data === null || entry.kind === kind.data)
    .filter((entry) => from.data === null || entry.changed_at >= from.data)
    .filter((entry) => to.data === null || entry.changed_at < to.data)
    .map((entry): PermissionHistoryItem => {
      const actor = entry.actor_id ? mockDb.accountById(entry.actor_id) : null;
      return {
        id: entry.id,
        kind: entry.kind,
        role: entry.role,
        target_role: entry.target_role,
        menu_key: entry.menu_key,
        menu_name: entry.menu_key ? (mockPermissions.menu(entry.menu_key)?.name ?? null) : null,
        scope: entry.scope,
        granted: entry.granted,
        before: entry.before,
        after: entry.after,
        changed_by_login_id: actor?.user.login_id ?? null,
        changed_by_display_name: actor?.user.display_name ?? null,
        changed_at: entry.changed_at,
      };
    });
  return ok(pageOf(rows, paging.data.page, paging.data.size));
}

/* ───── 메뉴 설정(최고관리자) ───── */

function adminMenuNode(menu: MockMenu, children: AdminMenuNode[]): AdminMenuNode {
  return {
    key: menu.key,
    name: menu.name,
    path: menu.path,
    area: menu.area,
    sort_order: menu.sort_order,
    is_active: menu.is_active,
    is_fixed: menu.is_fixed,
    available_actions: [...menu.actions],
    children,
  };
}

function adminMenuSubtree(menu: MockMenu): AdminMenuNode {
  return adminMenuNode(
    menu,
    mockPermissions.childrenOf(menu.key).map((child) => adminMenuNode(child, [])),
  );
}

/** 메뉴 전체 트리: 사용자 영역 다음 관리자 영역, 각각 정렬 순서 */
export function menuTree(): AdminMenuTree {
  const parents = mockPermissions.parents();
  const ordered = [...parents.filter((menu) => menu.area === 'user'), ...parents.filter((menu) => menu.area === 'admin')];
  return { menus: ordered.map(adminMenuSubtree) };
}

type MenuChanges = Partial<Pick<MockMenu, 'name' | 'sort_order' | 'is_active'>>;

/** 보낸 항목(이름·순서·활성)만 바꾸고 이력 1건을 남긴다. 같은 값이면 이력 없음 */
export function updateMenu(account: MockAccount, menuKey: string, body: unknown): Outcome<AdminMenuNode> {
  const invalid = checkBody<AdminMenuNode>(body, ['name', 'sort_order', 'is_active']);
  if (invalid) return invalid;
  const record = body as Record<string, unknown>;
  const sent: MenuChanges = {};
  if ('name' in record) {
    if (typeof record.name !== 'string') return validationError('name', MENU_NAME_REQUIRED);
    const name = stripLikeServer(record.name);
    if (name === '') return validationError('name', MENU_NAME_REQUIRED);
    if (characterLength(name) > MENU_NAME_MAX) return validationError('name', MENU_NAME_TOO_LONG);
    sent.name = name;
  }
  if ('sort_order' in record) {
    const value = record.sort_order;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > SORT_ORDER_MAX) {
      return validationError('sort_order');
    }
    sent.sort_order = value;
  }
  if ('is_active' in record) {
    if (typeof record.is_active !== 'boolean') return validationError('is_active');
    sent.is_active = record.is_active;
  }
  const menu = mockPermissions.menu(menuKey);
  if (!menu) return fail(404, PERMISSION_ERRORS.menuNotFound);
  if (sent.is_active === false && menu.is_fixed) return fail(400, PERMISSION_ERRORS.menuFixed, 'is_active');

  const before: Record<string, PermissionHistoryValue> = {};
  const after: Record<string, PermissionHistoryValue> = {};
  const changes: MenuChanges = {};
  for (const name of ['name', 'sort_order', 'is_active'] as const) {
    const next = sent[name];
    if (next === undefined || next === menu[name]) continue;
    before[name] = menu[name];
    after[name] = next;
    Object.assign(changes, { [name]: next });
  }
  if (Object.keys(after).length > 0) {
    mockPermissions.updateMenu(menuKey, changes);
    mockPermissions.addHistory({
      kind: 'menu',
      role: null,
      target_role: null,
      menu_key: menuKey,
      scope: null,
      granted: null,
      before,
      after,
      actor_id: account.user.id,
      changed_at: nowKst(),
    });
  }
  const updated = mockPermissions.menu(menuKey);
  if (!updated) return fail(404, PERMISSION_ERRORS.menuNotFound);
  return ok(adminMenuSubtree(updated));
}

