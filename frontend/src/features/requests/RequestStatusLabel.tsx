import type { InspectionRequestStatus } from '../../api/types';
import { INSPECTION_STATUS_LABELS } from '../bins/binLabels';

/**
 * 요청 상태 표시: 글자와 색을 함께 쓴다(사용자 '내 점검 요청'과 같은 `request-status` 모양).
 * 처리 중(접수·검토 중)은 경고색, 완료는 연한 초록 바탕 + 초록 점, 보류는 보조색이다.
 */
export function RequestStatusLabel({ status }: { status: InspectionRequestStatus }) {
  return (
    <span className={`request-status request-status--${status}`} data-status={status}>
      {INSPECTION_STATUS_LABELS[status]}
    </span>
  );
}
