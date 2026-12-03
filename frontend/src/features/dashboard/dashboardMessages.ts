/** 대시보드 안내 문구(명세 4절·8절, R-12·R-13) */
export const DASHBOARD_MESSAGES = {
  loading: '대시보드를 불러오는 중입니다',
  noZones: '담당 구역이 없습니다',
  noResults: '반영된 결과가 없습니다',
  noData: '조건에 맞는 데이터가 없습니다',
  staleLoadFailed: '데이터를 불러오지 못했습니다. 마지막으로 불러온 값을 그대로 보여 줍니다.',
  chartLoadedAt: '이 차트를 마지막으로 불러온 시각',
  checkConditions: '조회 조건을 확인한 뒤 다시 조회해 주세요.',
  dateRequired: '시작 날짜를 입력해 주세요.',
  dateInvalid: '올바른 날짜를 입력해 주세요.',
  comparePrompt: '비교할 기간 시작 시각을 고르세요.',
  compareSamePeriod: '선택 기간과 다른 기간을 고르세요.',
  autoRefresh: '1분마다 자동으로 새로 고칩니다.',
  refresh: '지금 새로 고침',
  refreshing: '새로 고치는 중…',
  noObservation: '관측 없음',
} as const;
