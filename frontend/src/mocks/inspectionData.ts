/**
 * 점검 요청 목 시드(S4·S9). 목 서버(db.ts)는 이 값을 복사해 메모리에서 바꾼다. 사용자 점검 요청(S4)과 관리자
 * 조치 요청 관리(S9) API가 같은 저장소를 쓴다.
 * - mock-ir-0001: 금촌2동(mock-user01 담당 구역) 수거함 B002에 목록에 없는 다른 사용자의 처리 중(검토 중) 요청이 있다.
 *   이 수거함은 새 요청을 받지 않고, 목록 행에 '처리 중'이 보인다.
 * - mock-ir-0002·0003: mock-user01의 지난 요청 2건(운정1동 B009). 완료·보류라 처리 중이 아니다.
 * - mock-ir-0004: 미확인 수거함 B090(파주중앙도서관, 가장 최근 반영 기간 2026-11-29에서 미확인)에 mock-member01의
 *   접수 요청이 있다(관리자 화면의 접수 → 검토 중 확인용).
 *
 * 요청마다 version(1부터, 상태 변경마다 1씩)과 이력(등록 CREATE + 상태 변경 STATUS_CHANGE)을 둔다.
 */
import type {
  InspectionAction,
  InspectionRequest,
  InspectionRequestStatus,
  InspectionResult,
} from '../api/types';

export interface MockInspectionRequest extends InspectionRequest {
  /** 요청한 계정 id(본인 요청만 보여 준다) */
  owner_id: string;
  /** 요청 당시 수거함의 구역 */
  zone_id: string;
  /** 동시 수정 검사용 버전(1부터) */
  version: number;
  updated_at: string;
  /** 마지막으로 상태를 바꾼 관리자 계정 id(처리 전 null) */
  processed_by: string | null;
}

/** 요청 이력 한 건(작업자는 계정 id로 두고, 응답할 때 표시 정보로 바꾼다) */
export interface MockInspectionHistorySeed {
  request_id: string;
  action: InspectionAction;
  from_status: InspectionRequestStatus | null;
  to_status: InspectionRequestStatus;
  result: InspectionResult | null;
  reason: string | null;
  version: number;
  actor_id: string;
  created_at: string;
}

/** 목 계정 목록에 없는 다른 사용자 */
export const OTHER_REQUESTER_ID = 'mock-user-0901';

/** 계정 목록에 없는 회원의 표시 정보(요청자·작업자 표시용, 백엔드는 삭제된 회원도 값을 그대로 준다) */
export const mockOutsideMembers: Readonly<Record<string, { login_id: string; display_name: string }>> = {
  [OTHER_REQUESTER_ID]: { login_id: 'mock-other01', display_name: '목업 다른 사용자' },
};

/** mock-user01 */
const USER01_ID = 'mock-user-0002';
/** mock-member01 */
const MEMBER01_ID = 'mock-user-0101';
/** mock-superadmin */
const SUPER_ADMIN_ID = 'mock-user-0001';
/** mock-admin01 */
const ADMIN01_ID = 'mock-user-0004';

export const mockInspectionSeeds: readonly MockInspectionRequest[] = [
  {
    request_id: 'mock-ir-0001',
    owner_id: OTHER_REQUESTER_ID,
    bin_id: 'B002',
    zone_id: 'PZ001',
    reason: '수거함 투입구가 막혀 있습니다.',
    status: 'reviewing',
    result: null,
    result_reason: null,
    created_at: '2026-11-30 10:15:00',
    processed_at: '2026-11-30 13:00:00',
    version: 2,
    updated_at: '2026-11-30 13:00:00',
    processed_by: ADMIN01_ID,
  },
  {
    request_id: 'mock-ir-0002',
    owner_id: USER01_ID,
    bin_id: 'B009',
    zone_id: 'PZ002',
    reason: '수거함 주변에 넘친 종이팩이 쌓여 있습니다.',
    status: 'done',
    result: 'collection_needed',
    result_reason: '현장 확인 결과 적재량이 많아 수거 일정에 넣었습니다.',
    created_at: '2026-11-28 15:20:00',
    processed_at: '2026-11-29 09:10:00',
    version: 3,
    updated_at: '2026-11-29 09:10:00',
    processed_by: SUPER_ADMIN_ID,
  },
  {
    request_id: 'mock-ir-0003',
    owner_id: USER01_ID,
    bin_id: 'B009',
    zone_id: 'PZ002',
    reason: '센서 값이 실제 적재량과 달라 보입니다.',
    status: 'on_hold',
    result: 'on_hold',
    result_reason: '센서 점검 일정이 잡혀 있어 그때까지 보류합니다.',
    created_at: '2026-11-29 14:05:00',
    processed_at: '2026-11-30 11:00:00',
    version: 3,
    updated_at: '2026-11-30 11:00:00',
    processed_by: ADMIN01_ID,
  },
  {
    request_id: 'mock-ir-0004',
    owner_id: MEMBER01_ID,
    bin_id: 'B090',
    zone_id: 'PZ012',
    reason: '수거함 뚜껑이 열린 채로 있습니다.',
    status: 'received',
    result: null,
    result_reason: null,
    created_at: '2026-11-30 16:40:00',
    processed_at: null,
    version: 1,
    updated_at: '2026-11-30 16:40:00',
    processed_by: null,
  },
];

/** 시드 요청의 이력(오래된 순). 요청의 마지막 이력 version이 요청 version과 같다. */
export const mockInspectionHistorySeeds: readonly MockInspectionHistorySeed[] = [
  {
    request_id: 'mock-ir-0002',
    action: 'CREATE',
    from_status: null,
    to_status: 'received',
    result: null,
    reason: '수거함 주변에 넘친 종이팩이 쌓여 있습니다.',
    version: 1,
    actor_id: USER01_ID,
    created_at: '2026-11-28 15:20:00',
  },
  {
    request_id: 'mock-ir-0002',
    action: 'STATUS_CHANGE',
    from_status: 'received',
    to_status: 'reviewing',
    result: null,
    reason: null,
    version: 2,
    actor_id: SUPER_ADMIN_ID,
    created_at: '2026-11-28 17:00:00',
  },
  {
    request_id: 'mock-ir-0002',
    action: 'STATUS_CHANGE',
    from_status: 'reviewing',
    to_status: 'done',
    result: 'collection_needed',
    reason: '현장 확인 결과 적재량이 많아 수거 일정에 넣었습니다.',
    version: 3,
    actor_id: SUPER_ADMIN_ID,
    created_at: '2026-11-29 09:10:00',
  },
  {
    request_id: 'mock-ir-0003',
    action: 'CREATE',
    from_status: null,
    to_status: 'received',
    result: null,
    reason: '센서 값이 실제 적재량과 달라 보입니다.',
    version: 1,
    actor_id: USER01_ID,
    created_at: '2026-11-29 14:05:00',
  },
  {
    request_id: 'mock-ir-0003',
    action: 'STATUS_CHANGE',
    from_status: 'received',
    to_status: 'reviewing',
    result: null,
    reason: null,
    version: 2,
    actor_id: ADMIN01_ID,
    created_at: '2026-11-29 16:30:00',
  },
  {
    request_id: 'mock-ir-0003',
    action: 'STATUS_CHANGE',
    from_status: 'reviewing',
    to_status: 'on_hold',
    result: 'on_hold',
    reason: '센서 점검 일정이 잡혀 있어 그때까지 보류합니다.',
    version: 3,
    actor_id: ADMIN01_ID,
    created_at: '2026-11-30 11:00:00',
  },
  {
    request_id: 'mock-ir-0001',
    action: 'CREATE',
    from_status: null,
    to_status: 'received',
    result: null,
    reason: '수거함 투입구가 막혀 있습니다.',
    version: 1,
    actor_id: OTHER_REQUESTER_ID,
    created_at: '2026-11-30 10:15:00',
  },
  {
    request_id: 'mock-ir-0001',
    action: 'STATUS_CHANGE',
    from_status: 'received',
    to_status: 'reviewing',
    result: null,
    reason: null,
    version: 2,
    actor_id: ADMIN01_ID,
    created_at: '2026-11-30 13:00:00',
  },
  {
    request_id: 'mock-ir-0004',
    action: 'CREATE',
    from_status: null,
    to_status: 'received',
    result: null,
    reason: '수거함 뚜껑이 열린 채로 있습니다.',
    version: 1,
    actor_id: MEMBER01_ID,
    created_at: '2026-11-30 16:40:00',
  },
];
