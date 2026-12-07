/**
 * 수거함 상태·점검 요청 상태·처리 결과 라벨(S4). 화면은 색만으로 구분하지 않도록 이 글자를 함께 보인다.
 * - 수거함 상태: 초과(경고색), 정상(연한 초록 바탕 + 초록 기호), 미확인(보조색)
 * - 요청 상태: 접수·검토 중·완료·보류. 처리 중은 접수·검토 중이다.
 * - 처리 결과(상태와 별도 항목, R4): 수거 필요·현장 확인 필요·보류 중
 */
import type { InspectionRequestStatus, InspectionResult } from '../../api/types';
import type { StatusTone } from '../../components/StatusBadge';

export type BinStatus = 'over' | 'normal' | 'unknown';

export const BIN_STATUS_LABELS: Record<BinStatus, string> = {
  over: '초과',
  normal: '정상',
  unknown: '미확인',
};

export const BIN_STATUS_TONES: Record<BinStatus, StatusTone> = {
  over: 'warning',
  normal: 'normal',
  unknown: 'unknown',
};

/** is_over_threshold(1 초과, 0 정상, null 미확인)를 화면 상태로 바꾼다. */
export function binStatusOf(isOverThreshold: 0 | 1 | null): BinStatus {
  if (isOverThreshold === null) return 'unknown';
  return isOverThreshold === 1 ? 'over' : 'normal';
}

export const INSPECTION_STATUS_LABELS: Record<InspectionRequestStatus, string> = {
  received: '접수',
  reviewing: '검토 중',
  done: '완료',
  on_hold: '보류',
};

export const INSPECTION_RESULT_LABELS: Record<InspectionResult, string> = {
  collection_needed: '수거 필요',
  site_check_needed: '현장 확인 필요',
  on_hold: '보류 중',
};

/** 처리 중(새 요청을 받지 않는) 상태인지(R6) */
export function isOpenInspectionStatus(status: InspectionRequestStatus): boolean {
  return status === 'received' || status === 'reviewing';
}
