import { isAdminRole, type MenuNode, type Role } from '../api/types';

export type Area = 'user' | 'admin';

export const USER_HOME_PATH = '/';
export const ADMIN_HOME_PATH = '/admin/dashboard';
export const USER_LOGIN_PATH = '/login';
export const ADMIN_LOGIN_PATH = '/admin/login';

/**
 * 앱이 아는 메뉴 화면 경로. 실제 화면은 S2 이후에 만들고 지금은 '준비 중' 화면을 보여 준다.
 * 여기에 있는 경로라도 권한 메뉴에 없으면 403, 여기에 없는 경로는 404다.
 */
export const USER_MENU_PATHS = ['/dashboard', '/bins', '/me', '/me/password'] as const;
export const ADMIN_MENU_PATHS = [
  '/admin/dashboard',
  '/admin/bins',
  '/admin/requests',
  '/admin/results',
  '/admin/raw-data',
  '/admin/members',
  '/admin/permissions',
] as const;

export function homePathFor(role: Role): string {
  return isAdminRole(role) ? ADMIN_HOME_PATH : USER_HOME_PATH;
}

export function loginPathFor(area: Area): string {
  return area === 'admin' ? ADMIN_LOGIN_PATH : USER_LOGIN_PATH;
}

/** 권한 메뉴(상위·하위)에서 경로가 같은 메뉴를 찾는다. */
export function findMenuByPath(menus: readonly MenuNode[], path: string): MenuNode | null {
  for (const menu of menus) {
    if (menu.path === path) return menu;
    const child = findMenuByPath(menu.children, path);
    if (child) return child;
  }
  return null;
}
