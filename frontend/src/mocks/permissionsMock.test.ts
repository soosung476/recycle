/**
 * 권한·메뉴 관리 목 계약(S6-2 AC-11). 목 서버(MSW)에 실제 요청을 보내 백엔드 `app/permissions` 규칙과 같은지 확인한다.
 * 기대값(메뉴 19개·기본 권한표·기본 위임 31개)은 readMe '권한·메뉴' 절을 이 파일에 따로 옮겨 적어 비교한다.
 */
import { describe, expect, it } from 'vitest';
import { ADMIN_MENU_SETTINGS_PATHS, ADMIN_PERMISSION_PATHS, AUTH_PATHS } from '../api/config';
import type { MenuNode } from '../api/types';
import { mockDb } from './db';
import { mockAdmin, mockMidAdmin, mockSuperAdmin, mockTempUser, mockUser, type MockAccount } from './fixtures';
import { apiUrl } from './handlers';

type Json = Record<string, unknown>;

async function call(method: string, path: string, body?: unknown) {
  const response = await fetch(apiUrl(path), {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as Json };
}

function as(account: MockAccount) {
  mockDb.signIn(account);
}

const roles = () => call('GET', ADMIN_PERMISSION_PATHS.roles);
const roleOf = (role: string) => call('GET', ADMIN_PERMISSION_PATHS.role(role));
const setAccess = (role: string, menu: string, granted: boolean) =>
  call('PUT', ADMIN_PERMISSION_PATHS.access(role, menu), { granted });
const setAction = (role: string, menu: string, action: string, granted: boolean) =>
  call('PUT', ADMIN_PERMISSION_PATHS.action(role, menu, action), { granted });
const searchDelegations = (body: Json = {}) =>
  call('POST', ADMIN_PERMISSION_PATHS.delegationsSearch, { page: 1, size: 100, ...body });
const createDelegation = (body: Json) => call('POST', ADMIN_PERMISSION_PATHS.delegations, body);
const patchDelegation = (id: string, isActive: boolean) =>
  call('PATCH', ADMIN_PERMISSION_PATHS.delegation(id), { is_active: isActive });
const searchHistory = (body: Json = {}) => call('POST', ADMIN_PERMISSION_PATHS.historySearch, { page: 1, size: 100, ...body });
const menuTree = () => call('GET', ADMIN_MENU_SETTINGS_PATHS.tree);
const patchMenu = (key: string, body: Json) => call('PATCH', ADMIN_MENU_SETTINGS_PATHS.menu(key), body);
const myMenus = async () => (await call('GET', AUTH_PATHS.permissions)).body.menus as MenuNode[];

/* ───── readMe '권한·메뉴'의 표를 옮겨 적은 기대값 ───── */

const MENU_KEYS = [
  'user_analysis',
  'dashboard',
  'bins',
  'user_account',
  'my_profile',
  'my_password',
  'admin_analysis',
  'admin_dashboard',
  'admin_bins',
  'admin_operations',
  'admin_requests',
  'admin_results',
  'admin_raw_data',
  'admin_system',
  'admin_members',
  'admin_permissions',
  'admin_account',
  'admin_my_profile',
  'admin_my_password',
];

const FIXED_KEYS = ['user_account', 'my_profile', 'my_password', 'admin_account', 'admin_my_profile', 'admin_my_password'];

/** 기본 권한표: 역할 → 메뉴 → 부여된 기능 */
const DEFAULT_TABLE: Record<string, Record<string, string[]>> = {
  super_admin: {
    admin_dashboard: ['read'],
    admin_bins: ['read'],
    admin_requests: ['read', 'status'],
    admin_results: ['read', 'apply', 'download'],
    admin_raw_data: ['read'],
    admin_members: ['read', 'create', 'update', 'delete', 'status'],
    admin_permissions: ['read', 'update'],
  },
  mid_admin: {
    admin_dashboard: ['read'],
    admin_bins: ['read'],
    admin_requests: ['read', 'status'],
    admin_results: ['read', 'apply', 'download'],
    admin_raw_data: ['read'],
    admin_members: ['read', 'create', 'update', 'status'],
    admin_permissions: ['read', 'update'],
  },
  admin: {
    admin_dashboard: ['read'],
    admin_bins: ['read'],
    admin_requests: ['read', 'status'],
    admin_results: ['read', 'download'],
    admin_raw_data: ['read'],
    admin_members: ['read', 'create', 'update', 'status'],
    admin_permissions: ['read', 'update'],
  },
  user: { dashboard: ['read'], bins: ['read', 'create'] },
};

interface Cell {
  menu: string;
  scope: string;
  granted: boolean;
  editable: boolean;
}

/** 역할 권한 응답 → 하위 메뉴 칸 목록 */
function cellsOf(body: Json): Cell[] {
  const cells: Cell[] = [];
  for (const parent of body.menus as Json[]) {
    expect(parent.access).toBeNull();
    expect(parent.actions).toEqual([]);
    for (const child of parent.children as Json[]) {
      const access = child.access as { granted: boolean; editable: boolean };
      cells.push({ menu: child.key as string, scope: 'access', ...access });
      for (const action of child.actions as Json[]) {
        cells.push({
          menu: child.key as string,
          scope: action.action as string,
          granted: action.granted as boolean,
          editable: action.editable as boolean,
        });
      }
    }
  }
  return cells;
}

function cell(body: Json, menu: string, scope: string): Cell | undefined {
  return cellsOf(body).find((item) => item.menu === menu && item.scope === scope);
}

function editableCells(body: Json): string[] {
  return cellsOf(body)
    .filter((item) => item.editable)
    .map((item) => `${item.menu}:${item.scope}`);
}

function flatKeys(nodes: Json[]): string[] {
  return nodes.flatMap((node) => [node.key as string, ...flatKeys((node.children as Json[]) ?? [])]);
}

async function historyTotal(): Promise<number> {
  as(mockSuperAdmin);
  return (await searchHistory()).body.total as number;
}

async function delegationId(grantee: string, target: string, menu: string, scope: string): Promise<string> {
  const { body } = await searchDelegations({ grantee_role: grantee, target_role: target, menu_key: menu });
  const found = (body.items as Json[]).find((item) => item.scope === scope);
  if (!found) throw new Error('위임이 없습니다');
  return found.id as string;
}

describe('시드(AC-11)', () => {
  it('메뉴 19개를 사용자 영역·관리자 영역 순서로 주고 고정 메뉴 6개를 표시한다', async () => {
    as(mockSuperAdmin);
    const { status, body } = await menuTree();
    expect(status).toBe(200);
    const nodes = body.menus as Json[];
    expect(flatKeys(nodes)).toEqual(MENU_KEYS);
    expect(nodes.map((node) => node.area)).toEqual(['user', 'user', 'admin', 'admin', 'admin', 'admin']);
    const all = nodes.flatMap((node) => [node, ...(node.children as Json[])]);
    expect(all.filter((node) => node.is_fixed).map((node) => node.key)).toEqual(FIXED_KEYS);
    expect(all.every((node) => node.is_active)).toBe(true);
    const members = all.find((node) => node.key === 'admin_members');
    expect(members?.available_actions).toEqual(['read', 'create', 'update', 'delete', 'status']);
  });

  it.each(Object.entries(DEFAULT_TABLE))('기본 권한표: %s', async (role, table) => {
    as(mockSuperAdmin);
    const { body } = await roleOf(role);
    const granted = cellsOf(body).filter((item) => item.granted && !FIXED_KEYS.includes(item.menu));
    const expected = Object.entries(table).flatMap(([menu, actions]) => [
      `${menu}:access`,
      ...actions.map((action) => `${menu}:${action}`),
    ]);
    expect(granted.map((item) => `${item.menu}:${item.scope}`).sort()).toEqual(expected.sort());
    // 고정 메뉴는 늘 접근(바꿀 수 없음)
    for (const item of cellsOf(body).filter((entry) => FIXED_KEYS.includes(entry.menu))) {
      expect(item).toMatchObject({ scope: 'access', granted: true, editable: false });
    }
  });

  it('기본 위임 31개: 중간관리자→일반 관리자 21, 중간관리자→사용자 5, 일반 관리자→사용자 5, 모두 유효·변경자 없음', async () => {
    as(mockSuperAdmin);
    const { body } = await searchDelegations();
    expect(body.total).toBe(31);
    const items = body.items as Json[];
    const pairs = items.map((item) => `${item.grantee_role}>${item.target_role}`);
    expect(pairs.filter((pair) => pair === 'mid_admin>admin')).toHaveLength(21);
    expect(pairs.filter((pair) => pair === 'mid_admin>user')).toHaveLength(5);
    expect(pairs.filter((pair) => pair === 'admin>user')).toHaveLength(5);
    // 정렬: 위임받는 역할·대상 역할 높은 순
    expect(pairs).toEqual([...pairs].sort((a, b) => order(a) - order(b)));
    expect(items.every((item) => item.is_active === true && item.changed_by_login_id === null)).toBe(true);
    // 중간관리자→일반 관리자: 회원 관리는 접근 + read·create·update·status(delete 없음)
    const members = items
      .filter((item) => item.grantee_role === 'mid_admin' && item.target_role === 'admin' && item.menu_key === 'admin_members')
      .map((item) => item.scope);
    expect(members).toEqual(['access', 'read', 'create', 'update', 'status']);
    expect((await searchHistory()).body.total).toBe(0);
  });
});

function order(pair: string): number {
  return ['mid_admin>admin', 'mid_admin>user', 'admin>user'].indexOf(pair);
}

describe('manageable·editable 계산(AC-11)', () => {
  it('최고관리자: 하위 세 역할 관리 가능, 하위 역할의 고정 아닌 칸은 모두 바꿀 수 있고 최고관리자 역할은 모두 못 바꾼다', async () => {
    as(mockSuperAdmin);
    const list = (await roles()).body.roles as Json[];
    expect(list.map((item) => [item.role, item.name, item.manageable])).toEqual([
      ['super_admin', '최고관리자', false],
      ['mid_admin', '중간관리자', true],
      ['admin', '일반 관리자', true],
      ['user', '사용자', true],
    ]);
    expect(editableCells((await roleOf('super_admin')).body)).toEqual([]);
    const mid = (await roleOf('mid_admin')).body;
    expect(mid).toMatchObject({ role: 'mid_admin', area: 'admin', manageable: true });
    expect(cellsOf(mid).filter((item) => !FIXED_KEYS.includes(item.menu)).every((item) => item.editable)).toBe(true);
    const user = (await roleOf('user')).body;
    expect(user.area).toBe('user');
    expect(editableCells(user)).toEqual(['dashboard:access', 'dashboard:read', 'bins:access', 'bins:read', 'bins:create']);
  });

  it('중간관리자: 일반 관리자·사용자 관리 가능, 칸은 자기 위임 범위만(회원 관리 삭제는 못 바꿈)', async () => {
    as(mockMidAdmin);
    const list = (await roles()).body.roles as Json[];
    expect(list.map((item) => item.manageable)).toEqual([false, false, true, true]);
    const admin = (await roleOf('admin')).body;
    expect(cell(admin, 'admin_members', 'delete')).toMatchObject({ editable: false, granted: false });
    expect(cell(admin, 'admin_members', 'status')).toMatchObject({ editable: true });
    expect(cell(admin, 'admin_results', 'apply')).toMatchObject({ editable: true, granted: false });
    expect(editableCells((await roleOf('mid_admin')).body)).toEqual([]);
    expect(editableCells((await roleOf('super_admin')).body)).toEqual([]);
  });

  it('일반 관리자: 사용자만 관리 가능하고 사용자 칸은 모두 위임 범위, 위임을 끄면 그 칸만 못 바꾼다', async () => {
    as(mockAdmin);
    const list = (await roles()).body.roles as Json[];
    expect(list.map((item) => item.manageable)).toEqual([false, false, false, true]);
    expect(editableCells((await roleOf('admin')).body)).toEqual([]);
    expect(editableCells((await roleOf('user')).body)).toHaveLength(5);

    as(mockSuperAdmin);
    const id = await delegationId('admin', 'user', 'bins', 'create');
    expect((await patchDelegation(id, false)).status).toBe(200);
    as(mockAdmin);
    expect(cell((await roleOf('user')).body, 'bins', 'create')).toMatchObject({ editable: false });
    expect(cell((await roleOf('user')).body, 'bins', 'read')).toMatchObject({ editable: true });
  });

  it('없는 역할은 404', async () => {
    as(mockSuperAdmin);
    expect((await roleOf('owner')).status).toBe(404);
  });
});

describe('권한 부여·회수 규칙(AC-11)', () => {
  it('동급·상위 역할은 403이고 바꾸지 않는다', async () => {
    as(mockSuperAdmin);
    expect((await setAction('super_admin', 'admin_bins', 'read', false)).status).toBe(403);
    as(mockMidAdmin);
    expect((await setAction('mid_admin', 'admin_bins', 'read', false)).status).toBe(403);
    as(mockAdmin);
    expect((await setAction('mid_admin', 'admin_bins', 'read', false)).body.code).toBe('FORBIDDEN');
    expect((await setAccess('admin', 'admin_bins', false)).status).toBe(403);
    expect(await historyTotal()).toBe(0);
  });

  it('위임 범위 밖은 403(중간관리자 → 일반 관리자 회원 관리 삭제)', async () => {
    as(mockMidAdmin);
    const response = await setAction('admin', 'admin_members', 'delete', true);
    expect(response.status).toBe(403);
    expect(response.body.message).toBe('위임받은 범위 밖의 권한입니다.');
  });

  it.each([
    ['user', 'admin_bins', 'access', 'MENU_AREA_MISMATCH'],
    ['admin', 'dashboard', 'read', 'MENU_AREA_MISMATCH'],
    ['admin', 'admin_system', 'access', 'PARENT_MENU_NOT_ASSIGNABLE'],
    ['admin', 'admin_my_profile', 'access', 'MENU_FIXED'],
    ['admin', 'admin_account', 'access', 'MENU_FIXED'],
    ['admin', 'admin_bins', 'create', 'ACTION_NOT_AVAILABLE'],
  ])('구조 오류 400: %s %s %s → %s', async (role, menu, scope, code) => {
    as(mockSuperAdmin);
    const response = scope === 'access' ? await setAccess(role, menu, true) : await setAction(role, menu, scope, true);
    expect(response.status).toBe(400);
    expect(response.body.code).toBe(code);
  });

  it('없는 역할·메뉴는 404', async () => {
    as(mockSuperAdmin);
    expect((await setAccess('owner', 'bins', true)).status).toBe(404);
    expect((await setAccess('user', 'no_such_menu', true)).status).toBe(404);
  });

  it('바뀌면 changed true·이력 1건, 같은 값이면 changed false·이력 없음(일반 관리자의 위임 범위)', async () => {
    as(mockAdmin);
    const first = await setAction('user', 'bins', 'create', false);
    expect(first).toEqual({
      status: 200,
      body: { role: 'user', menu_key: 'bins', scope: 'create', granted: false, changed: true },
    });
    const again = await setAction('user', 'bins', 'create', false);
    expect(again.body).toMatchObject({ granted: false, changed: false });
    const items = (await searchHistory()).body.items as Json[];
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: 'permission',
      role: 'user',
      target_role: null,
      menu_key: 'bins',
      menu_name: '수거함',
      scope: 'create',
      granted: false,
      before: { granted: true },
      after: { granted: false },
      changed_by_login_id: mockAdmin.user.login_id,
    });
  });

  it('admin_permissions update가 없으면 변경 API는 403, 조회는 된다', async () => {
    const menus = mockDb.menusFor('admin').map((menu) => ({
      ...menu,
      children: menu.children.map((child) =>
        child.key === 'admin_permissions' ? { ...child, actions: ['read' as const] } : child,
      ),
    }));
    mockDb.setMenus('admin', menus);
    as(mockAdmin);
    expect((await roles()).status).toBe(200);
    expect((await searchDelegations()).status).toBe(200);
    expect((await setAction('user', 'bins', 'create', false)).status).toBe(403);
    expect((await patchMenu('bins', { name: 'x' })).status).toBe(403);
  });
});

describe('위임 규칙(AC-11)', () => {
  const NEW = { grantee_role: 'mid_admin', target_role: 'admin', menu_key: 'admin_members', scope: 'delete' };

  it('일반 관리자는 위임을 만들거나 바꿀 수 없다(403)', async () => {
    as(mockSuperAdmin);
    const id = await delegationId('admin', 'user', 'bins', 'create');
    as(mockAdmin);
    expect((await createDelegation({ ...NEW, grantee_role: 'admin', target_role: 'user', menu_key: 'bins' })).status).toBe(403);
    expect((await patchDelegation(id, false)).status).toBe(403);
  });

  it('위임받는 역할이 요청자보다 높거나 같으면 403, user이거나 대상이 낮지 않으면 400 INVALID_DELEGATION', async () => {
    as(mockMidAdmin);
    expect((await createDelegation({ ...NEW, grantee_role: 'mid_admin', target_role: 'admin' })).status).toBe(403);
    as(mockSuperAdmin);
    const userGrantee = await createDelegation({ ...NEW, grantee_role: 'user', target_role: 'user', menu_key: 'bins', scope: 'read' });
    expect(userGrantee.status).toBe(400);
    expect(userGrantee.body).toMatchObject({ code: 'INVALID_DELEGATION', field: 'grantee_role' });
    const notLower = await createDelegation({ ...NEW, grantee_role: 'admin', target_role: 'admin' });
    expect(notLower.body).toMatchObject({ code: 'INVALID_DELEGATION', field: 'target_role' });
    const area = await createDelegation({ ...NEW, target_role: 'user' });
    expect(area.body).toMatchObject({ code: 'MENU_AREA_MISMATCH', field: 'menu_key' });
    const action = await createDelegation({ ...NEW, menu_key: 'admin_bins' });
    expect(action.body).toMatchObject({ code: 'ACTION_NOT_AVAILABLE', field: 'scope' });
    const fixed = await createDelegation({ ...NEW, menu_key: 'admin_my_profile', scope: 'access' });
    expect(fixed.body).toMatchObject({ code: 'MENU_FIXED', field: 'menu_key' });
    const missing = await createDelegation({ ...NEW, menu_key: 'no_such_menu' });
    expect(missing).toMatchObject({ status: 404, body: { field: 'menu_key' } });
  });

  it('새 위임은 201(유효·변경자 기록·이력 before null), 같은 위임은 409 DUPLICATE_DELEGATION', async () => {
    as(mockSuperAdmin);
    const created = await createDelegation(NEW);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      ...NEW,
      menu_name: '회원 관리',
      is_active: true,
      changed_by_login_id: mockSuperAdmin.user.login_id,
      changed_by_display_name: mockSuperAdmin.user.display_name,
    });
    const duplicate = await createDelegation(NEW);
    expect(duplicate).toMatchObject({ status: 409, body: { code: 'DUPLICATE_DELEGATION' } });
    const seeded = await createDelegation({ grantee_role: 'admin', target_role: 'user', menu_key: 'bins', scope: 'create' });
    expect(seeded.status).toBe(409);
    const history = (await searchHistory({ kind: 'delegation' })).body.items as Json[];
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ role: 'mid_admin', target_role: 'admin', granted: true, before: null, after: { is_active: true } });
    expect((await searchDelegations()).body.total).toBe(32);
  });

  it('중간관리자는 자기 위임 범위가 꺼지면 그 범위를 위임·변경할 수 없다(403)', async () => {
    as(mockSuperAdmin);
    const midToUser = await delegationId('mid_admin', 'user', 'bins', 'create');
    const adminToUser = await delegationId('admin', 'user', 'bins', 'create');
    expect((await patchDelegation(midToUser, false)).body).toMatchObject({ is_active: false });
    as(mockMidAdmin);
    expect((await createDelegation({ grantee_role: 'admin', target_role: 'user', menu_key: 'bins', scope: 'create' })).status).toBe(403);
    expect((await patchDelegation(adminToUser, false)).status).toBe(403);
    // 범위 안(조회)은 중간관리자도 바꿀 수 있다.
    const readId = await delegationId('admin', 'user', 'bins', 'read');
    expect((await patchDelegation(readId, false)).body).toMatchObject({
      is_active: false,
      changed_by_login_id: mockMidAdmin.user.login_id,
    });
  });

  it('없는 위임은 404, UUID가 아니면 400, 같은 값이면 이력 없음', async () => {
    as(mockSuperAdmin);
    expect((await patchDelegation('00000000-0000-4000-8000-999999999999', false)).status).toBe(404);
    expect((await patchDelegation('not-a-uuid', false)).status).toBe(400);
    const id = await delegationId('admin', 'user', 'dashboard', 'read');
    expect((await patchDelegation(id, true)).status).toBe(200);
    expect(await historyTotal()).toBe(0);
  });

  it('검색 조건(위임받는 역할·대상 역할·메뉴·유효 여부)과 페이지', async () => {
    as(mockSuperAdmin);
    const id = await delegationId('mid_admin', 'user', 'dashboard', 'access');
    await patchDelegation(id, false);
    const active = await searchDelegations({ grantee_role: 'mid_admin', is_active: true, page: 1, size: 20 });
    expect(active.body).toMatchObject({ total: 25, page: 1, size: 20 });
    expect((active.body.items as Json[])).toHaveLength(20);
    const page2 = await searchDelegations({ grantee_role: 'mid_admin', is_active: true, page: 2, size: 20 });
    expect((page2.body.items as Json[])).toHaveLength(5);
    const inactive = await searchDelegations({ is_active: false });
    expect((inactive.body.items as Json[]).map((item) => item.id)).toEqual([id]);
    expect((await searchDelegations({ grantee_role: 'owner' })).status).toBe(400);
    expect((await searchDelegations({ unknown: 1 })).status).toBe(400);
  });
});

describe('메뉴 설정 규칙(AC-11)', () => {
  it('최고관리자가 아니면 메뉴 트리·변경이 403', async () => {
    as(mockMidAdmin);
    expect((await menuTree()).status).toBe(403);
    expect((await patchMenu('admin_bins', { name: '수거함 목록' })).status).toBe(403);
    as(mockAdmin);
    expect((await menuTree()).status).toBe(403);
  });

  it('고정 메뉴 비활성은 400 MENU_FIXED(field is_active), 이름·순서는 바꿀 수 있다', async () => {
    as(mockSuperAdmin);
    const response = await patchMenu('admin_my_profile', { is_active: false });
    expect(response).toMatchObject({ status: 400, body: { code: 'MENU_FIXED', field: 'is_active' } });
    expect((await patchMenu('admin_my_profile', { name: '내 프로필', sort_order: 5 })).status).toBe(200);
  });

  it('이름은 앞뒤 공백 제거 후 1~50자, 순서는 0 이상 정수, 알 수 없는 항목은 400', async () => {
    as(mockSuperAdmin);
    expect((await patchMenu('admin_bins', { name: '   ' })).body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'name' });
    expect((await patchMenu('admin_bins', { name: '가'.repeat(51) })).body).toMatchObject({ field: 'name' });
    expect((await patchMenu('admin_bins', { name: null })).body).toMatchObject({ field: 'name' });
    expect((await patchMenu('admin_bins', { sort_order: -1 })).body).toMatchObject({ field: 'sort_order' });
    expect((await patchMenu('admin_bins', { sort_order: 1.5 })).body).toMatchObject({ field: 'sort_order' });
    expect((await patchMenu('admin_bins', { path: '/x' })).body).toMatchObject({ field: 'path' });
    expect((await patchMenu('no_such_menu', { name: 'x' })).status).toBe(404);
    const ok = await patchMenu('admin_bins', { name: `  ${'가'.repeat(50)}  ` });
    expect(ok.status).toBe(200);
    expect(ok.body.name).toBe('가'.repeat(50));
  });

  it('바뀐 항목만 이력(before·after)으로 남기고 같은 값이면 이력이 없다', async () => {
    as(mockSuperAdmin);
    const response = await patchMenu('admin_bins', { name: '수거함 목록', sort_order: 2, is_active: true });
    expect(response.body).toMatchObject({ key: 'admin_bins', name: '수거함 목록', sort_order: 2, is_active: true, area: 'admin' });
    await patchMenu('admin_bins', { name: '수거함 목록' });
    const items = (await searchHistory({ kind: 'menu' })).body.items as Json[];
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: 'menu',
      role: null,
      scope: null,
      granted: null,
      menu_key: 'admin_bins',
      menu_name: '수거함 목록',
      before: { name: '수거함' },
      after: { name: '수거함 목록' },
    });
  });
});

describe('권한 이력 검색(AC-11)', () => {
  it('최신순·종류·역할·메뉴·기간 조건, 잘못된 시각은 400 INVALID_DATETIME, 시작 >= 종료는 400 INVALID_RANGE(field changed_to)', async () => {
    as(mockSuperAdmin);
    await setAction('user', 'bins', 'create', false);
    await patchMenu('dashboard', { sort_order: 9 });
    const all = (await searchHistory()).body.items as Json[];
    expect(all.map((item) => item.kind)).toEqual(['menu', 'permission']);
    expect(((await searchHistory({ kind: 'permission' })).body.items as Json[]).map((item) => item.kind)).toEqual(['permission']);
    expect((await searchHistory({ role: 'user' })).body.total).toBe(1);
    expect((await searchHistory({ menu_key: 'dashboard' })).body.total).toBe(1);
    expect((await searchHistory({ changed_from: '2000-01-01 00:00:00', changed_to: '2000-01-02 00:00:00' })).body.total).toBe(0);
    expect((await searchHistory({ changed_from: '2000-01-01 00:00:00' })).body.total).toBe(2);
    const bad = await searchHistory({ changed_from: '2026-12-01T00:00:00' });
    expect(bad).toMatchObject({ status: 400, body: { code: 'INVALID_DATETIME', field: 'changed_from' } });
    const range = await searchHistory({ changed_from: '2026-12-02 00:00:00', changed_to: '2026-12-02 00:00:00' });
    expect(range).toMatchObject({ status: 400, body: { code: 'INVALID_RANGE', field: 'changed_to' } });
  });
});

describe('내 메뉴 계산(AC-11)', () => {
  function keys(menus: MenuNode[]): string[] {
    return menus.flatMap((menu) => [menu.key, ...menu.children.map((child) => child.key)]);
  }

  it('상위 메뉴가 비활성이면 하위 전체를 빼고, 그 하위의 API도 403이다', async () => {
    as(mockSuperAdmin);
    await patchMenu('admin_system', { is_active: false });
    as(mockMidAdmin);
    const menus = await myMenus();
    expect(keys(menus)).not.toContain('admin_system');
    expect(keys(menus)).not.toContain('admin_members');
    expect(keys(menus)).not.toContain('admin_permissions');
    expect((await roles()).status).toBe(403);
  });

  it('접근을 회수한 메뉴는 빠지고(실행권이 남아 있어도), 볼 하위가 없는 상위도 빠진다', async () => {
    as(mockSuperAdmin);
    await setAccess('user', 'bins', false);
    as(mockUser);
    expect(keys(await myMenus())).toEqual(['user_analysis', 'dashboard', 'user_account', 'my_profile', 'my_password']);
    as(mockSuperAdmin);
    await setAccess('user', 'dashboard', false);
    as(mockUser);
    expect(keys(await myMenus())).toEqual(['user_account', 'my_profile', 'my_password']);
  });

  it('비활성 하위 메뉴는 빠지고, 실행권 회수·순서·이름 변경이 반영된다', async () => {
    as(mockSuperAdmin);
    await patchMenu('admin_raw_data', { is_active: false });
    await patchMenu('bins', { sort_order: 0, name: '내 수거함' });
    await setAction('user', 'bins', 'create', false);
    as(mockUser);
    const menus = await myMenus();
    expect(menus[0].children.map((child) => [child.key, child.name, child.actions])).toEqual([
      ['bins', '내 수거함', ['read']],
      ['dashboard', '대시보드', ['read']],
    ]);
    as(mockAdmin);
    expect(keys(await myMenus())).not.toContain('admin_raw_data');
  });

  it('임시 비밀번호 변경이 필요한 계정은 빈 목록이다', async () => {
    as(mockTempUser);
    expect(await myMenus()).toEqual([]);
  });

  it('reset() 뒤 시드(메뉴·권한·위임·이력)로 돌아간다', async () => {
    as(mockSuperAdmin);
    await patchMenu('admin_bins', { name: '바뀐 이름', is_active: false });
    await setAccess('user', 'bins', false);
    await createDelegation({ grantee_role: 'mid_admin', target_role: 'admin', menu_key: 'admin_members', scope: 'delete' });
    mockDb.reset();
    as(mockSuperAdmin);
    const tree = (await menuTree()).body.menus as Json[];
    const adminBins = tree.flatMap((node) => node.children as Json[]).find((node) => node.key === 'admin_bins');
    expect(adminBins).toMatchObject({ name: '수거함', is_active: true });
    expect((await searchDelegations()).body.total).toBe(31);
    expect((await searchHistory()).body.total).toBe(0);
    as(mockUser);
    expect(keys(await myMenus())).toContain('bins');
  });
});
