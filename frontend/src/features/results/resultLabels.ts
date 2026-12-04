import type { FileFormat, ResultBatchState, ResultType } from '../../api/types';
import type { StatusTone } from '../../components/StatusBadge';

/** 결과 종류 순서(묶음 칸·현재 파일 순서) */
export const RESULT_TYPES: readonly ResultType[] = ['bin_latest', 'bin_hourly'];

/** 결과 종류 이름 */
export const RESULT_TYPE_LABELS: Record<ResultType, string> = {
  bin_latest: '최신 상태',
  bin_hourly: '시간대 집계',
};

/** 결과 파일 헤더(명세 2절, 이 순서). 미리보기 표의 열 순서로 쓴다. */
export const RESULT_HEADERS: Record<ResultType, readonly string[]> = {
  bin_latest: [
    'period_start',
    'period_end',
    'zone_id',
    'zone_name',
    'bin_id',
    'bin_name',
    'bin_type',
    'measured_at',
    'last_collected_at',
    'fill_pct',
    'threshold_pct',
    'is_over_threshold',
  ],
  bin_hourly: [
    'period_start',
    'period_end',
    'zone_id',
    'zone_name',
    'bin_id',
    'bin_name',
    'hour_start',
    'measurement_count',
    'over_count',
    'avg_fill_pct',
  ],
};

/** 미확인 수거함에서 비어 있을 수 있는 최신 상태 열. null이면 '미확인'으로 보인다(0으로 바꾸지 않음). */
export const UNKNOWN_COLUMNS: ReadonlySet<string> = new Set(['fill_pct', 'is_over_threshold', 'measured_at']);

export const FILE_FORMAT_LABELS: Record<FileFormat, string> = {
  xlsx: 'XLSX',
  csv: 'CSV',
};

export const BATCH_STATE_LABELS: Record<ResultBatchState, { tone: StatusTone; label: string }> = {
  pending: { tone: 'normal', label: '대기 중' },
  applied: { tone: 'normal', label: '반영됨' },
  cancelled: { tone: 'unknown', label: '취소됨' },
  expired: { tone: 'unknown', label: '만료됨' },
  superseded: { tone: 'warning', label: '밀려남(더 최근 묶음이 반영됨)' },
};

/** 값이 없음(빈칸 대신) */
export const NONE = '-';
/** 미확인 값(0이나 정상으로 바꾸지 않음) */
export const UNKNOWN = '미확인';

/** 오류 표에 보이는 오류 수 상한(서버가 처음 100건만 준다) */
export const SHOWN_ERROR_LIMIT = 100;

export const RESULTS_MESSAGES = {
  title: '전처리 결과 관리',
  loading: '전처리 결과 관리 화면을 불러오는 중',
  activeTitle: '현재 결과',
  activeLoading: '현재 결과를 불러오는 중',
  activeEmpty: '반영된 현재 결과가 없습니다.',
  uploadTitle: '결과 올리기·반영',
  noApplyPermission: '결과를 올리고 반영할 권한이 없습니다.',
  batchesTitle: '내 대기 묶음',
  batchesLoading: '대기 묶음을 불러오는 중',
  batchesEmpty: '대기 중인 묶음이 없습니다.',
  batchLoading: '묶음을 불러오는 중',
  batchNotFound: '묶음이 만료되었거나 없습니다. 대기 묶음 목록을 다시 불러왔습니다.',
  slotEmpty: '아직 올리지 않음',
  sameAsActive: '현재 결과와 같은 내용(반영하면 집계 행 재사용)',
  errorsTruncated: '처음 100건만 표시, 전체는 오류 행 CSV',
  uploading: '파일을 올리고 검사하는 중입니다…',
  rateLimited: (seconds: number) => `${seconds}초 뒤에 새 묶음을 올릴 수 있습니다.`,
  rateLimitedGeneric: '업로드 요청이 너무 잦습니다. 잠시 뒤에 새 묶음을 올릴 수 있습니다.',
  pinRequired: '출력 Pin을 입력하세요.',
  pinTooLong: '출력 Pin은 100자 이하로 입력하세요.',
  fileRequired: '파일을 선택하세요.',
  applied: '반영했습니다.',
  alreadyApplied: '이미 반영된 내용입니다(파일 정보만 바뀜).',
  superseded: '더 최근에 올린 묶음이 이미 반영되어 현재 결과를 바꾸지 않았습니다.',
  concurrentUpdate: '다른 반영과 겹쳐 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.',
  cancelled: '묶음을 취소했습니다.',
  rowsTitle: '반영된 결과 행',
  rowsEmpty: '반영된 현재 결과가 없어 조회할 행이 없습니다.',
  latestTitle: '최신 상태 행',
  hourlyTitle: '시간대 집계 행',
  rowsLoading: '결과 행을 불러오는 중',
  rowsNone: '조건에 맞는 행이 없습니다.',
  checkConditions: '조회 조건을 확인해 주세요.',
  downloadForbidden: '오류 행 CSV를 내려받을 권한이 없습니다.',
  downloadNotFound: '오류 행 CSV를 찾을 수 없습니다. 묶음이 만료되었을 수 있습니다.',
  downloadFailed: '오류 행 CSV를 내려받지 못했습니다. 잠시 후 다시 시도해 주세요.',
} as const;

/** 반영할 수 없는 이유: 빈 칸 종류 또는 오류가 있는 종류 */
export function notReadyReason(missing: readonly ResultType[], invalid: readonly ResultType[]): string {
  const parts: string[] = [];
  if (missing.length > 0) {
    parts.push(`아직 올리지 않은 종류: ${missing.map((type) => RESULT_TYPE_LABELS[type]).join('·')}`);
  }
  if (invalid.length > 0) {
    parts.push(`오류가 있는 종류: ${invalid.map((type) => RESULT_TYPE_LABELS[type]).join('·')}`);
  }
  return parts.length > 0 ? `반영할 수 없습니다(${parts.join(', ')}).` : '반영할 수 없는 묶음입니다.';
}

/** 오류 행 CSV 파일명(응답에 Content-Disposition이 없을 때, 서버와 같은 규칙) */
export function errorCsvFileName(resultType: ResultType, uploadId: string): string {
  return `${resultType}_errors_${uploadId}.csv`;
}
