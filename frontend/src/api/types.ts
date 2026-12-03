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

/** 사용자 로그인(`/auth/login`)과 관리자 로그인(`/admin/auth/login`)이 같은 본문을 쓴다. */
export interface LoginRequest {
  login_id: string;
  password: string;
}

export type AccountStatus = 'active' | 'inactive';
/** self: 직접 가입, admin: 관리자 등록 */
export type RegisteredVia = 'self' | 'admin';

/** POST /api/v1/auth/signup. 값은 화면에서 정규화한 뒤 보낸다. */
export interface SignupRequest {
  login_id: string;
  display_name: string;
  email: string;
  phone: string | null;
  password: string;
  password_confirm: string;
}

/** GET·PATCH /api/v1/me 응답 */
export interface MyProfile {
  login_id: string;
  display_name: string;
  email: string;
  phone: string | null;
  role: Role;
  status: AccountStatus;
  /** KST `YYYY-MM-DD HH:mm:ss` */
  created_at: string;
  registered_via: RegisteredVia;
}

/** PATCH /api/v1/me. 수정 가능한 항목만 보낸다. phone이 null이면 삭제한다. */
export interface UpdateMyProfileRequest {
  display_name: string;
  email: string;
  phone: string | null;
}

/** PUT /api/v1/me/password → 204 */
export interface ChangePasswordRequest {
  current_password: string;
  new_password: string;
  new_password_confirm: string;
}

/** PUT /api/v1/me/password/temporary → 204 (must_change_password 계정만) */
export interface ChangeTemporaryPasswordRequest {
  new_password: string;
  new_password_confirm: string;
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

/* ───────────── 대시보드(S3) ─────────────
 * 사용자 `/api/v1/dashboard/*`(담당 구역만)와 관리자 `/api/v1/admin/dashboard/*`(전체)가
 * 같은 요청·응답 형태를 쓴다. 기간은 시작 포함·종료 제외이고 period_end = period_start + 12시간이다.
 * 조회 조건은 URL 쿼리가 아니라 POST 본문으로 보낸다(F3).
 */

/** all: 관리자(전체 구역), assigned: 사용자(담당 구역만) */
export type DashboardScope = 'all' | 'assigned';

export interface DashboardZone {
  zone_id: string;
  zone_name: string;
}

/** 반영된 결과 묶음(최신 상태·시간대 집계 한 쌍)의 기간 */
export interface DashboardPeriod {
  /** KST `YYYY-MM-DD HH:mm:ss` */
  period_start: string;
  /** KST `YYYY-MM-DD HH:mm:ss` */
  period_end: string;
  /** KST `YYYY-MM-DD HH:mm:ss` */
  uploaded_at: string;
}

/** GET .../dashboard/filters */
export interface DashboardFilters {
  scope: DashboardScope;
  /** zone_id 순. 사용자는 담당 구역만 */
  zones: DashboardZone[];
  /** period_start 내림차순 */
  periods: DashboardPeriod[];
  /** 가장 최근에 반영한 묶음의 기간(R3). periods가 비면 null */
  default_period_start: string | null;
}

/** POST .../dashboard/summary 본문. zone_id가 null이면 조회 범위 전체다. */
export interface DashboardSummaryRequest {
  period_start: string;
  zone_id: string | null;
}

export type DashboardResultType = 'bin_latest' | 'bin_hourly';

export interface DashboardResultFile {
  result_type: DashboardResultType;
  file_name: string;
  /** KST `YYYY-MM-DD HH:mm:ss` */
  uploaded_at: string;
}

/** 구역별 집계. 개수(bin_count·over_bin_count·unknown_bin_count)는 최신 상태 행, 건수는 시간대 집계 행 기준 */
export interface DashboardZoneSummary {
  zone_id: string;
  zone_name: string;
  bin_count: number;
  over_bin_count: number;
  unknown_bin_count: number;
  measurement_count: number;
  over_count: number;
  /** over_count / measurement_count × 100(반올림 전). measurement_count가 0이면 null */
  over_rate_pct: number | null;
}

/** 차트 2 수거함 선택 목록 항목 */
export interface DashboardBin {
  bin_id: string;
  bin_name: string;
  zone_id: string;
  zone_name: string;
  threshold_pct: number;
}

export interface DashboardResult {
  files: DashboardResultFile[];
  /** 최신 상태 행 기준(개) */
  bin_count: number;
  /** 최신 상태에서 is_over_threshold = 1인 수거함 수(개) */
  over_bin_count: number;
  /** 최신 상태에서 is_over_threshold가 빈 값(미확인)인 수거함 수(개) */
  unknown_bin_count: number;
  /** 시간대 집계 합(건) */
  measurement_count: number;
  /** 시간대 집계 합(건) */
  over_count: number;
  /** over_count / measurement_count × 100(반올림 전). measurement_count가 0이면 null */
  over_rate_pct: number | null;
  /** zone_id 순 */
  zones: DashboardZoneSummary[];
  /** zone_id, bin_id 순 */
  bins: DashboardBin[];
}

/** POST .../dashboard/summary 응답. 조건에 맞는 결과 행이 없으면 result가 null이다. */
export interface DashboardSummary {
  period_start: string;
  period_end: string;
  result: DashboardResult | null;
}

/** POST .../dashboard/bin-hourly 본문 */
export interface DashboardBinHourlyRequest {
  period_start: string;
  bin_id: string;
}

export interface DashboardHourlyPoint {
  /** KST `YYYY-MM-DD HH:mm:ss` */
  hour_start: string;
  measurement_count: number;
  over_count: number;
  avg_fill_pct: number;
}

/** POST .../dashboard/bin-hourly 응답. points는 hour_start 순이며 관측이 없는 시간대는 행이 없다. */
export interface DashboardBinHourly {
  period_start: string;
  period_end: string;
  bin: DashboardBin;
  points: DashboardHourlyPoint[];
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
