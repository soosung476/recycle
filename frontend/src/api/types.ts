/**
 * API 타입 (임시 수기 정의).
 *
 * 백엔드가 아직 없어 MSW 목과 같은 임시 계약을 손으로 적었다.
 * 백엔드가 생기면 openapi.json에서 생성한 타입(F4)으로 이 파일을 교체한다.
 * 날짜·시간은 모두 KST `YYYY-MM-DD HH:mm:ss` 문자열이다.
 */

export const ADMIN_ROLES = ['super_admin', 'mid_admin', 'admin'] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];
export type Role = AdminRole | 'user';

export interface AuthUser {
  id: string;
  login_id: string;
  display_name: string;
  role: Role;
  must_change_password: boolean;
}

export interface AuthSession {
  user: AuthUser;
  /** KST `YYYY-MM-DD HH:mm:ss` */
  access_expires_at: string;
}

export interface LoginRequest {
  login_id: string;
  password: string;
}

export interface RefreshResponse {
  /** KST `YYYY-MM-DD HH:mm:ss` */
  access_expires_at: string;
}

export type MenuAction =
  | 'read'
  | 'create'
  | 'update'
  | 'delete'
  | 'download'
  | 'apply'
  | 'status';

export interface MenuNode {
  key: string;
  name: string;
  /** 상위 메뉴는 null일 수 있다. */
  path: string | null;
  children: MenuNode[];
  actions: MenuAction[];
}

export interface PermissionsResponse {
  menus: MenuNode[];
}

/** 서버 오류 본문 */
export interface ApiErrorBody {
  code: string;
  message: string;
  field?: string;
  row?: number;
  trace_id?: string;
}

/**
 * 화면이 다루는 정규화된 오류.
 * `status`는 HTTP 상태 코드이며, 응답을 받지 못한 네트워크 실패는 0이다.
 */
export interface ApiError extends ApiErrorBody {
  status: number;
}

export function isAdminRole(role: Role): role is AdminRole {
  return (ADMIN_ROLES as readonly string[]).includes(role);
}
