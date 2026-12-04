/**
 * 권한·메뉴 목 저장소(S6-2). 백엔드 `app/permissions/catalog.py`의 메뉴 19개·기본 권한표·기본 위임 31개를
 * 시드로 넣고, 메뉴 설정·권한·위임·권한 이력을 메모리에서 바꾼다. `reset()`(mockDb.reset이 부른다)으로 시드로 돌아간다.
 *
 * - 이 모듈은 상태와 상태를 직접 읽고 바꾸는 함수만 둔다. 요청 검사·오류 응답은 permissionsMock.ts가 한다.
 * - 내 메뉴(`myMenus`)는 백엔드 `service.my_menus`와 같게 계산한다. 목의 다른 API(회원 관리·수거함 등)도
 *   mockDb.menusFor(=이 계산, 테스트 재정의가 있으면 그 값)로 권한을 판정한다.
 */
import type { MenuAction, MenuArea, MenuNode, PermissionHistoryKind, PermissionHistoryValue, Role, Scope } from '../api/types';

/** 역할 높이(클수록 높다). 백엔드 역할 서열 super_admin > mid_admin > admin > user */
export const MOCK_ROLE_LEVELS: Record<Role, number> = { super_admin: 3, mid_admin: 2, admin: 1, user: 0 };

/** 역할 목록 순서(상위 역할부터)와 이름(백엔드 역할 시드) */
export const MOCK_ROLES: readonly { role: Role; name: string }[] = [
  { role: 'super_admin', name: '최고관리자' },
  { role: 'mid_admin', name: '중간관리자' },
  { role: 'admin', name: '일반 관리자' },
  { role: 'user', name: '사용자' },
];

export const MOCK_ACTIONS: readonly MenuAction[] = ['read', 'create', 'update', 'delete', 'download', 'apply', 'status'];

export function areaOfRole(role: Role): MenuArea {
  return role === 'user' ? 'user' : 'admin';
}

export interface MockMenu {
  key: string;
  name: string;
  path: string | null;
  /** 상위 메뉴 키. 상위 메뉴는 null */
  parent: string | null;
  area: MenuArea;
  sort_order: number;
  is_active: boolean;
  is_fixed: boolean;
  /** 사용 가능한 기능(카탈로그 순서) */
  actions: MenuAction[];
}

type MenuSeed = Omit<MockMenu, 'is_active'>;

function group(key: string, name: string, area: MenuArea, order: number, fixed = false): MenuSeed {
  return { key, name, path: null, parent: null, area, sort_order: order, is_fixed: fixed, actions: [] };
}

function leaf(
  key: string,
  name: string,
  path: string,
  parent: string,
  area: MenuArea,
  order: number,
  actions: MenuAction[] = [],
  fixed = false,
): MenuSeed {
  return { key, name, path, parent, area, sort_order: order, is_fixed: fixed, actions };
}

/** 메뉴 시드 19개(상위 메뉴 다음에 그 하위 메뉴, 백엔드 MENU_SPECS 순서) */
export const MOCK_MENU_SEEDS: readonly MenuSeed[] = [
  group('user_analysis', '분석', 'user', 1),
  leaf('dashboard', '대시보드', '/dashboard', 'user_analysis', 'user', 1, ['read']),
  leaf('bins', '수거함', '/bins', 'user_analysis', 'user', 2, ['read', 'create']),
  group('user_account', '내 계정', 'user', 2, true),
  leaf('my_profile', '내 정보', '/me', 'user_account', 'user', 1, [], true),
  leaf('my_password', '비밀번호 변경', '/me/password', 'user_account', 'user', 2, [], true),
  group('admin_analysis', '분석', 'admin', 1),
  leaf('admin_dashboard', '대시보드', '/admin/dashboard', 'admin_analysis', 'admin', 1, ['read']),
  leaf('admin_bins', '수거함', '/admin/bins', 'admin_analysis', 'admin', 2, ['read']),
  group('admin_operations', '운영', 'admin', 2),
  leaf('admin_requests', '조치 요청 관리', '/admin/requests', 'admin_operations', 'admin', 1, ['read', 'status']),
  leaf('admin_results', '전처리 결과 관리', '/admin/results', 'admin_operations', 'admin', 2, ['read', 'apply', 'download']),
  leaf('admin_raw_data', '별도 데이터 관리', '/admin/raw-data', 'admin_operations', 'admin', 3, ['read']),
  group('admin_system', '시스템', 'admin', 3),
  leaf('admin_members', '회원 관리', '/admin/members', 'admin_system', 'admin', 1, ['read', 'create', 'update', 'delete', 'status']),
  leaf('admin_permissions', '권한·메뉴 관리', '/admin/permissions', 'admin_system', 'admin', 2, ['read', 'update']),
  group('admin_account', '내 계정', 'admin', 4, true),
  leaf('admin_my_profile', '내 정보', '/admin/me', 'admin_account', 'admin', 1, [], true),
  leaf('admin_my_password', '비밀번호 변경', '/admin/me/password', 'admin_account', 'admin', 2, [], true),
];

/** 권한을 주고받는 메뉴: 그 영역의 고정이 아닌 하위 메뉴(시드 순서) */
function assignableSeeds(area: MenuArea): MenuSeed[] {
  return MOCK_MENU_SEEDS.filter((menu) => menu.area === area && menu.parent !== null && !menu.is_fixed);
}

type RolePermissionSeed = Record<string, readonly MenuAction[]>;

const MID_ADMIN_PERMISSIONS: RolePermissionSeed = {
  admin_dashboard: ['read'],
  admin_bins: ['read'],
  admin_requests: ['read', 'status'],
  admin_results: ['read', 'apply', 'download'],
  admin_raw_data: ['read'],
  admin_members: ['read', 'create', 'update', 'status'],
  admin_permissions: ['read', 'update'],
};

/** 기본 권한표: 역할 → {접근권을 주는 메뉴: 그 메뉴에서 주는 기능} */
export const MOCK_DEFAULT_ROLE_PERMISSIONS: Record<Role, RolePermissionSeed> = {
  super_admin: Object.fromEntries(assignableSeeds('admin').map((menu) => [menu.key, menu.actions])),
  mid_admin: MID_ADMIN_PERMISSIONS,
  admin: { ...MID_ADMIN_PERMISSIONS, admin_results: ['read', 'download'] },
  user: { dashboard: ['read'], bins: ['read', 'create'] },
};

export interface MockDelegationSeed {
  grantee: Role;
  target: Role;
  menu: string;
  scope: Scope;
}

function accessAndActions(grantee: Role, target: Role, permissions: RolePermissionSeed): MockDelegationSeed[] {
  return Object.entries(permissions).flatMap(([menu, actions]) => [
    { grantee, target, menu, scope: 'access' as Scope },
    ...actions.map((action) => ({ grantee, target, menu, scope: action as Scope })),
  ]);
}

const userMenusWithAllActions = (): RolePermissionSeed =>
  Object.fromEntries(assignableSeeds('user').map((menu) => [menu.key, menu.actions]));

/** 기본 위임 31개(백엔드 DEFAULT_DELEGATIONS 순서) */
export const MOCK_DEFAULT_DELEGATIONS: readonly MockDelegationSeed[] = [
  ...accessAndActions(
    'mid_admin',
    'admin',
    Object.fromEntries(assignableSeeds('admin').map((menu) => [menu.key, MID_ADMIN_PERMISSIONS[menu.key] ?? []])),
  ),
  ...accessAndActions('mid_admin', 'user', userMenusWithAllActions()),
  ...accessAndActions('admin', 'user', userMenusWithAllActions()),
];

/** 시드(기본 위임)를 넣은 시각 */
export const MOCK_PERMISSION_SEEDED_AT = '2026-12-01 09:00:00';

export interface MockDelegation {
  id: string;
  /** 정렬 보조(같은 역할 쌍이면 만든 순서) */
  seq: number;
  grantee: Role;
  target: Role;
  menu_key: string;
  scope: Scope;
  is_active: boolean;
  /** 마지막 변경자 계정 id(시드는 null) */
  changed_by: string | null;
  changed_at: string;
}

export interface MockPermissionHistory {
  id: string;
  seq: number;
  kind: PermissionHistoryKind;
  role: Role | null;
  target_role: Role | null;
  menu_key: string | null;
  scope: Scope | null;
  granted: boolean | null;
  before: Record<string, PermissionHistoryValue> | null;
  after: Record<string, PermissionHistoryValue> | null;
  /** 변경자 계정 id */
  actor_id: string | null;
  changed_at: string;
}

/** UUID 모양의 결정적 id(목 전용) */
function mockUuid(prefix: number, n: number): string {
  return `00000000-0000-4000-8${String(prefix).padStart(3, '0')}-${String(n).padStart(12, '0')}`;
}

/** 칸 키: 역할 → 메뉴 → 부여된 범위(access·기능) */
type GrantMap = Map<Role, Map<string, Set<Scope>>>;

function seedGrants(): GrantMap {
  const grants: GrantMap = new Map();
  for (const { role } of MOCK_ROLES) {
    const byMenu = new Map<string, Set<Scope>>();
    for (const [menu, actions] of Object.entries(MOCK_DEFAULT_ROLE_PERMISSIONS[role])) {
      byMenu.set(menu, new Set<Scope>(['access', ...actions]));
    }
    grants.set(role, byMenu);
  }
  return grants;
}

function seedMenus(): MockMenu[] {
  return MOCK_MENU_SEEDS.map((menu) => ({ ...menu, actions: [...menu.actions], is_active: true }));
}

function seedDelegations(): MockDelegation[] {
  return MOCK_DEFAULT_DELEGATIONS.map((seed, index) => ({
    id: mockUuid(1, index + 1),
    seq: index + 1,
    grantee: seed.grantee,
    target: seed.target,
    menu_key: seed.menu,
    scope: seed.scope,
    is_active: true,
    changed_by: null,
    changed_at: MOCK_PERMISSION_SEEDED_AT,
  }));
}

export type MockPermissionHistoryInput = Omit<MockPermissionHistory, 'id' | 'seq'>;

function createPermissionStore() {
  let menus = seedMenus();
  let grants = seedGrants();
  let delegations = seedDelegations();
  let delegationCount = delegations.length;
  let history: MockPermissionHistory[] = [];
  let historyCount = 0;

  /** 형제 사이 정렬: 순서, 같으면 시드 순서 */
  function sorted(list: MockMenu[]): MockMenu[] {
    const index = (menu: MockMenu) => MOCK_MENU_SEEDS.findIndex((seed) => seed.key === menu.key);
    return [...list].sort((a, b) => a.sort_order - b.sort_order || index(a) - index(b));
  }

  function grantedScopes(role: Role, menuKey: string): Set<Scope> {
    return grants.get(role)?.get(menuKey) ?? new Set();
  }

  return {
    reset(): void {
      menus = seedMenus();
      grants = seedGrants();
      delegations = seedDelegations();
      delegationCount = delegations.length;
      history = [];
      historyCount = 0;
    },

    menu(key: string): MockMenu | null {
      const found = menus.find((menu) => menu.key === key);
      return found ? { ...found, actions: [...found.actions] } : null;
    },

    /** 상위 메뉴(정렬 순서, 영역 무관) */
    parents(): MockMenu[] {
      return sorted(menus.filter((menu) => menu.parent === null));
    },

    /** 상위 메뉴의 하위 메뉴(정렬 순서) */
    childrenOf(parentKey: string): MockMenu[] {
      return sorted(menus.filter((menu) => menu.parent === parentKey));
    },

    /** 메뉴 이름·순서·활성을 바꾼다(검사는 부르는 쪽이 한다). */
    updateMenu(key: string, changes: Partial<Pick<MockMenu, 'name' | 'sort_order' | 'is_active'>>): void {
      menus = menus.map((menu) => (menu.key === key ? { ...menu, ...changes } : menu));
    },

    /** 역할의 메뉴 접근권(고정 메뉴는 늘 있음) */
    hasAccess(role: Role, menuKey: string): boolean {
      const menu = menus.find((item) => item.key === menuKey);
      if (!menu) return false;
      return menu.is_fixed || grantedScopes(role, menuKey).has('access');
    },

    isGranted(role: Role, menuKey: string, scope: Scope): boolean {
      return grantedScopes(role, menuKey).has(scope);
    },

    setGranted(role: Role, menuKey: string, scope: Scope, granted: boolean): void {
      const byMenu = grants.get(role) ?? new Map<string, Set<Scope>>();
      const scopes = new Set(byMenu.get(menuKey) ?? []);
      if (granted) scopes.add(scope);
      else scopes.delete(scope);
      byMenu.set(menuKey, scopes);
      grants.set(role, byMenu);
    },

    /**
     * 내 메뉴(백엔드 `service.my_menus`): 영역이 같고 활성인 상위 메뉴, 그 아래 활성이고 고정이거나 접근권이 있는
     * 하위 메뉴(정렬 순서). 볼 하위가 없는 상위는 뺀다. 실행권은 메뉴의 사용 가능한 기능 중 부여된 것이다.
     */
    myMenus(role: Role): MenuNode[] {
      const area = areaOfRole(role);
      const nodes: MenuNode[] = [];
      for (const parent of sorted(menus.filter((menu) => menu.parent === null))) {
        if (parent.area !== area || !parent.is_active) continue;
        const children = sorted(menus.filter((menu) => menu.parent === parent.key))
          .filter((child) => child.is_active && (child.is_fixed || grantedScopes(role, child.key).has('access')))
          .map((child) => ({
            key: child.key,
            name: child.name,
            path: child.path,
            children: [],
            actions: child.actions.filter((action) => grantedScopes(role, child.key).has(action)),
          }));
        if (children.length > 0) {
          nodes.push({ key: parent.key, name: parent.name, path: null, children, actions: [] });
        }
      }
      return nodes;
    },

    /** 위임 전체(만든 순서, 복사본) */
    delegations(): MockDelegation[] {
      return delegations.map((delegation) => ({ ...delegation }));
    },

    delegation(id: string): MockDelegation | null {
      const found = delegations.find((delegation) => delegation.id === id);
      return found ? { ...found } : null;
    },

    findDelegation(grantee: Role, target: Role, menuKey: string, scope: Scope): MockDelegation | null {
      const found = delegations.find(
        (delegation) =>
          delegation.grantee === grantee &&
          delegation.target === target &&
          delegation.menu_key === menuKey &&
          delegation.scope === scope,
      );
      return found ? { ...found } : null;
    },

    /** 요청자 역할(grantee)이 target·메뉴·범위의 유효한 위임을 받았는지 */
    hasActiveDelegation(grantee: Role, target: Role, menuKey: string, scope: Scope): boolean {
      return delegations.some(
        (delegation) =>
          delegation.is_active &&
          delegation.grantee === grantee &&
          delegation.target === target &&
          delegation.menu_key === menuKey &&
          delegation.scope === scope,
      );
    },

    /** grantee 역할이 이 대상 역할로 받은 유효한 위임이 하나라도 있는지 */
    hasAnyActiveDelegation(grantee: Role, target: Role): boolean {
      return delegations.some(
        (delegation) => delegation.is_active && delegation.grantee === grantee && delegation.target === target,
      );
    },

    addDelegation(seed: MockDelegationSeed, actorId: string | null, changedAt: string): MockDelegation {
      delegationCount += 1;
      const delegation: MockDelegation = {
        id: mockUuid(1, delegationCount),
        seq: delegationCount,
        grantee: seed.grantee,
        target: seed.target,
        menu_key: seed.menu,
        scope: seed.scope,
        is_active: true,
        changed_by: actorId,
        changed_at: changedAt,
      };
      delegations = [...delegations, delegation];
      return { ...delegation };
    },

    setDelegationActive(id: string, isActive: boolean, actorId: string | null, changedAt: string): void {
      delegations = delegations.map((delegation) =>
        delegation.id === id ? { ...delegation, is_active: isActive, changed_by: actorId, changed_at: changedAt } : delegation,
      );
    },

    addHistory(entry: MockPermissionHistoryInput): MockPermissionHistory {
      historyCount += 1;
      const saved: MockPermissionHistory = { ...entry, id: mockUuid(2, historyCount), seq: historyCount };
      history = [...history, saved];
      return { ...saved };
    },

    /** 권한 이력(최신순: 시각 역순, 같으면 나중에 남긴 것 먼저) */
    history(): MockPermissionHistory[] {
      return [...history]
        .sort((a, b) => (a.changed_at === b.changed_at ? b.seq - a.seq : a.changed_at < b.changed_at ? 1 : -1))
        .map((entry) => ({ ...entry }));
    },
  };
}

export type MockPermissionStore = ReturnType<typeof createPermissionStore>;

export const mockPermissions: MockPermissionStore = createPermissionStore();
