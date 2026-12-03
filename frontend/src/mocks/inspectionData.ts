/**
 * 점검 요청 목 시드(S4). 목 서버(db.ts)는 이 값을 복사해 메모리에서 바꾼다.
 * - mock-ir-0001: 금촌2동(담당 구역) 수거함 B002에 다른 사용자의 처리 중(검토 중) 요청이 있다.
 *   이 수거함은 새 요청을 받지 않고, 목록 행에 '처리 중'이 보인다.
 * - mock-ir-0002·0003: mock-user01의 지난 요청 2건(운정1동 B009). 완료·보류라 처리 중이 아니다.
 */
import type { InspectionRequest } from '../api/types';

export interface MockInspectionRequest extends InspectionRequest {
  /** 요청한 계정 id(본인 요청만 보여 준다) */
  owner_id: string;
}

/** 목 계정 목록에 없는 다른 사용자 */
export const OTHER_REQUESTER_ID = 'mock-user-0901';
/** mock-user01 */
const USER01_ID = 'mock-user-0002';

export const mockInspectionSeeds: readonly MockInspectionRequest[] = [
  {
    request_id: 'mock-ir-0001',
    owner_id: OTHER_REQUESTER_ID,
    bin_id: 'B002',
    reason: '수거함 투입구가 막혀 있습니다.',
    status: 'reviewing',
    result: null,
    result_reason: null,
    created_at: '2026-11-30 10:15:00',
    processed_at: null,
  },
  {
    request_id: 'mock-ir-0002',
    owner_id: USER01_ID,
    bin_id: 'B009',
    reason: '수거함 주변에 넘친 종이팩이 쌓여 있습니다.',
    status: 'done',
    result: 'collection_needed',
    result_reason: '현장 확인 결과 적재량이 많아 수거 일정에 넣었습니다.',
    created_at: '2026-11-28 15:20:00',
    processed_at: '2026-11-29 09:10:00',
  },
  {
    request_id: 'mock-ir-0003',
    owner_id: USER01_ID,
    bin_id: 'B009',
    reason: '센서 값이 실제 적재량과 달라 보입니다.',
    status: 'on_hold',
    result: 'on_hold',
    result_reason: '센서 점검 일정이 잡혀 있어 그때까지 보류합니다.',
    created_at: '2026-11-29 14:05:00',
    processed_at: '2026-11-30 11:00:00',
  },
];
