/**
 * API 타입(F4).
 *
 * 백엔드 openapi.json에서 생성한 `./generated/schema.ts`의 타입을 앱이 쓰던 이름으로 다시 내보내는 얇은 모듈이다.
 * openapi 스키마에 대응하는 타입은 모두 생성 타입의 재수출·별칭이고, 수기로 남긴 타입은 각각 이유를 적었다.
 * 생성 파일은 손으로 고치지 않는다: 백엔드 계약이 바뀌면 `npm run api:export` → `npm run api:types`.
 * 날짜·시간은 모두 KST `YYYY-MM-DD HH:mm:ss` 문자열이다.
 */
import type { components } from './generated/schema';

type Schemas = components['schemas'];

/* ───────────── 스키마와 이름이 같은 타입(생성 root type 재수출) ───────────── */

export type {
  AccountStatus,
  ActionCell,
  ActiveResultFile,
  ActiveResultPeriod,
  ActiveResultsResponse,
  AdminCreateMemberRequest,
  AdminInspectionHistoryItem,
  AdminInspectionLatest,
  AdminInspectionRequestDetail,
  AdminInspectionRequestItem,
  AdminInspectionRequestListRequest,
  AdminInspectionStatusChange,
  AdminMemberDetail,
  AdminMemberItem,
  AdminMemberRoleRequest,
  AdminMemberSearchRequest,
  AdminMemberStatusRequest,
  AdminMenuNode,
  AdminMenuTree,
  AdminUpdateMemberRequest,
  ApplyOutcome,
  AssignZonesRequest,
  AuthSession,
  AuthUser,
  BinDetailRequest,
  BinHourlyItem,
  BinLatestItem,
  BinListRequest,
  BinListResponse,
  BinListResult,
  BinRow,
  BinSort,
  BinSortKey,
  BinStatusFilter,
  ChangePasswordRequest,
  ChangeTemporaryPasswordRequest,
  CreateDelegationRequest,
  DashboardBin,
  DashboardBinHourlyRequest,
  DashboardHourlyPoint,
  DashboardPeriod,
  DashboardScope,
  DashboardSummaryRequest,
  DashboardZone,
  DashboardZoneSummary,
  DelegationItem,
  DelegationSearchRequest,
  FileFormat,
  GrantRequest,
  HistorySearchRequest,
  InspectionAction,
  InspectionRequestConflictResponse,
  InspectionResult,
  LoginRequest,
  MemberHistoryAction,
  MemberHistoryItem,
  MemberHistoryRequest,
  MemberRef,
  MemberZonesResponse,
  MenuNode,
  MyProfile,
  PermissionCell,
  PermissionChangeResponse,
  PermissionHistoryItem,
  PermissionsResponse,
  RawBinItem,
  RawBinSearchRequest,
  RawCollectionItem,
  RawCollectionSearchRequest,
  RawDataFile,
  RawDataFilesResponse,
  RawDataLoadItem,
  RawKind,
  RawMeasurementItem,
  RawMeasurementSearchRequest,
  RefreshResponse,
  RegisteredVia,
  ResultApplyFile,
  ResultApplyResponse,
  ResultBatchFiles,
  ResultBatchListResponse,
  ResultBatchState,
  ResultBatchView,
  ResultRowSearchRequest,
  ResultType,
  ResultUploadErrorItem,
  ResultUploadView,
  RoleListResponse,
  RoleMenuPermission,
  RolePermissionsResponse,
  RoleSummary,
  Scope,
  SignupRequest,
  SortDirection,
  TemporaryPasswordResponse,
  UpdateDelegationRequest,
  UpdateMenuRequest,
  UpdateMyProfileRequest,
  ZoneItem,
  ZoneListResponse,
} from './generated/schema';

/* ───────────── 스키마와 이름이 다른 타입(생성 타입의 별칭) ───────────── */

export type Role = Schemas['ApiRole'];
export type MenuArea = Schemas['ApiMenuArea'];
export type MenuAction = Schemas['Action'];

export type DashboardFilters = Schemas['DashboardFiltersResponse'];
export type DashboardResultType = Schemas['ResultType'];
export type DashboardResultFile = Schemas['DashboardFile'];
export type DashboardResult = Schemas['DashboardSummaryResult'];
export type DashboardSummary = Schemas['DashboardSummaryResponse'];
export type DashboardBinHourly = Schemas['DashboardBinHourlyResponse'];

export type BinFilters = Schemas['BinFiltersResponse'];
export type BinListTab = Schemas['BinTab'];
export type BinListCounts = Schemas['BinTabCounts'];
export type BinDetail = Schemas['BinDetailResponse'];
export type BinDetailBin = Schemas['BinInfo'];
export type BinDetailLatest = Schemas['BinLatestState'];
export type BinDetailInspection = Schemas['BinInspection'];

export type InspectionRequestStatus = Schemas['InspectionStatus'];
export type InspectionRequest = Schemas['InspectionRequestItem'];
export type CreateInspectionRequest = Schemas['InspectionRequestCreate'];
/** 관리자가 바꿀 수 있는 상태(received는 허용 밖). 상태 변경 본문의 status 리터럴이다. */
export type InspectionTargetStatus = Schemas['AdminInspectionStatusChange']['status'];

export type PermissionHistoryKind = Schemas['HistoryKind'];
/** 권한 이력 before·after의 값 하나 */
export type PermissionHistoryValue = NonNullable<Schemas['PermissionHistoryItem']['before']>[string];

/** 목록 화면의 한 페이지 행 수(U7). 이름 있는 스키마가 없어 수거함 목록 요청의 size 리터럴(10·20·50)에서 꺼낸다. */
export type PageSize = Schemas['BinListRequest']['size'];
/** 수거함 목록 한 페이지 행 수(U7) */
export type BinPageSize = PageSize;

/* ───────────── 수기 타입(openapi에 대응 스키마가 없거나 좁혀 쓸 이유가 있는 것) ───────────── */

export const ADMIN_ROLES = ['super_admin', 'mid_admin', 'admin'] as const satisfies readonly Role[];
/** 수기: 관리자 3역할을 가르는 프런트 상수(ADMIN_ROLES)에서 나온 Role의 부분 집합이라 스키마가 없다. */
export type AdminRole = (typeof ADMIN_ROLES)[number];

/**
 * 수기: 목록 응답 `{items, total, page, size}`의 제네릭 표현. openapi에는 항목마다 `Page_X_` 스키마만 있다.
 * 생성 `Page_X_`와 `PageResponse<X>`가 같은 타입인지는 `types.test.ts`가 tsc로 확인한다.
 */
export interface PageResponse<T> {
  items: T[];
  /** 조건에 맞는 전체 행 수 */
  total: number;
  /** 요청한 쪽(서버는 보정하지 않는다. 넘으면 items가 빈 배열) */
  page: number;
  size: number;
}

/** 수기: 회원 이력 changed_fields의 항목 이름. 백엔드는 `string[]`로 느슨해 화면 표시 이름 표를 위해 좁힌다. */
export type MemberChangedField =
  | 'display_name'
  | 'email'
  | 'phone'
  | 'status'
  | 'role'
  | 'password'
  | 'zones';

/**
 * 서버 오류 본문(ErrorResponse). 수기로 넓힌 부분: 점검 요청 상태 변경 409(InspectionRequestConflictResponse)의
 * `current`도 오류 정규화가 보존해야 해서 더한다(객체이면 그대로 두고, 화면이 모양을 확인해 쓴다).
 */
export type ApiErrorBody = Schemas['ErrorResponse'] & {
  current?: unknown;
};

/**
 * 수기: 화면이 다루는 정규화된 오류(프런트 전용, openapi에 없다).
 * `status`는 HTTP 상태 코드이며, 응답을 받지 못한 네트워크 실패는 0이다.
 */
export type ApiError = ApiErrorBody & {
  status: number;
  /** 429 응답의 `Retry-After` 헤더(남은 초). 이 값을 읽는 엔드포인트만 채운다(결과 업로드). */
  retry_after?: number;
};

export function isAdminRole(role: Role): role is AdminRole {
  return (ADMIN_ROLES as readonly string[]).includes(role);
}
