import type { RawKind } from '../../api/types';

export const RAW_DATA_MESSAGES = {
  title: '별도 데이터 관리',
  loading: '별도 데이터 관리 화면을 불러오는 중입니다.',
  intro: '콘솔 명령으로 로컬 DB에 적재한 원본 CSV를 파일별로 조회합니다. 화면에서 원본을 등록·수정·삭제하지 않습니다.',
  tabsLabel: '원본 파일',
  fileInfoTitle: '파일 정보',
  fileInfoLoading: '파일 정보를 불러오는 중입니다.',
  notLoaded: '적재 전',
  notLoadedNotice: '원본을 아직 적재하지 않았습니다. 콘솔 적재 명령(readMe의 샘플 CSV 적재)으로 적재하세요.',
  loadsSummary: '적재 기록',
  loadsEmpty: '적재 기록이 없습니다.',
  conditionsTitle: '조회 조건',
  resultsTitle: '조회 결과',
  resultsLoading: '원본 행을 불러오는 중입니다.',
  resultsEmpty: '조건에 맞는 원본 행이 없습니다.',
  checkConditions: '조회 조건을 확인하세요.',
  forbidden: '이 원본을 조회할 권한이 없습니다.',
  search: '조회',
  reset: '조건 초기화',
} as const;

/** 파일 탭 이름 */
export const RAW_KIND_LABELS: Record<RawKind, string> = {
  master: 'master.csv(수거함 기준)',
  measurements: 'measurements.csv(측정)',
  collections: 'collections.csv(수거)',
};

/** 검색 결과의 서버 고정 정렬 설명 */
export const RAW_SORT_NOTES: Record<RawKind, string> = {
  master: '수거함 ID(bin_id) 오름차순으로 정렬합니다.',
  measurements: '측정 시각(measured_at) 최신순, 같으면 측정 ID(measurement_id) 오름차순으로 정렬합니다.',
  collections: '수거 시각(collected_at) 최신순, 같으면 수거 ID(collection_id) 오름차순으로 정렬합니다.',
};

/** files 응답을 받기 전에 쓰는 CSV 헤더(백엔드 constants와 같은 순서) */
export const RAW_FALLBACK_HEADERS: Record<RawKind, readonly string[]> = {
  master: ['bin_id', 'bin_name', 'zone_id', 'zone_name', 'bin_type', 'threshold_pct'],
  measurements: ['measurement_id', 'bin_id', 'measured_at', 'fill_pct'],
  collections: ['collection_id', 'bin_id', 'collected_at'],
};

/** 출처 열(CSV 헤더 열 뒤) */
export const RAW_SOURCE_COLUMNS = [
  { key: 'file_name', label: '출처 파일명' },
  { key: 'source_row', label: '출처 행 번호' },
  { key: 'loaded_at', label: '적재 시각' },
] as const;

/** 쿼리 `file` 값 → 파일 종류(없거나 모르는 값은 master) */
export function resolveRawKind(value: string | null): RawKind {
  return value === 'measurements' || value === 'collections' ? value : 'master';
}
