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

/* ───────────── 수거함 목록·상세·점검 요청(S4) ─────────────
 * 사용자 `/api/v1/bins/*`(담당 구역만, 수거함 메뉴 read)와 관리자 `/api/v1/admin/bins/*`(전체, admin_bins read)가
 * 같은 요청·응답 형태를 쓴다. 점검 요청 등록은 사용자 영역에만 있다(bins create).
 * 조회 조건은 URL 쿼리가 아니라 POST 본문으로 보낸다(F3). 기간은 시작 포함·종료 제외, 12시간이다.
 */

/** GET .../bins/filters. 의미는 대시보드 filters와 같고 수거함 유형 목록이 더 있다. */
export interface BinFilters extends DashboardFilters {
  /** 조회 범위 master의 수거함 유형(가나다순) */
  bin_types: string[];
}

/**
 * - recommended: 수거 권장(is_over_threshold = 1). 초과 폭 내림차순 → 적재율 내림차순 → bin_id 오름차순 고정(R1)
 * - all: 확인된 수거함(is_over_threshold 0·1). status로 거른다.
 * - unknown: 미확인(is_over_threshold null, R8)
 */
export type BinListTab = 'recommended' | 'all' | 'unknown';

/** all 탭의 상태 필터. 다른 탭에서는 null을 보낸다(서버는 무시). */
export type BinStatusFilter = 'over' | 'normal';

/** zone은 구역 이름 → 구역 ID 순 */
export type BinSortKey =
  | 'bin_id'
  | 'bin_name'
  | 'zone'
  | 'fill_pct'
  | 'excess_pct'
  | 'measured_at'
  | 'last_collected_at';

export type SortDirection = 'asc' | 'desc';

export interface BinSort {
  key: BinSortKey;
  direction: SortDirection;
}

/** 목록 화면의 한 페이지 행 수(U7). 수거함·회원 목록이 같은 값을 쓴다. */
export type PageSize = 10 | 20 | 50;

/** 한 페이지 행 수(U7) */
export type BinPageSize = PageSize;

/** POST .../bins/list 본문 */
export interface BinListRequest {
  period_start: string;
  /** null이면 조회 범위 전체 구역 */
  zone_id: string | null;
  /** null이면 전체 유형 */
  bin_type: string | null;
  tab: BinListTab;
  /** all 탭에서만 쓰고 그 밖의 탭은 null */
  status: BinStatusFilter | null;
  /** 앞뒤 공백을 뺀 값(50자 이하). ""이면 조건 없음. bin_id·bin_name 부분 일치, 대소문자 무시 */
  keyword: string;
  /** recommended 탭은 무시(null을 보낸다). all·unknown이 null이면 bin_id 오름차순 */
  sort: BinSort | null;
  /** 1부터 */
  page: number;
  size: BinPageSize;
}

/** 목록 행: 기간 종료 시점의 최신 상태(bin_latest) */
export interface BinRow {
  bin_id: string;
  bin_name: string;
  zone_id: string;
  zone_name: string;
  bin_type: string;
  /** 미확인이면 null. 0으로 바꾸지 않는다. */
  fill_pct: number | null;
  threshold_pct: number;
  /** fill_pct − threshold_pct. 미확인이면 null */
  excess_pct: number | null;
  /** 1 초과, 0 정상, null 미확인 */
  is_over_threshold: 0 | 1 | null;
  /** KST `YYYY-MM-DD HH:mm:ss` */
  measured_at: string | null;
  /** KST `YYYY-MM-DD HH:mm:ss` */
  last_collected_at: string | null;
  /** 이 수거함에 처리 중(received·reviewing) 점검 요청이 있는지 */
  has_open_request: boolean;
}

/** 탭별 건수: 탭·상태 필터·정렬·페이지를 뺀 조건(기간·구역·유형·검색어) 기준 */
export interface BinListCounts {
  recommended: number;
  all: number;
  unknown: number;
}

export interface BinListResult {
  files: DashboardResultFile[];
  counts: BinListCounts;
  /** 현재 탭·상태 필터 조건의 전체 행 수 */
  total: number;
  /** 서버가 보정한 쪽(마지막 쪽을 넘으면 마지막 쪽, total 0이면 1) */
  page: number;
  size: BinPageSize;
  items: BinRow[];
}

/** POST .../bins/list 응답. 기간·구역·유형 조건에 맞는 최신 상태 행이 없으면 result가 null이다. */
export interface BinListResponse {
  period_start: string;
  period_end: string;
  result: BinListResult | null;
}

/** POST .../bins/detail 본문 */
export interface BinDetailRequest {
  period_start: string;
  bin_id: string;
}

export type InspectionRequestStatus = 'received' | 'reviewing' | 'done' | 'on_hold';
export type InspectionResult = 'collection_needed' | 'site_check_needed' | 'on_hold';

/** 점검 요청. 처리 중은 received·reviewing이다. */
export interface InspectionRequest {
  request_id: string;
  bin_id: string;
  reason: string;
  status: InspectionRequestStatus;
  result: InspectionResult | null;
  result_reason: string | null;
  /** KST `YYYY-MM-DD HH:mm:ss` */
  created_at: string;
  /** KST `YYYY-MM-DD HH:mm:ss` */
  processed_at: string | null;
}

export interface BinDetailBin {
  bin_id: string;
  bin_name: string;
  zone_id: string;
  zone_name: string;
  bin_type: string;
  threshold_pct: number;
}

/** 센서 최신 상태(bin_latest 한 행) */
export interface BinDetailLatest {
  fill_pct: number | null;
  excess_pct: number | null;
  is_over_threshold: 0 | 1 | null;
  measured_at: string | null;
  last_collected_at: string | null;
}

export interface BinDetailInspection {
  has_open_request: boolean;
  /** 사용자 본인 요청(최신순). 관리자 응답은 항상 [] */
  my_requests: InspectionRequest[];
}

/**
 * POST .../bins/detail 응답. 없거나 담당 밖이면 404 BIN_NOT_FOUND.
 * 기간에 이 수거함의 최신 상태 행이 없으면 latest가 null이다.
 */
export interface BinDetail {
  period_start: string;
  period_end: string;
  bin: BinDetailBin;
  latest: BinDetailLatest | null;
  files: DashboardResultFile[];
  /** S3 bin-hourly와 같다(hour_start 순, 관측 없는 시간대는 행이 없다). */
  points: DashboardHourlyPoint[];
  inspection: BinDetailInspection;
}

/** POST /api/v1/bins/inspection-requests 본문(사용자만) → 201 InspectionRequest */
export interface CreateInspectionRequest {
  bin_id: string;
  /** 앞뒤 공백을 뺀 값(1~500자, 코드 포인트) */
  reason: string;
}

/* ───────────── 관리자 회원 관리(S5) ─────────────
 * `/api/v1/admin/members/*`(회원 관리 메뉴 admin_members)와 `/api/v1/admin/zones`. 관리자 3역할만 쓰고 user는 403이다.
 * 조회 조건은 POST 본문으로 보낸다(F3). 목록 항목의 이메일·휴대전화는 가린 값, 상세는 전체 값이다(O2).
 */

/** 목록 응답의 공통 형태 `{items, total, page, size}` */
export interface PageResponse<T> {
  items: T[];
  /** 조건에 맞는 전체 행 수 */
  total: number;
  /** 요청한 쪽(서버는 보정하지 않는다. 넘으면 items가 빈 배열) */
  page: number;
  size: number;
}

/** POST /api/v1/admin/members/search 본문. 조건은 함께(AND) 적용한다. */
export interface AdminMemberSearchRequest {
  /** 앞뒤 공백을 뺀 값(100자 이하). null이면 조건 없음. 아이디·표시 이름 부분 일치, 대소문자 무시 */
  keyword: string | null;
  role: Role | null;
  status: AccountStatus | null;
  /** 1부터 */
  page: number;
  size: number;
}

/** 회원 목록 항목. 이메일·휴대전화는 서버가 가린 값이다. */
export interface AdminMemberItem {
  id: string;
  login_id: string;
  display_name: string;
  /** 가린 이메일(예: al***@example.com) */
  email: string;
  /** 가린 휴대전화(예: 010****5678). 없으면 null */
  phone: string | null;
  role: Role;
  status: AccountStatus;
  registered_via: RegisteredVia;
  /** 가입일. KST `YYYY-MM-DD HH:mm:ss` */
  created_at: string;
  /** 요청자가 이 회원을 바꿀 수 있는지(회원 역할이 요청자 역할보다 낮음) */
  manageable: boolean;
}

/** 회원 상세(이메일·휴대전화 전체 값). 등록·수정·상태·역할 변경 응답도 이 형태다. */
export interface AdminMemberDetail {
  id: string;
  login_id: string;
  display_name: string;
  email: string;
  /** 숫자만. 없으면 null */
  phone: string | null;
  role: Role;
  status: AccountStatus;
  registered_via: RegisteredVia;
  /** 가입일. KST `YYYY-MM-DD HH:mm:ss` */
  created_at: string;
  /** 마지막 변경 시각. KST `YYYY-MM-DD HH:mm:ss` */
  updated_at: string;
  must_change_password: boolean;
  /** 지금 로그인 잠금(연속 실패) 상태인지 */
  locked: boolean;
  manageable: boolean;
}

/** POST /api/v1/admin/members(신규 등록) 본문. 가입과 같은 항목·정규화다. */
export type AdminCreateMemberRequest = SignupRequest;

/** PATCH /api/v1/admin/members/{id}. 보낸 항목만 바꾼다. phone이 null이면 삭제한다. */
export interface AdminUpdateMemberRequest {
  display_name?: string;
  email?: string;
  phone?: string | null;
}

/** PUT /api/v1/admin/members/{id}/status */
export interface AdminMemberStatusRequest {
  status: AccountStatus;
}

/** PUT /api/v1/admin/members/{id}/role. super_admin은 줄 수 없다(400 ROLE_NOT_ASSIGNABLE). */
export interface AdminMemberRoleRequest {
  role: Role;
}

/** POST /api/v1/admin/members/{id}/temporary-password 응답. 한 번만 보여 준다(A15). */
export interface TemporaryPasswordResponse {
  temporary_password: string;
}

export type MemberHistoryAction =
  | 'signup'
  | 'create_super_admin'
  | 'update_profile'
  | 'change_password'
  | 'change_temporary_password'
  | 'admin_create'
  | 'admin_update_profile'
  | 'activate'
  | 'deactivate'
  | 'change_role'
  | 'delete'
  | 'issue_temporary_password'
  | 'assign_zones';

/** 바뀐 항목 이름(값은 없다) */
export type MemberChangedField =
  | 'display_name'
  | 'email'
  | 'phone'
  | 'status'
  | 'role'
  | 'password'
  | 'zones';

/** POST /api/v1/admin/members/{id}/history 본문 */
export interface MemberHistoryRequest {
  page: number;
  size: number;
}

/** 회원 이력 한 건(최신순). 이메일·휴대전화·비밀번호 값은 없다. */
export interface MemberHistoryItem {
  id: string;
  action: MemberHistoryAction;
  changed_fields: string[];
  /** 역할 변경의 이전 역할(그 밖에는 null) */
  previous_role: Role | null;
  /** 역할 변경의 새 역할(그 밖에는 null) */
  new_role: Role | null;
  /** 담당 구역 배정에서 추가한 zone_id(그 밖에는 빈 배열) */
  added_zone_ids: string[];
  /** 담당 구역 배정에서 해제한 zone_id(그 밖에는 빈 배열) */
  removed_zone_ids: string[];
  /** 작업자 아이디(콘솔 시드는 null) */
  changed_by_login_id: string | null;
  changed_by_display_name: string | null;
  /** KST `YYYY-MM-DD HH:mm:ss` */
  changed_at: string;
}

/** GET /api/v1/admin/zones 항목 */
export interface ZoneItem {
  zone_id: string;
  zone_name: string;
  /** 그 구역의 수거함 수 */
  bin_count: number;
}

/** GET /api/v1/admin/zones(관리자 3역할, zone_id 순) */
export interface ZoneListResponse {
  zones: ZoneItem[];
}

/** GET·PUT /api/v1/admin/members/{id}/zones 응답(zone_id 순) */
export interface MemberZonesResponse {
  zones: DashboardZone[];
}

/** PUT /api/v1/admin/members/{id}/zones 본문(전체 교체, 빈 배열이면 모두 해제) */
export interface AssignZonesRequest {
  zone_ids: string[];
}

/* ───────────── 권한·메뉴 관리(S6-2) ─────────────
 * `/api/v1/admin/permissions/*`(권한·메뉴 관리 메뉴 admin_permissions의 read·update)와
 * `/api/v1/admin/menus*`(최고관리자만, 메뉴 권한과 무관). 이름·모양은 백엔드 `app/permissions/schemas.py`와 같다.
 */

/** 위임·이력의 범위: 메뉴 접근(`access`) 또는 기능 하나 */
export type Scope = 'access' | MenuAction;

/** 메뉴 영역. 관리자 영역은 관리자 3역할, 사용자 영역은 user만 쓴다. */
export type MenuArea = 'user' | 'admin';

export interface RoleSummary {
  role: Role;
  name: string;
  /** 요청자가 이 역할의 권한을 바꿀 수 있는지(낮은 역할이고, 최고관리자이거나 이 역할 대상의 유효한 위임이 있음) */
  manageable: boolean;
}

/** GET /api/v1/admin/permissions/roles: 역할 4개(상위 역할부터) */
export interface RoleListResponse {
  roles: RoleSummary[];
}

export interface PermissionCell {
  granted: boolean;
  /** 요청자가 이 칸을 바꿀 수 있는지. 요청자의 admin_permissions update 실행권은 보지 않는다. */
  editable: boolean;
}

export interface ActionCell extends PermissionCell {
  action: MenuAction;
}

/** 대상 역할의 메뉴 한 칸. 상위 메뉴는 access null·actions 빈 배열이다. 고정 메뉴는 늘 접근(바꿀 수 없음). */
export interface RoleMenuPermission {
  key: string;
  name: string;
  path: string | null;
  is_active: boolean;
  is_fixed: boolean;
  access: PermissionCell | null;
  /** 메뉴의 사용 가능한 기능마다 한 칸 */
  actions: ActionCell[];
  children: RoleMenuPermission[];
}

/** GET /api/v1/admin/permissions/roles/{role} */
export interface RolePermissionsResponse {
  role: Role;
  name: string;
  /** 이 역할이 쓰는 메뉴 영역(이 영역의 메뉴만 온다) */
  area: MenuArea;
  manageable: boolean;
  menus: RoleMenuPermission[];
}

/** PUT .../roles/{role}/menus/{menu_key}/access, .../actions/{action} 본문 */
export interface GrantRequest {
  /** true 부여, false 회수 */
  granted: boolean;
}

export interface PermissionChangeResponse {
  role: Role;
  menu_key: string;
  scope: Scope;
  /** 바뀐 뒤(또는 그대로인) 값 */
  granted: boolean;
  /** 실제로 바뀌었는지(같은 값이면 false, 이력 없음) */
  changed: boolean;
}

export interface AdminMenuNode {
  key: string;
  name: string;
  path: string | null;
  area: MenuArea;
  sort_order: number;
  is_active: boolean;
  is_fixed: boolean;
  available_actions: MenuAction[];
  children: AdminMenuNode[];
}

/** GET /api/v1/admin/menus: 사용자 영역 다음 관리자 영역, 각각 정렬 순서 */
export interface AdminMenuTree {
  menus: AdminMenuNode[];
}

/** PATCH /api/v1/admin/menus/{menu_key}. 보낸 항목만 바꾼다(null은 400). */
export interface UpdateMenuRequest {
  /** 앞뒤 공백 제거 후 1~50자 */
  name?: string;
  /** 0 이상 */
  sort_order?: number;
  /** 고정 메뉴는 false 불가(MENU_FIXED) */
  is_active?: boolean;
}

export interface DelegationItem {
  id: string;
  /** 위임받는 역할 */
  grantee_role: Role;
  /** 관리 대상 하위 역할 */
  target_role: Role;
  menu_key: string;
  menu_name: string;
  scope: Scope;
  is_active: boolean;
  /** 마지막 변경자 아이디(시드는 null) */
  changed_by_login_id: string | null;
  changed_by_display_name: string | null;
  /** KST `YYYY-MM-DD HH:mm:ss` */
  changed_at: string;
}

/** POST /api/v1/admin/permissions/delegations/search 본문. null이면 조건 없음 */
export interface DelegationSearchRequest {
  grantee_role: Role | null;
  target_role: Role | null;
  menu_key: string | null;
  is_active: boolean | null;
  page: number;
  size: number;
}

/** POST /api/v1/admin/permissions/delegations → 201 DelegationItem */
export interface CreateDelegationRequest {
  /** 요청자보다 낮고 user가 아님 */
  grantee_role: Role;
  /** 위임받는 역할보다 낮음 */
  target_role: Role;
  menu_key: string;
  scope: Scope;
}

/** PATCH /api/v1/admin/permissions/delegations/{id} */
export interface UpdateDelegationRequest {
  is_active: boolean;
}

/** 권한 이력 종류: 권한 부여·회수 / 메뉴 설정 변경 / 위임 변경 */
export type PermissionHistoryKind = 'permission' | 'menu' | 'delegation';

export type PermissionHistoryValue = string | number | boolean | null;

export interface PermissionHistoryItem {
  id: string;
  kind: PermissionHistoryKind;
  /** 권한: 권한이 바뀐 역할, 위임: 위임받는 역할, 메뉴 설정: null */
  role: Role | null;
  /** 위임 변경의 관리 대상 역할(그 밖에는 null) */
  target_role: Role | null;
  menu_key: string | null;
  menu_name: string | null;
  /** 메뉴 설정 변경은 null */
  scope: Scope | null;
  /** 권한: 부여 true·회수 false, 위임: 유효 true·무효 false, 메뉴 설정: null */
  granted: boolean | null;
  /** 바뀐 항목의 변경 전 값(위임 생성은 null) */
  before: Record<string, PermissionHistoryValue> | null;
  /** 바뀐 항목의 변경 후 값 */
  after: Record<string, PermissionHistoryValue> | null;
  changed_by_login_id: string | null;
  changed_by_display_name: string | null;
  /** KST `YYYY-MM-DD HH:mm:ss` */
  changed_at: string;
}

/** POST /api/v1/admin/permissions/history/search 본문(최신순). 기간은 changed_from <= 시각 < changed_to */
export interface HistorySearchRequest {
  role: Role | null;
  menu_key: string | null;
  kind: PermissionHistoryKind | null;
  /** KST `YYYY-MM-DD HH:mm:ss` */
  changed_from: string | null;
  /** KST `YYYY-MM-DD HH:mm:ss` */
  changed_to: string | null;
  page: number;
  size: number;
}

/* ───────────── 전처리 결과 관리(S7) ─────────────
 * `/api/v1/admin/results/*`(메뉴 admin_results). 관리자 3역할만 쓰고 user는 403이다.
 * 이름·모양은 백엔드 `app/results/schemas.py`와 같다. 시각은 모두 KST `YYYY-MM-DD HH:mm:ss` 문자열이다.
 */

/** 결과 종류: 최신 상태(bin_latest)·시간대 집계(bin_hourly) */
export type ResultType = 'bin_latest' | 'bin_hourly';

/** 업로드 파일 형식(확장자로 정함) */
export type FileFormat = 'xlsx' | 'csv';

/** 묶음 상태 */
export type ResultBatchState = 'pending' | 'cancelled' | 'expired' | 'applied' | 'superseded';

/** 행 오류 하나 */
export interface ResultUploadErrorItem {
  /** 헤더를 1행으로 센 시트·CSV 행 번호 */
  row: number;
  /** 열 이름(열 개수 오류는 null) */
  field: string | null;
  reason: string;
}

/** 묶음의 파일 칸 하나(업로드 1건의 검사 결과·미리보기) */
export interface ResultUploadView {
  /** 서버가 만든 순서 있는 업로드 ID(UUID v7) */
  upload_id: string;
  result_type: ResultType;
  pin_name: string;
  /** 원래 파일명 */
  file_name: string;
  file_format: FileFormat;
  /** 서버가 파일을 받은 시각 */
  uploaded_at: string;
  /** XLSX 문서 속성의 내보내기 시각(CSV이거나 없으면 null) */
  exported_at: string | null;
  /** 데이터 행 수(헤더·완전히 빈 행 제외) */
  row_count: number;
  /** 행 오류가 없으면 true */
  valid: boolean;
  /** 전체 행 오류 수 */
  error_count: number;
  /** 행 오류 처음 100건(파일 행 순서). 전체는 오류 행 CSV */
  errors: ResultUploadErrorItem[];
  /** 데이터 앞 10행. 키는 헤더, 값은 정규화 문자열이고 빈값은 null */
  preview_rows: Record<string, string | null>[];
  /** 유효하고 그 기간·종류의 현재 업로드가 있으면 내용이 같은지(true면 반영 때 집계 행 재사용), 아니면 null */
  same_as_active: boolean | null;
}

export interface ResultBatchFiles {
  bin_latest: ResultUploadView | null;
  bin_hourly: ResultUploadView | null;
}

/** 묶음 보기(대기·취소·반영·superseded, 만료 시각 전까지) */
export interface ResultBatchView {
  batch_id: string;
  status: ResultBatchState;
  /** 파일에서 읽은 기준 기간 시작(포함) */
  period_start: string;
  /** 기준 기간 종료(제외) */
  period_end: string;
  created_at: string;
  /** 이 시각이 지나면 묶음을 폐기(생성 + 24시간) */
  expires_at: string;
  /** 대기 중이고 두 칸이 모두 차 있고 둘 다 유효함(반영 가능) */
  ready: boolean;
  /** 비어 있는 칸의 결과 종류 */
  missing: ResultType[];
  files: ResultBatchFiles;
}

/** GET /api/v1/admin/results/batches: 본인의 만료 전 대기 묶음(생성 최신순) */
export interface ResultBatchListResponse {
  batches: ResultBatchView[];
}

export interface ResultApplyFile {
  result_type: ResultType;
  /** 같은 내용이라 그 기간의 기존 집계 행을 그대로 둠(현재 파일 정보만 바뀜) */
  reused: boolean;
}

/** 반영 결과 종류 */
export type ApplyOutcome = 'applied' | 'already_applied' | 'superseded';

/** POST /api/v1/admin/results/batches/{batch_id}/apply 응답 */
export interface ResultApplyResponse {
  outcome: ApplyOutcome;
  batch: ResultBatchView;
  /** 결과 종류별 재사용 여부(bin_latest·bin_hourly 순). superseded면 빈 목록 */
  files: ResultApplyFile[];
}

/** 기간의 현재 파일 1개(이전 업로드는 보여 주지 않는다) */
export interface ActiveResultFile {
  result_type: ResultType;
  pin_name: string;
  file_name: string;
  file_format: FileFormat;
  uploaded_at: string;
  row_count: number;
}

export interface ActiveResultPeriod {
  period_start: string;
  period_end: string;
  /** 현재 결과로 반영한 시각 */
  applied_at: string;
  /** 두 현재 파일의 업로드 시각 중 늦은 값 */
  uploaded_at: string;
  /** bin_latest·bin_hourly 순 */
  files: ActiveResultFile[];
}

/** GET /api/v1/admin/results/active: 현재 결과가 있는 기간(시작 최신순) */
export interface ActiveResultsResponse {
  periods: ActiveResultPeriod[];
}

/** POST .../bin-latest/search·bin-hourly/search 본문. 알 수 없는 필드는 400 */
export interface ResultRowSearchRequest {
  /** 기준 기간 시작(KST, 정시) */
  period_start: string;
  /** 정확히 일치(대소문자 구분). 앞뒤 공백을 지우고 빈 값·null은 조건 없음 */
  zone_id: string | null;
  bin_id: string | null;
  page: number;
  size: number;
}

/** 반영된 최신 상태 1행. 수치는 JSON 수, 미확인 값은 null(0 아님) */
export interface BinLatestItem {
  period_start: string;
  period_end: string;
  zone_id: string;
  zone_name: string;
  bin_id: string;
  bin_name: string;
  bin_type: string;
  measured_at: string | null;
  last_collected_at: string | null;
  fill_pct: number | null;
  threshold_pct: number;
  /** 1 초과, 0 아님, null 미확인 */
  is_over_threshold: number | null;
}

/** 반영된 시간대 집계 1행 */
export interface BinHourlyItem {
  period_start: string;
  period_end: string;
  zone_id: string;
  zone_name: string;
  bin_id: string;
  bin_name: string;
  hour_start: string;
  measurement_count: number;
  over_count: number;
  avg_fill_pct: number;
}

/* ───────────── 별도 데이터 관리(S8) ─────────────
 * `/api/v1/admin/raw-data/*`(별도 데이터 관리 메뉴 admin_raw_data read). 관리자 3역할만 쓰고 user는 403이다.
 * 백엔드 `app/raw_data/schemas.py`와 같은 이름·모양. 조회만 있고 원본 등록·수정·삭제는 없다(적재는 콘솔 명령).
 * 필터: ID·코드·분류는 정확히 일치(대소문자 구분), 이름은 부분 일치(대소문자 무시), 수치는 최소·최대 포함,
 * 시각은 `시작 <= 값 < 종료`, 모두 AND. 문자열은 앞뒤 공백을 지우고 빈 값은 조건 없음. 알 수 없는 필드는 400.
 */

/** 원본 파일 종류(master·measurements·collections) */
export type RawKind = 'master' | 'measurements' | 'collections';

/** 적재 기록 1건(파일 1개를 한 번 적재한 결과) */
export interface RawDataLoadItem {
  id: string;
  /** 원래 파일명 */
  file_name: string;
  loaded_at: string;
  /** 파일의 데이터 행 수(헤더·빈 줄 제외) */
  total_rows: number;
  /** 적재한 행 수 */
  inserted: number;
  /** 같은 ID·같은 값이라 건너뛴 행 수 */
  duplicates: number;
  /** 같은 ID·다른 값이라 기존 행을 유지한 행 수 */
  conflicts: number;
  /** 형식 오류·기준에 없는 수거함 행 수 */
  errors: number;
}

/** 원본 파일 종류 1개(파일 탭 하나) */
export interface RawDataFile {
  kind: RawKind;
  /** 로컬 DB 테이블(raw_bins·raw_bin_measurements·raw_bin_collections) */
  table: string;
  /** CSV 헤더(명세 2절 순서, 검색 항목 필드와 같다) */
  headers: string[];
  /** 테이블의 원본 행 수 */
  row_count: number;
  /** 마지막 적재 시각(적재 전이면 null) */
  last_loaded_at: string | null;
  /** 적재 기록(최신순) */
  loads: RawDataLoadItem[];
}

/** GET /api/v1/admin/raw-data/files */
export interface RawDataFilesResponse {
  /** master·measurements·collections 순 */
  files: RawDataFile[];
}

/** POST .../raw-data/bins/search 본문(master). bin_id 오름차순. 기간은 적재 시각 */
export interface RawBinSearchRequest {
  loaded_from?: string | null;
  loaded_to?: string | null;
  /** 정확히 일치(50자 이하) */
  bin_id?: string | null;
  /** 부분 일치(100자 이하) */
  bin_name?: string | null;
  /** 정확히 일치(50자 이하) */
  zone_id?: string | null;
  /** 부분 일치(100자 이하) */
  zone_name?: string | null;
  /** 정확히 일치(50자 이하) */
  bin_type?: string | null;
  threshold_min?: number | null;
  threshold_max?: number | null;
  page: number;
  size: number;
}

/** POST .../raw-data/measurements/search 본문. 측정 시각 내림차순(같으면 measurement_id 오름차순) */
export interface RawMeasurementSearchRequest {
  measured_from?: string | null;
  measured_to?: string | null;
  measurement_id?: string | null;
  bin_id?: string | null;
  fill_min?: number | null;
  fill_max?: number | null;
  page: number;
  size: number;
}

/** POST .../raw-data/collections/search 본문. 수거 시각 내림차순(같으면 collection_id 오름차순) */
export interface RawCollectionSearchRequest {
  collected_from?: string | null;
  collected_to?: string | null;
  collection_id?: string | null;
  bin_id?: string | null;
  page: number;
  size: number;
}

/** 원본 행의 출처: 입력 파일명·입력 행 번호(헤더가 1행)·적재 시각 */
interface RawSource {
  file_name: string;
  source_row: number;
  loaded_at: string;
}

/** master(raw_bins) 1행 */
export interface RawBinItem extends RawSource {
  bin_id: string;
  bin_name: string;
  zone_id: string;
  zone_name: string;
  bin_type: string;
  threshold_pct: number;
}

/** 측정(raw_bin_measurements) 1행 */
export interface RawMeasurementItem extends RawSource {
  measurement_id: string;
  bin_id: string;
  measured_at: string;
  fill_pct: number;
}

/** 수거(raw_bin_collections) 1행 */
export interface RawCollectionItem extends RawSource {
  collection_id: string;
  bin_id: string;
  collected_at: string;
}

/* ───────────── 조치 요청 관리(S9) ─────────────
 * `/api/v1/admin/requests/*`(조치 요청 관리 메뉴 admin_requests: 조회 read, 상태 변경 status). 관리자 3역할만 쓰고
 * user는 403이다. 관리자는 담당 구역 제한 없이 전체 요청을 본다. 이름·모양은 백엔드
 * `app/inspections/admin_schemas.py`와 같다. 상태·결과는 위의 InspectionRequestStatus·InspectionResult를 쓴다.
 */

/** 회원 표시 정보(소프트 삭제된 회원도 값을 그대로 준다) */
export interface MemberRef {
  member_id: string;
  login_id: string;
  display_name: string;
}

/** POST /api/v1/admin/requests/list 본문. 정렬은 서버 고정(created_at desc → request id desc) */
export interface AdminInspectionRequestListRequest {
  /** null이면 전체 */
  status: InspectionRequestStatus | null;
  /** 앞뒤 공백을 뺀 값(50자 이하). null이면 조건 없음. 수거함 bin_id·bin_name 부분 일치 */
  keyword: string | null;
  page: number;
  size: number;
}

/** 조치 요청 1건(목록 행) */
export interface AdminInspectionRequestItem {
  request_id: string;
  bin_id: string;
  /** 수거함 이름(raw_bins) */
  bin_name: string;
  /** 요청 당시 수거함의 구역 */
  zone_id: string;
  zone_name: string;
  /** 요청 사유 */
  reason: string;
  status: InspectionRequestStatus;
  /** 처리 전 null */
  result: InspectionResult | null;
  /** 처리 전 null */
  result_reason: string | null;
  requester: MemberRef;
  /** KST `YYYY-MM-DD HH:mm:ss` */
  created_at: string;
  updated_at: string;
  /** 처리 전 null */
  processed_by: MemberRef | null;
  processed_at: string | null;
  /** 동시 수정 검사용 버전(1부터). 상태 변경 때 보낸다 */
  version: number;
}

/** 가장 최근에 반영한 기간의 현재 결과에서 그 수거함 최신 상태 행. 미확인은 수치·측정 시각이 null */
export interface AdminInspectionLatest extends BinDetailLatest {
  period_start: string;
  period_end: string;
}

/** 요청 이력 작업: CREATE = 사용자 등록, STATUS_CHANGE = 관리자 상태 변경 */
export type InspectionAction = 'CREATE' | 'STATUS_CHANGE';

/** 요청 이력 1건(E4) */
export interface AdminInspectionHistoryItem {
  action: InspectionAction;
  /** 이전 상태(등록은 null) */
  from_status: InspectionRequestStatus | null;
  to_status: InspectionRequestStatus;
  result: InspectionResult | null;
  /** 등록은 요청 사유, 상태 변경은 처리 사유 */
  reason: string | null;
  /** 이 작업 뒤의 요청 version */
  version: number;
  actor: MemberRef;
  created_at: string;
}

/** GET /api/v1/admin/requests/{request_id} 응답(상태 변경 200 응답도 이 형태) */
export interface AdminInspectionRequestDetail extends AdminInspectionRequestItem {
  /** 수거함 기준 정보(현재 raw_bins) */
  bin: BinDetailBin;
  /** 현재 결과가 없거나 그 기간 결과에 수거함 행이 없으면 null */
  latest: AdminInspectionLatest | null;
  /** 오래된 것부터(created_at asc → id asc), 등록(CREATE) 포함 */
  history: AdminInspectionHistoryItem[];
}

/** 관리자가 바꿀 수 있는 상태(received는 허용 밖) */
export type InspectionTargetStatus = 'reviewing' | 'done' | 'on_hold';

/** PUT /api/v1/admin/requests/{request_id}/status 본문 */
export interface AdminInspectionStatusChange {
  status: InspectionTargetStatus;
  /** done·on_hold이면 필수, reviewing이면 null */
  result: InspectionResult | null;
  /** done·on_hold이면 앞뒤 공백을 뺀 1~500자, reviewing이면 null */
  result_reason: string | null;
  /** 조회한 상세의 version */
  version: number;
}

/** 상태 변경 409 본문(version 불일치·허용되지 않는 전환). current는 판정 시점의 현재 요청 */
export interface InspectionRequestConflictResponse {
  code: 'INSPECTION_VERSION_CONFLICT' | 'INSPECTION_INVALID_TRANSITION';
  message: string;
  current: AdminInspectionRequestItem;
}

/** 서버 오류 본문 */
export interface ApiErrorBody {
  code: string;
  message: string;
  field?: string;
  row?: number;
  /**
   * 점검 요청 상태 변경 409(INSPECTION_VERSION_CONFLICT·INSPECTION_INVALID_TRANSITION)의 현재 요청(목록 행 형태).
   * 정규화는 객체이면 그대로 보존하고, 화면이 모양을 확인해 쓴다.
   */
  current?: unknown;
  trace_id?: string;
}

/**
 * 화면이 다루는 정규화된 오류.
 * `status`는 HTTP 상태 코드이며, 응답을 받지 못한 네트워크 실패는 0이다.
 */
export interface ApiError extends ApiErrorBody {
  status: number;
  /** 429 응답의 `Retry-After` 헤더(남은 초). 이 값을 읽는 엔드포인트만 채운다(결과 업로드). */
  retry_after?: number;
}

export function isAdminRole(role: Role): role is AdminRole {
  return (ADMIN_ROLES as readonly string[]).includes(role);
}
