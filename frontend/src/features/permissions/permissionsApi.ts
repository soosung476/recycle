import { api } from '../../api/api';
import { ADMIN_MENU_SETTINGS_PATHS, ADMIN_PERMISSION_PATHS } from '../../api/config';
import type {
  AdminMenuNode,
  AdminMenuTree,
  CreateDelegationRequest,
  DelegationItem,
  DelegationSearchRequest,
  GrantRequest,
  HistorySearchRequest,
  PageResponse,
  PermissionChangeResponse,
  PermissionHistoryItem,
  Role,
  RoleListResponse,
  RoleMenuPermission,
  RolePermissionsResponse,
  Scope,
  UpdateMenuRequest,
} from '../../api/types';

export const ROLE_LIST_TAG = 'PermissionRoles';
export const ROLE_PERMISSIONS_TAG = 'RolePermissions';
export const DELEGATIONS_TAG = 'Delegations';
export const PERMISSION_HISTORY_TAG = 'PermissionHistory';
export const ADMIN_MENUS_TAG = 'AdminMenus';

/**
 * 권한·메뉴 관리 조회 API(S6-2). 역할 목록·역할별 권한·위임·권한 이력·메뉴 트리를 태그로 나눈다.
 * 조회 조건은 POST 본문으로 보낸다(F3).
 */
const permissionsQueryApi = api
  .enhanceEndpoints({
    addTagTypes: [ROLE_LIST_TAG, ROLE_PERMISSIONS_TAG, DELEGATIONS_TAG, PERMISSION_HISTORY_TAG, ADMIN_MENUS_TAG],
  })
  .injectEndpoints({
    endpoints: (build) => ({
      permissionRoles: build.query<RoleListResponse, void>({
        query: () => ADMIN_PERMISSION_PATHS.roles,
        providesTags: [ROLE_LIST_TAG],
      }),
      rolePermissions: build.query<RolePermissionsResponse, Role>({
        query: (role) => ADMIN_PERMISSION_PATHS.role(role),
        providesTags: (_result, _error, role) => [ROLE_PERMISSIONS_TAG, { type: ROLE_PERMISSIONS_TAG, id: role }],
      }),
      searchDelegations: build.query<PageResponse<DelegationItem>, DelegationSearchRequest>({
        query: (body) => ({ url: ADMIN_PERMISSION_PATHS.delegationsSearch, method: 'POST', body }),
        providesTags: [DELEGATIONS_TAG],
      }),
      searchPermissionHistory: build.query<PageResponse<PermissionHistoryItem>, HistorySearchRequest>({
        query: (body) => ({ url: ADMIN_PERMISSION_PATHS.historySearch, method: 'POST', body }),
        providesTags: [PERMISSION_HISTORY_TAG],
      }),
      adminMenus: build.query<AdminMenuTree, void>({
        query: () => ADMIN_MENU_SETTINGS_PATHS.tree,
        providesTags: [ADMIN_MENUS_TAG],
      }),
    }),
  });

export interface PermissionChangeArgs {
  role: Role;
  menuKey: string;
  scope: Scope;
  granted: boolean;
}

/** 역할 권한 응답에서 한 칸의 부여 값을 바꾼다(성공 응답 반영). */
function applyGranted(menus: RoleMenuPermission[], menuKey: string, scope: Scope, granted: boolean): void {
  for (const menu of menus) {
    if (menu.key === menuKey) {
      if (scope === 'access') {
        if (menu.access) menu.access.granted = granted;
      } else {
        const cell = menu.actions.find((item) => item.action === scope);
        if (cell) cell.granted = granted;
      }
      return;
    }
    applyGranted(menu.children, menuKey, scope, granted);
  }
}

/**
 * 권한·메뉴 관리 변경 API(S6-2).
 * - 권한 부여·회수: 성공하면 응답 값으로 그 칸을 바로 바꾸고 역할 권한·권한 이력을 다시 받는다.
 * - 위임 생성: 목록·이력·역할(관리 가능 여부)·역할 권한을 다시 받는다.
 * - 위임 유효 변경: 응답으로 목록의 그 행을 바꾸고(조건에서 빠져도 바뀐 행을 보인다) 이력·역할·역할 권한을 다시 받는다.
 * - 메뉴 설정: 메뉴 트리·역할 권한·이력·위임(메뉴 이름)을 다시 받는다. 내 메뉴는 화면이 다시 받는다.
 */
export const permissionsApi = permissionsQueryApi.injectEndpoints({
  endpoints: (build) => ({
    changePermission: build.mutation<PermissionChangeResponse, PermissionChangeArgs>({
      query: ({ role, menuKey, scope, granted }) => ({
        url:
          scope === 'access'
            ? ADMIN_PERMISSION_PATHS.access(role, menuKey)
            : ADMIN_PERMISSION_PATHS.action(role, menuKey, scope),
        method: 'PUT',
        body: { granted } satisfies GrantRequest,
      }),
      invalidatesTags: (result, _error, { role }) =>
        result ? [{ type: ROLE_PERMISSIONS_TAG, id: role }, PERMISSION_HISTORY_TAG] : [],
      onQueryStarted: async ({ role, menuKey, scope }, { dispatch, queryFulfilled }) => {
        const result = await queryFulfilled.catch(() => null);
        if (!result) return;
        dispatch(
          permissionsQueryApi.util.updateQueryData('rolePermissions', role, (draft) => {
            applyGranted(draft.menus, menuKey, scope, result.data.granted);
          }),
        );
      },
    }),
    createDelegation: build.mutation<DelegationItem, CreateDelegationRequest>({
      query: (body) => ({ url: ADMIN_PERMISSION_PATHS.delegations, method: 'POST', body }),
      invalidatesTags: (result) =>
        result ? [DELEGATIONS_TAG, PERMISSION_HISTORY_TAG, ROLE_LIST_TAG, ROLE_PERMISSIONS_TAG] : [],
    }),
    updateDelegation: build.mutation<DelegationItem, { id: string; isActive: boolean; listArgs: DelegationSearchRequest }>({
      query: ({ id, isActive }) => ({
        url: ADMIN_PERMISSION_PATHS.delegation(id),
        method: 'PATCH',
        body: { is_active: isActive },
      }),
      invalidatesTags: (result) => (result ? [PERMISSION_HISTORY_TAG, ROLE_LIST_TAG, ROLE_PERMISSIONS_TAG] : []),
      onQueryStarted: async ({ listArgs }, { dispatch, queryFulfilled }) => {
        const result = await queryFulfilled.catch(() => null);
        if (!result) return;
        dispatch(
          permissionsQueryApi.util.updateQueryData('searchDelegations', listArgs, (draft) => {
            const index = draft.items.findIndex((item) => item.id === result.data.id);
            if (index >= 0) draft.items[index] = result.data;
          }),
        );
      },
    }),
    updateMenu: build.mutation<AdminMenuNode, { menuKey: string; body: UpdateMenuRequest }>({
      query: ({ menuKey, body }) => ({ url: ADMIN_MENU_SETTINGS_PATHS.menu(menuKey), method: 'PATCH', body }),
      invalidatesTags: (result) =>
        result ? [ADMIN_MENUS_TAG, ROLE_PERMISSIONS_TAG, PERMISSION_HISTORY_TAG, DELEGATIONS_TAG] : [],
      // 트리를 다시 받기 전에도 그 행의 기준값이 저장한 값이 되도록 응답으로 캐시를 바로 바꾼다
      // (다시 받는 동안 저장 버튼이 다시 켜지거나 행 이름이 옛 값으로 남지 않게).
      onQueryStarted: async ({ menuKey }, { dispatch, queryFulfilled }) => {
        const result = await queryFulfilled.catch(() => null);
        if (!result) return;
        dispatch(
          permissionsQueryApi.util.updateQueryData('adminMenus', undefined, (draft) => {
            applyMenuUpdate(draft.menus, menuKey, result.data);
          }),
        );
      },
    }),
  }),
});

/**
 * 메뉴 트리에서 한 메뉴의 이름·순서·활성을 저장 응답 값으로 바꾼다(하위 목록은 그대로).
 * 순서가 바뀌면 같은 부모의 형제를 다시 정렬해, 트리를 다시 받기 전에도 행이 새 자리에 보이게 한다.
 */
function applyMenuUpdate(menus: AdminMenuNode[], menuKey: string, saved: AdminMenuNode): boolean {
  const menu = menus.find((item) => item.key === menuKey);
  if (menu) {
    const orderChanged = menu.sort_order !== saved.sort_order;
    menu.name = saved.name;
    menu.sort_order = saved.sort_order;
    menu.is_active = saved.is_active;
    if (orderChanged) sortSiblings(menus, menu.area);
    return true;
  }
  return menus.some((item) => applyMenuUpdate(item.children, menuKey, saved));
}

/**
 * 메뉴를 만든 순서(백엔드 `app/permissions/catalog.py`의 MENU_SPECS 순서). 백엔드는 같은 sort_order를 메뉴 id
 * (만들 때 발급하는 시간순 UUIDv7)로 정렬하는데(`repository.list_menus`), 메뉴 트리 응답(AdminMenuNode)에는 id가 없다.
 * 메뉴는 시드(seed_menus)가 이 순서로만 만들고 화면에서 새 메뉴를 추가하지 않으므로(K9) id 순서 = 이 순서다.
 */
export const MENU_CREATION_ORDER: readonly string[] = [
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

/** 만든 순서의 자리. 목록에 없는 메뉴(카탈로그에 새로 생긴 메뉴)는 뒤로 보내고, 그끼리는 안정 정렬로 지금 순서를 지킨다. */
function creationRank(key: string): number {
  const index = MENU_CREATION_ORDER.indexOf(key);
  return index === -1 ? MENU_CREATION_ORDER.length : index;
}

/**
 * 형제 메뉴를 백엔드 메뉴 트리와 같은 기준으로 다시 놓는다: sort_order 오름차순, 같으면 메뉴 id(만든 순서) 오름차순.
 * 최상위 목록은 사용자 영역 다음 관리자 영역이므로 같은 영역의 자리 안에서만 바꾼다(하위 목록은 모두 같은 영역).
 */
function sortSiblings(siblings: AdminMenuNode[], area: AdminMenuNode['area']): void {
  const slots = siblings.flatMap((item, index) => (item.area === area ? [index] : []));
  const sorted = slots
    .map((slot) => siblings[slot])
    .sort((a, b) => a.sort_order - b.sort_order || creationRank(a.key) - creationRank(b.key));
  slots.forEach((slot, index) => {
    siblings[slot] = sorted[index];
  });
}

export const {
  usePermissionRolesQuery,
  useRolePermissionsQuery,
  useSearchDelegationsQuery,
  useSearchPermissionHistoryQuery,
  useAdminMenusQuery,
  useChangePermissionMutation,
  useCreateDelegationMutation,
  useUpdateDelegationMutation,
  useUpdateMenuMutation,
} = permissionsApi;
