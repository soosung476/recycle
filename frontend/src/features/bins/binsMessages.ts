/** 수거함 목록·상세·점검 요청 안내 문구(명세 4절·7.4·7.5·8절, S4) */
export const BINS_MESSAGES = {
  listTitle: '수거함',
  detailTitle: '수거함 상세',
  listLoading: '수거함 목록을 불러오는 중입니다',
  detailLoading: '수거함 정보를 불러오는 중입니다',
  notFound: '수거함을 찾을 수 없습니다.',
  backToList: '목록으로',
  goToList: '수거함 목록으로 이동',
  unknownStatus: '마지막 수거 이후 측정이 없어 상태를 확인할 수 없습니다.',
  tabRecommendedDescription:
    '경보 기준을 넘은 수거함만 보여 줍니다. 초과 폭이 큰 순으로, 초과 폭이 같으면 적재율이 높은 순으로 정렬합니다(정렬 고정).',
  tabAllDescription:
    '상태를 확인한 수거함(초과·정상)을 보여 줍니다. 열 머리글을 눌러 정렬하고, 정렬하지 않으면 수거함 ID 순입니다.',
  tabUnknownDescription:
    '마지막 수거 이후 측정이 없어 적재율과 초과 여부를 확인할 수 없는 수거함입니다. 0이나 정상으로 바꾸지 않고 따로 보여 줍니다.',
  openRequest: '처리 중',
  openRequestNotice: '이 수거함에는 처리 중인 점검 요청이 있어 새 요청을 받을 수 없습니다.',
  requestCreated: '점검 요청을 등록했습니다.',
  requestRetry: '점검 요청을 등록하지 못했습니다. 잠시 후 다시 시도해 주세요.',
  myRequestsEmpty: '등록한 점검 요청이 없습니다.',
  adminOpenRequest: '처리 중인 점검 요청 있음',
  adminNoOpenRequest: '처리 중인 점검 요청 없음',
  unsavedReason: '작성한 사유(등록되지 않음)',
} as const;
