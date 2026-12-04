/** 조치 요청 관리 화면 문구(S9) */
export const REQUESTS_MESSAGES = {
  listTitle: '조치 요청 관리',
  listLoading: '조치 요청 목록을 불러오는 중입니다',
  detailTitle: '조치 요청 상세',
  detailLoading: '조치 요청을 불러오는 중입니다',
  sortNote: '요청 시각이 최신인 요청부터 보여 줍니다(정렬 고정).',
  emptyList: '조건에 맞는 조치 요청이 없습니다.',
  checkConditions: '조회 조건을 확인해 주세요.',
  backToList: '목록으로',
  notFound: '요청을 찾을 수 없습니다.',
  goToList: '조치 요청 목록 보기',
  latestEmpty: '반영된 결과에 이 수거함 행이 없습니다.',
  unknownValue: '미확인',
  historyEmpty: '이력이 없습니다.',
  noStatusPermission: '상태를 바꿀 권한이 없습니다.',
  finished: '처리가 끝난 요청입니다.',
  changed: '상태를 바꿨습니다.',
  versionConflict: '다른 관리자가 먼저 바꿨습니다.',
  forbidden: '권한이 바뀌어 상태를 바꾸지 못했습니다. 권한을 다시 확인했습니다.',
  concurrentUpdate: '다른 변경과 겹쳐 처리하지 못했습니다. 다시 시도해 주세요.',
  unsavedReason: '작성한 처리 사유(저장되지 않음)',
  resultRequired: '처리 결과를 선택해 주세요.',
  reasonRequired: '처리 사유를 입력해 주세요.',
} as const;

/** 허용되지 않는 전환(409 INSPECTION_INVALID_TRANSITION) 안내 */
export function invalidTransitionMessage(statusLabel: string): string {
  return `현재 상태(${statusLabel})에서는 그 상태로 바꿀 수 없습니다.`;
}

/** 되돌릴 수 없는 상태(완료·보류, 둘 다 받침 없음)로 바꾸기 전 확인 문구 */
export function irreversibleMessage(statusLabel: string): string {
  return `${statusLabel}로 바꾸면 되돌릴 수 없습니다.`;
}
