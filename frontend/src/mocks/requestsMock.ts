/**
 * 관리자 조치 요청 관리 목 서버(S9). 사용자 점검 요청(S4)과 같은 메모리 저장소(db.ts)를 읽고 바꾼다.
 * 백엔드 `app/inspections/{admin_router,admin_schemas,admin_service,constants}.py`의 계약을 따른다.
 * - 목록: status·keyword(수거함 bin_id·bin_name 부분 일치, 대소문자 무시, `%`·`_`는 글자 그대로, 50자 이하) 필터,
 *   created_at desc → request_id desc 고정 정렬, page 1~100000·size 1~100(서버는 쪽을 보정하지 않는다).
 * - 상세: 목록 행 + bin(수거함 기준 정보) + latest(가장 최근에 반영한 기간의 그 수거함 행) + history(오래된 순).
 * - 상태 변경 판정 순서: 본문 400 → 없는 요청 404 → version 불일치 409 INSPECTION_VERSION_CONFLICT →
 *   허용되지 않는 전환 409 INSPECTION_INVALID_TRANSITION(두 409는 current = 현재 요청 목록 행).
 * - 시드 ID가 UUID가 아니므로 request_id 형식 검사(400 field request_id)는 하지 않는다.
 * 권한(관리자 3역할·admin_requests read·status)은 핸들러(handlers.ts)가 확인한다.
 *
 * 테스트는 이 계산 함수를 그대로 쓰지 않고 시드에서 기대값을 따로 계산한다.
 */
import type {
  AdminInspectionHistoryItem,
  AdminInspectionLatest,
  AdminInspectionRequestDetail,
  AdminInspectionRequestItem,
  ApiErrorBody,
  InspectionRequestStatus,
  InspectionResult,
  InspectionTargetStatus,
  MemberRef,
  PageResponse,
} from '../api/types';
import { stripLikeServer } from '../lib/strip';
import { mockBins, mockResultSets } from './dashboardData';
import { mockDb } from './db';
import { mockOutsideMembers, type MockInspectionRequest } from './inspectionData';

export type MockRequestsOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; body: ApiErrorBody & { current?: AdminInspectionRequestItem } };

const STATUSES: readonly InspectionRequestStatus[] = ['received', 'reviewing', 'done', 'on_hold'];
const TARGET_STATUSES: readonly InspectionTargetStatus[] = ['reviewing', 'done', 'on_hold'];
const RESULTS: readonly InspectionResult[] = ['collection_needed', 'site_check_needed', 'on_hold'];
const LIST_FIELDS = ['status', 'keyword', 'page', 'size'] as const;
const STATUS_CHANGE_FIELDS = ['status', 'result', 'result_reason', 'version'] as const;

export const REQUEST_KEYWORD_MAX = 50;
export const RESULT_REASON_MAX = 500;
const MAX_PAGE = 100_000;
const MAX_SIZE = 100;
const DEFAULT_PAGE = 1;
const DEFAULT_SIZE = 20;

/** 허용 전환(백엔드 ALLOWED_TRANSITIONS). 완료·보류는 마지막 상태다. */
export const MOCK_ALLOWED_TRANSITIONS: Record<InspectionRequestStatus, readonly InspectionTargetStatus[]> = {
  received: ['reviewing'],
  reviewing: ['done', 'on_hold'],
  done: [],
  on_hold: [],
};

export const INSPECTION_REQUEST_NOT_FOUND = {
  code: 'INSPECTION_REQUEST_NOT_FOUND',
  message: '점검 요청을 찾을 수 없습니다.',
} as const;
export const INSPECTION_VERSION_CONFLICT_MESSAGE =
  '다른 관리자가 먼저 요청을 처리했습니다. 현재 상태를 확인한 뒤 다시 시도하세요.';
export const INSPECTION_INVALID_TRANSITION_MESSAGE = '현재 상태에서 바꿀 수 없는 상태입니다.';

const INVALID_VALUE_MESSAGE = '입력값이 올바르지 않습니다.';
const UNKNOWN_FIELD_MESSAGE = '알 수 없는 항목입니다.';
const KEYWORD_TOO_LONG_MESSAGE = `검색어는 ${REQUEST_KEYWORD_MAX}자 이하로 입력하세요.`;
const RESULT_REQUIRED_MESSAGE = '완료·보류에는 처리 결과를 선택하세요.';
const REASON_REQUIRED_MESSAGE = '완료·보류에는 처리 사유를 입력하세요.';
const REASON_TOO_LONG_MESSAGE = `처리 사유는 ${RESULT_REASON_MAX}자 이하로 입력하세요.`;
const RESULT_NOT_ALLOWED_MESSAGE = '검토 중으로 바꿀 때는 처리 결과를 보내지 않습니다.';
const REASON_NOT_ALLOWED_MESSAGE = '검토 중으로 바꿀 때는 처리 사유를 보내지 않습니다.';

function badRequest<T>(field: string, message = INVALID_VALUE_MESSAGE): MockRequestsOutcome<T> {
  return { ok: false, status: 400, body: { code: 'VALIDATION_ERROR', message, field } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 계약에 없는 첫 항목 이름. 없으면 null */
function unknownField(body: Record<string, unknown>, allowed: readonly string[]): string | null {
  return Object.keys(body).find((key) => !allowed.includes(key)) ?? null;
}

function codePointLength(value: string): number {
  return Array.from(value).length;
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** 계정(삭제한 계정 포함) 또는 계정 목록에 없는 회원의 표시 정보 */
function memberRefOf(memberId: string): MemberRef {
  const account = mockDb.accountById(memberId);
  if (account) {
    return { member_id: memberId, login_id: account.user.login_id, display_name: account.user.display_name };
  }
  const outside = mockOutsideMembers[memberId];
  return { member_id: memberId, login_id: outside?.login_id ?? memberId, display_name: outside?.display_name ?? memberId };
}

function masterOf(binId: string) {
  return mockBins.find((bin) => bin.bin_id === binId) ?? null;
}

/** 저장된 요청 → 목록 행(수거함·구역 이름은 raw_bins 값) */
export function toRequestItem(request: MockInspectionRequest): AdminInspectionRequestItem {
  const master = masterOf(request.bin_id);
  return {
    request_id: request.request_id,
    bin_id: request.bin_id,
    bin_name: master?.bin_name ?? request.bin_id,
    zone_id: request.zone_id,
    zone_name: master?.zone_name ?? request.zone_id,
    reason: request.reason,
    status: request.status,
    result: request.result,
    result_reason: request.result_reason,
    requester: memberRefOf(request.owner_id),
    created_at: request.created_at,
    updated_at: request.updated_at,
    processed_by: request.processed_by === null ? null : memberRefOf(request.processed_by),
    processed_at: request.processed_at,
    version: request.version,
  };
}

/** 가장 최근에 반영한(업로드 시각이 가장 늦은) 기간의 그 수거함 최신 상태 행. 없으면 null */
function latestOf(binId: string): AdminInspectionLatest | null {
  const set = [...mockResultSets].sort((a, b) => compareText(b.uploaded_at, a.uploaded_at))[0];
  const row = set?.latest.find((item) => item.bin_id === binId);
  if (!row) return null;
  return {
    period_start: row.period_start,
    period_end: row.period_end,
    fill_pct: row.fill_pct,
    excess_pct: row.fill_pct === null ? null : Math.round((row.fill_pct - row.threshold_pct) * 100) / 100,
    is_over_threshold: row.is_over_threshold,
    measured_at: row.measured_at,
    last_collected_at: row.last_collected_at,
  };
}

function toDetail(request: MockInspectionRequest): AdminInspectionRequestDetail {
  const master = masterOf(request.bin_id);
  const history: AdminInspectionHistoryItem[] = mockDb.inspectionHistoryOf(request.request_id).map((entry) => ({
    action: entry.action,
    from_status: entry.from_status,
    to_status: entry.to_status,
    result: entry.result,
    reason: entry.reason,
    version: entry.version,
    actor: memberRefOf(entry.actor_id),
    created_at: entry.created_at,
  }));
  return {
    ...toRequestItem(request),
    bin: {
      bin_id: request.bin_id,
      bin_name: master?.bin_name ?? request.bin_id,
      zone_id: master?.zone_id ?? request.zone_id,
      zone_name: master?.zone_name ?? request.zone_id,
      bin_type: master?.bin_type ?? '',
      threshold_pct: master?.threshold_pct ?? 0,
    },
    latest: latestOf(request.bin_id),
    history,
  };
}

function isPositiveInteger(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max;
}

/** POST /api/v1/admin/requests/list */
export function requestListFor(body: unknown): MockRequestsOutcome<PageResponse<AdminInspectionRequestItem>> {
  if (!isRecord(body)) return badRequest('body');
  const unknown = unknownField(body, LIST_FIELDS);
  if (unknown) return badRequest(unknown, UNKNOWN_FIELD_MESSAGE);

  const status = body.status ?? null;
  if (status !== null && !STATUSES.includes(status as InspectionRequestStatus)) return badRequest('status');
  const rawKeyword = body.keyword ?? null;
  if (rawKeyword !== null && typeof rawKeyword !== 'string') return badRequest('keyword');
  const keyword = rawKeyword === null ? '' : stripLikeServer(rawKeyword);
  if (codePointLength(keyword) > REQUEST_KEYWORD_MAX) return badRequest('keyword', KEYWORD_TOO_LONG_MESSAGE);
  const page = body.page ?? DEFAULT_PAGE;
  if (!isPositiveInteger(page, MAX_PAGE)) return badRequest('page');
  const size = body.size ?? DEFAULT_SIZE;
  if (!isPositiveInteger(size, MAX_SIZE)) return badRequest('size');

  // 부분 일치는 글자 그대로 비교하므로 %·_도 와일드카드가 아니다.
  const needle = keyword.toLowerCase();
  const items = mockDb
    .inspectionRequests()
    .filter((request) => status === null || request.status === status)
    .map(toRequestItem)
    .filter(
      (item) =>
        needle === '' || item.bin_id.toLowerCase().includes(needle) || item.bin_name.toLowerCase().includes(needle),
    )
    .sort((a, b) => compareText(b.created_at, a.created_at) || compareText(b.request_id, a.request_id));
  const start = (page - 1) * size;
  return { ok: true, data: { items: items.slice(start, start + size), total: items.length, page, size } };
}

/** GET /api/v1/admin/requests/{request_id} */
export function requestDetailFor(requestId: string): MockRequestsOutcome<AdminInspectionRequestDetail> {
  const request = mockDb.inspectionRequestById(requestId);
  if (!request) return { ok: false, status: 404, body: { ...INSPECTION_REQUEST_NOT_FOUND } };
  return { ok: true, data: toDetail(request) };
}

interface CheckedStatusChange {
  status: InspectionTargetStatus;
  result: InspectionResult | null;
  result_reason: string | null;
  version: number;
}

/** 본문 검사(백엔드 AdminInspectionStatusChange: 항목 검사 → 결과·사유 규칙) */
function checkStatusChange(body: unknown): MockRequestsOutcome<CheckedStatusChange> {
  if (!isRecord(body)) return badRequest('body');
  const unknown = unknownField(body, STATUS_CHANGE_FIELDS);
  if (unknown) return badRequest(unknown, UNKNOWN_FIELD_MESSAGE);

  const status = body.status;
  if (!TARGET_STATUSES.includes(status as InspectionTargetStatus)) return badRequest('status');
  const result = body.result ?? null;
  if (result !== null && !RESULTS.includes(result as InspectionResult)) return badRequest('result');
  const rawReason = body.result_reason ?? null;
  if (rawReason !== null && typeof rawReason !== 'string') return badRequest('result_reason');
  const reason = rawReason === null ? null : stripLikeServer(rawReason);
  if (reason !== null && codePointLength(reason) > RESULT_REASON_MAX) {
    return badRequest('result_reason', REASON_TOO_LONG_MESSAGE);
  }
  const version = body.version;
  // JSON 정수만(불리언·문자열은 400). 상한은 없다.
  if (!isPositiveInteger(version, Number.MAX_SAFE_INTEGER)) return badRequest('version');

  if (status === 'reviewing') {
    if (result !== null) return badRequest('result', RESULT_NOT_ALLOWED_MESSAGE);
    if (reason !== null) return badRequest('result_reason', REASON_NOT_ALLOWED_MESSAGE);
  } else {
    if (result === null) return badRequest('result', RESULT_REQUIRED_MESSAGE);
    if (!reason) return badRequest('result_reason', REASON_REQUIRED_MESSAGE);
  }
  return {
    ok: true,
    data: {
      status: status as InspectionTargetStatus,
      result: result as InspectionResult | null,
      result_reason: reason,
      version,
    },
  };
}

function conflict<T>(
  code: 'INSPECTION_VERSION_CONFLICT' | 'INSPECTION_INVALID_TRANSITION',
  request: MockInspectionRequest,
): MockRequestsOutcome<T> {
  const message =
    code === 'INSPECTION_VERSION_CONFLICT' ? INSPECTION_VERSION_CONFLICT_MESSAGE : INSPECTION_INVALID_TRANSITION_MESSAGE;
  return { ok: false, status: 409, body: { code, message, current: toRequestItem(request) } };
}

/** PUT /api/v1/admin/requests/{request_id}/status → 200 바뀐 직후의 상세 */
export function changeRequestStatusFor(
  actorId: string,
  requestId: string,
  body: unknown,
): MockRequestsOutcome<AdminInspectionRequestDetail> {
  const checked = checkStatusChange(body);
  if (!checked.ok) return checked;
  const change = checked.data;
  const request = mockDb.inspectionRequestById(requestId);
  if (!request) return { ok: false, status: 404, body: { ...INSPECTION_REQUEST_NOT_FOUND } };
  if (request.version !== change.version) return conflict('INSPECTION_VERSION_CONFLICT', request);
  if (!MOCK_ALLOWED_TRANSITIONS[request.status].includes(change.status)) {
    return conflict('INSPECTION_INVALID_TRANSITION', request);
  }
  const updated = mockDb.changeInspectionStatus(requestId, actorId, {
    status: change.status,
    result: change.result,
    result_reason: change.result_reason,
  });
  if (!updated) return { ok: false, status: 404, body: { ...INSPECTION_REQUEST_NOT_FOUND } };
  return { ok: true, data: toDetail(updated) };
}
