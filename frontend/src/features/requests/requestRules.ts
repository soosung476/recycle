/**
 * 조치 요청 관리 규칙(S9). 백엔드 `app/inspections/constants.py`·`admin_schemas.py`와 같다.
 * 글자 수는 앞뒤 공백(stripLikeServer)을 뺀 값의 코드 포인트로 센다.
 */
import type {
  AdminInspectionRequestItem,
  InspectionRequestStatus,
  InspectionResult,
  InspectionTargetStatus,
  MemberRef,
} from '../../api/types';
import { stripLikeServer } from '../../lib/strip';
import { codePointLength } from '../bins/binValidation';
import { REQUESTS_MESSAGES } from './requestsMessages';

export const RESULT_REASON_MAX_LENGTH = 500;

/** 허용 전환(백엔드 ALLOWED_TRANSITIONS): 접수 → 검토 중, 검토 중 → 완료·보류. 완료·보류는 마지막 상태다. */
export const ALLOWED_TRANSITIONS: Record<InspectionRequestStatus, readonly InspectionTargetStatus[]> = {
  received: ['reviewing'],
  reviewing: ['done', 'on_hold'],
  done: [],
  on_hold: [],
};

/** 목록 상태 조건 선택지(전체는 따로) */
export const REQUEST_STATUS_OPTIONS: readonly InspectionRequestStatus[] = ['received', 'reviewing', 'done', 'on_hold'];

/** 처리 결과 선택지(상태와 독립 항목) */
export const RESULT_OPTIONS: readonly InspectionResult[] = ['collection_needed', 'site_check_needed', 'on_hold'];

/** 처리 결과·사유가 필요한 상태(완료·보류) */
export function needsResult(status: InspectionTargetStatus): boolean {
  return status === 'done' || status === 'on_hold';
}

export function isFinishedStatus(status: InspectionRequestStatus): boolean {
  return ALLOWED_TRANSITIONS[status].length === 0;
}

export type ReasonCheck = { ok: true; value: string } | { ok: false; error: string };

/** 처리 사유: 앞뒤 공백 제거 후 1~500자 */
export function checkResultReason(raw: string): ReasonCheck {
  const value = stripLikeServer(raw);
  if (value === '') return { ok: false, error: REQUESTS_MESSAGES.reasonRequired };
  if (codePointLength(value) > RESULT_REASON_MAX_LENGTH) {
    return { ok: false, error: `처리 사유는 ${RESULT_REASON_MAX_LENGTH}자 이하로 입력해 주세요.` };
  }
  return { ok: true, value };
}

/** 회원 표시: '표시 이름 (아이디)' */
export function memberLabel(member: MemberRef): string {
  return `${member.display_name} (${member.login_id})`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 409 본문 current가 목록 행 모양인지(화면이 쓰는 상태·처리자만 확인한다) */
export function conflictCurrentOf(value: unknown): Pick<AdminInspectionRequestItem, 'status' | 'processed_by'> | null {
  if (!isRecord(value)) return null;
  if (!REQUEST_STATUS_OPTIONS.includes(value.status as InspectionRequestStatus)) return null;
  const processedBy = value.processed_by;
  if (processedBy !== null && !(isRecord(processedBy) && typeof processedBy.login_id === 'string' && typeof processedBy.display_name === 'string')) {
    return null;
  }
  return {
    status: value.status as InspectionRequestStatus,
    processed_by: processedBy as MemberRef | null,
  };
}
