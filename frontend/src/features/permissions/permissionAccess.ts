import type { Role } from '../../api/types';
import { useAppSelector } from '../../app/hooks';
import { ADMIN_PERMISSIONS_PATH, findMenuByPath } from '../../routes/paths';
import { selectCurrentUser, selectMenus } from '../auth/authSlice';
import { ROLE_ORDER } from '../members/memberRules';
import type { PermissionTab } from './permissionLabels';

export interface PermissionAccess {
  role: Role | null;
  /** 내 메뉴에 권한·메뉴 관리 메뉴가 있는지(꺼졌거나 상위 '시스템'이 꺼지면 없다) */
  hasMenu: boolean;
  read: boolean;
  /** admin_permissions update: 권한 부여·회수, 위임 추가·변경 */
  update: boolean;
  /** 최고관리자: 메뉴 설정 탭 */
  superAdmin: boolean;
  /** 위임 추가·유효 변경 컨트롤을 보일지(최고관리자·중간관리자이고 update가 있음) */
  canDelegate: boolean;
}

/** 요청자의 권한·메뉴 관리 권한(내 메뉴의 admin_permissions actions와 역할). G7: 403이면 baseQuery가 메뉴를 다시 받는다. */
export function usePermissionAccess(): PermissionAccess {
  const menus = useAppSelector(selectMenus);
  const user = useAppSelector(selectCurrentUser);
  const menu = findMenuByPath(menus, ADMIN_PERMISSIONS_PATH);
  const role = user?.role ?? null;
  const update = menu?.actions.includes('update') ?? false;
  return {
    role,
    hasMenu: menu !== null,
    read: menu?.actions.includes('read') ?? false,
    update,
    superAdmin: role === 'super_admin',
    canDelegate: update && (role === 'super_admin' || role === 'mid_admin'),
  };
}

/**
 * 이 위임의 유효 여부를 바꿀 수 있어 보이는지: 최고관리자는 모두, 그 밖에는 위임받는 역할이 요청자보다 낮을 때만
 * (서버 `_check_grantee_lower`가 동급·상위를 403으로 막는다. 위임 범위 판정은 서버가 한다).
 */
export function canChangeDelegation(requester: Role | null, grantee: Role): boolean {
  if (requester === null) return false;
  if (requester === 'super_admin') return true;
  return ROLE_ORDER.indexOf(grantee) > ROLE_ORDER.indexOf(requester);
}

/** 이 요청자가 볼 수 있는 탭(순서대로). 메뉴가 없으면 최고관리자만 메뉴 설정 탭을 본다(R-3 잠김 방지). */
export function availableTabs(access: Pick<PermissionAccess, 'hasMenu' | 'superAdmin'>): PermissionTab[] {
  const tabs: PermissionTab[] = access.hasMenu ? ['roles', 'delegations', 'history'] : [];
  if (access.superAdmin) tabs.push('menus');
  return tabs;
}

const TAB_VALUES: readonly PermissionTab[] = ['roles', 'delegations', 'history', 'menus'];

export function isPermissionTab(value: string | null): value is PermissionTab {
  return value !== null && (TAB_VALUES as readonly string[]).includes(value);
}

/** URL의 tab 값 → 보일 탭. 없거나 모르는 값·볼 수 없는 탭이면 첫 탭(보통 역할별 권한) */
export function resolveTab(value: string | null, tabs: readonly PermissionTab[]): PermissionTab | null {
  if (isPermissionTab(value) && tabs.includes(value)) return value;
  return tabs[0] ?? null;
}
