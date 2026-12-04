import type { MenuArea, RoleMenuPermission } from '../../api/types';
import { useRolePermissionsQuery } from './permissionsApi';

export interface MenuOption {
  key: string;
  name: string;
}

export interface MenuOptionGroup {
  area: MenuArea;
  label: string;
  options: MenuOption[];
}

export const AREA_LABELS: Record<MenuArea, string> = { user: '사용자 영역', admin: '관리자 영역' };

/** 권한을 주고받는 메뉴: 고정이 아닌 하위 메뉴(트리 순서) */
export function assignableMenus(menus: readonly RoleMenuPermission[]): RoleMenuPermission[] {
  return menus.flatMap((parent) => parent.children.filter((child) => !child.is_fixed));
}

/** 모든 메뉴(상위 다음 그 하위, 트리 순서) */
function allMenus(menus: readonly RoleMenuPermission[]): RoleMenuPermission[] {
  return menus.flatMap((parent) => [parent, ...parent.children]);
}

/**
 * 조회 조건의 메뉴 선택지. `GET roles/{role}`의 메뉴 트리에서 얻는다(중간관리자·일반 관리자는 `GET /admin/menus`가 403).
 * 사용자 영역은 user, 관리자 영역은 admin 역할의 트리를 쓴다.
 * - assignable: 고정이 아닌 하위 메뉴만(위임 조건)
 * - all: 상위·고정 메뉴까지 모두(권한 이력 조건, 메뉴 설정 이력도 거른다)
 */
export function useMenuOptions(kind: 'assignable' | 'all'): { groups: MenuOptionGroup[]; failed: boolean } {
  const userTree = useRolePermissionsQuery('user');
  const adminTree = useRolePermissionsQuery('admin');
  const pick = kind === 'assignable' ? assignableMenus : allMenus;
  const groups: MenuOptionGroup[] = [];
  for (const [area, query] of [
    ['user', userTree],
    ['admin', adminTree],
  ] as const) {
    if (query.data) {
      groups.push({
        area,
        label: AREA_LABELS[area],
        options: pick(query.data.menus).map((menu) => ({ key: menu.key, name: menu.name })),
      });
    }
  }
  return { groups, failed: userTree.isError || adminTree.isError };
}
