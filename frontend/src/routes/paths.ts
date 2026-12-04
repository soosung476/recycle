import { isAdminRole, type AuthUser, type MenuNode, type Role } from '../api/types';

export type Area = 'user' | 'admin';

export const USER_HOME_PATH = '/';
export const ADMIN_HOME_PATH = '/admin/dashboard';
export const USER_LOGIN_PATH = '/login';
export const ADMIN_LOGIN_PATH = '/admin/login';
/** 미인증 사용자 전용 회원 가입(메뉴 아님) */
export const SIGNUP_PATH = '/signup';
/** 임시 비밀번호 계정의 강제 변경 화면(메뉴 아님, A15) */
export const CHANGE_REQUIRED_PATH = '/password/change-required';

/** 대시보드(S3): 관리자 첫 화면과 같은 경로, 사용자는 메뉴로 연다(사용자 첫 화면은 빈 홈, U4). */
export const USER_DASHBOARD_PATH = '/dashboard';
export const ADMIN_DASHBOARD_PATH = ADMIN_HOME_PATH;

/** 수거함 목록(S4). 상세는 `<목록 경로>/:binId`이고 접근 판정은 목록 메뉴를 따른다. */
export const USER_BINS_PATH = '/bins';
export const ADMIN_BINS_PATH = '/admin/bins';
/**
 * 회원 관리(관리자, S5). 등록은 `/admin/members/new`, 상세는 `/admin/members/:memberId`이고
 * 접근 판정은 회원 관리 메뉴를 따른다(등록은 create 실행권도 본다).
 */
export const ADMIN_MEMBERS_PATH = '/admin/members';
export const ADMIN_MEMBER_NEW_PATH = '/admin/members/new';
/**
 * 권한·메뉴 관리(관리자, S6-2). 탭은 쿼리 `tab`(roles·delegations·history·menus)에 남긴다.
 * 최고관리자는 이 메뉴가 꺼져 있어도 `?tab=menus`(메뉴 설정)로 열 수 있다(잠김 방지).
 */
export const ADMIN_PERMISSIONS_PATH = '/admin/permissions';
export const PERMISSIONS_MENU_SETTINGS_URL = `${ADMIN_PERMISSIONS_PATH}?tab=menus`;
/** 전처리 결과 관리(관리자, S7). 접근 판정은 전처리 결과 관리 메뉴(admin_results)를 따른다. */
export const ADMIN_RESULTS_PATH = '/admin/results';
/**
 * 별도 데이터 관리(관리자, S8). 접근 판정은 별도 데이터 관리 메뉴(admin_raw_data read)를 따른다.
 * 파일 탭은 쿼리 `file`(master·measurements·collections)에 남긴다.
 */
export const ADMIN_RAW_DATA_PATH = '/admin/raw-data';
/**
 * 조치 요청 관리(관리자, S9). 상세는 `/admin/requests/:requestId`이고 접근 판정은 조치 요청 관리 메뉴
 * (admin_requests read)를 따른다. 상태 변경은 같은 메뉴의 status 실행권이 있을 때만 보인다.
 */
export const ADMIN_REQUESTS_PATH = '/admin/requests';

export const USER_PROFILE_PATH = '/me';
export const USER_PASSWORD_PATH = '/me/password';
export const ADMIN_PROFILE_PATH = '/admin/me';
export const ADMIN_PASSWORD_PATH = '/admin/me/password';

/**
 * 앱이 아는 메뉴 화면 경로. 실제 화면이 아직 없는 경로는 '준비 중' 화면을 보여 준다.
 * 여기에 있는 경로라도 권한 메뉴에 없으면 403, 여기에 없는 경로는 404다.
 */
export const USER_MENU_PATHS = [
  USER_DASHBOARD_PATH,
  USER_BINS_PATH,
  USER_PROFILE_PATH,
  USER_PASSWORD_PATH,
] as const;
export const ADMIN_MENU_PATHS = [
  ADMIN_DASHBOARD_PATH,
  ADMIN_BINS_PATH,
  ADMIN_REQUESTS_PATH,
  ADMIN_RESULTS_PATH,
  ADMIN_RAW_DATA_PATH,
  ADMIN_MEMBERS_PATH,
  ADMIN_PERMISSIONS_PATH,
  ADMIN_PROFILE_PATH,
  ADMIN_PASSWORD_PATH,
] as const;

export function areaForRole(role: Role): Area {
  return isAdminRole(role) ? 'admin' : 'user';
}

export function homePathFor(role: Role): string {
  return isAdminRole(role) ? ADMIN_HOME_PATH : USER_HOME_PATH;
}

/** 로그인 직후·로그인 상태로 공개 화면에 왔을 때 갈 곳: 임시 비밀번호 계정은 강제 변경 화면(R-4 ⑦) */
export function landingPathFor(user: Pick<AuthUser, 'role' | 'must_change_password'>): string {
  return user.must_change_password ? CHANGE_REQUIRED_PATH : homePathFor(user.role);
}

export function loginPathFor(area: Area): string {
  return area === 'admin' ? ADMIN_LOGIN_PATH : USER_LOGIN_PATH;
}

export function profilePathFor(area: Area): string {
  return area === 'admin' ? ADMIN_PROFILE_PATH : USER_PROFILE_PATH;
}

export function passwordPathFor(area: Area): string {
  return area === 'admin' ? ADMIN_PASSWORD_PATH : USER_PASSWORD_PATH;
}

export function binsPathFor(area: Area): string {
  return area === 'admin' ? ADMIN_BINS_PATH : USER_BINS_PATH;
}

/** 수거함 상세 경로. ID는 경로 조각으로 인코딩한다. */
export function binDetailPathFor(area: Area, binId: string): string {
  return `${binsPathFor(area)}/${encodeURIComponent(binId)}`;
}

/** 회원 상세 경로. ID는 경로 조각으로 인코딩한다. */
export function memberDetailPath(memberId: string): string {
  return `${ADMIN_MEMBERS_PATH}/${encodeURIComponent(memberId)}`;
}

/** 조치 요청 상세 경로. ID는 경로 조각으로 인코딩한다. */
export function requestDetailPath(requestId: string): string {
  return `${ADMIN_REQUESTS_PATH}/${encodeURIComponent(requestId)}`;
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
