/**
 * 별도 데이터 관리 목 저장소(S8). 백엔드 `app/raw_data`(readMe '별도 데이터 관리·구역·담당 구역')의
 * 파일 목록·파일별 검색 규칙을 흉내 낸다. 권한(관리자 3역할 + admin_raw_data read)은 핸들러가 본다.
 *
 * - master: 기존 목 수거함(`mockBins`)과 같은 값. 측정·수거: 결정적으로 만든 행(페이지 이동을 확인할 만큼).
 * - 각 행은 출처(입력 파일명·입력 행 번호·적재 시각)를 가진다. 적재 기록은 파일마다 최신순.
 * - 필터: ID·코드·분류는 정확히 일치(대소문자 구분), 이름은 부분 일치(대소문자 무시, `%`·`_`는 글자 그대로),
 *   수치는 최소·최대 포함, 시각은 `시작 <= 값 < 종료`(한쪽만 주면 그쪽만), 모두 AND.
 *   문자열은 앞뒤 공백을 지우고 빈 값은 조건 없음.
 * - 오류: 시각 형식 400 INVALID_DATETIME(field), 시작 >= 종료 400 INVALID_RANGE(field 종료 쪽),
 *   최소 > 최대 400 INVALID_NUMBER_RANGE(field 최대 쪽), 알 수 없는 필드·형식·길이·page·size는 400 VALIDATION_ERROR.
 */
import type {
  ApiErrorBody,
  PageResponse,
  RawBinItem,
  RawCollectionItem,
  RawDataFile,
  RawDataFilesResponse,
  RawDataLoadItem,
  RawKind,
  RawMeasurementItem,
} from '../api/types';
import { characterLength } from '../features/account/validation';
import { formatKst, parseKst } from '../lib/kst';
import { stripLikeServer } from '../lib/strip';
import { mockBins } from './dashboardData';

export type MockRawOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; body: ApiErrorBody };

/** 백엔드 constants의 문자열 길이 상한 */
export const RAW_ID_MAX = 50;
export const RAW_NAME_MAX = 100;
export const RAW_TYPE_MAX = 50;
const MAX_PAGE = 100_000;
const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 20;

export const RAW_TABLES: Record<RawKind, string> = {
  master: 'raw_bins',
  measurements: 'raw_bin_measurements',
  collections: 'raw_bin_collections',
};

export const RAW_HEADERS: Record<RawKind, readonly string[]> = {
  master: ['bin_id', 'bin_name', 'zone_id', 'zone_name', 'bin_type', 'threshold_pct'],
  measurements: ['measurement_id', 'bin_id', 'measured_at', 'fill_pct'],
  collections: ['collection_id', 'bin_id', 'collected_at'],
};

const KINDS: readonly RawKind[] = ['master', 'measurements', 'collections'];

/* ───── 시드 ───── */

interface LoadSeed extends RawDataLoadItem {
  kind: RawKind;
}

/** 적재 기록 시드(적재 순서). 화면에는 파일마다 최신순으로 준다. */
const LOAD_SEEDS: readonly LoadSeed[] = [
  { kind: 'master', id: 'mock-raw-load-0001', file_name: 'master.csv', loaded_at: '2026-12-01 09:00:00', total_rows: 112, inserted: 112, duplicates: 0, conflicts: 0, errors: 0 },
  { kind: 'measurements', id: 'mock-raw-load-0002', file_name: 'measurements.csv', loaded_at: '2026-12-01 09:05:00', total_rows: 47, inserted: 45, duplicates: 1, conflicts: 0, errors: 1 },
  { kind: 'collections', id: 'mock-raw-load-0003', file_name: 'collections.csv', loaded_at: '2026-12-01 09:10:00', total_rows: 22, inserted: 22, duplicates: 0, conflicts: 0, errors: 0 },
  { kind: 'collections', id: 'mock-raw-load-0004', file_name: 'collections_update.csv', loaded_at: '2026-12-03 14:00:00', total_rows: 4, inserted: 3, duplicates: 0, conflicts: 1, errors: 0 },
  { kind: 'master', id: 'mock-raw-load-0005', file_name: 'master_update.csv', loaded_at: '2026-12-04 08:30:00', total_rows: 11, inserted: 8, duplicates: 1, conflicts: 1, errors: 1 },
];

/** master 첫 적재가 넣은 수거함 수(B001~B112). 나머지(B113~B120)는 갱신 파일로 넣었다. */
const MASTER_FIRST_LOAD_COUNT = 112;
export const MOCK_MEASUREMENT_COUNT = 45;
const MEASUREMENT_BIN_COUNT = 15;
export const MOCK_COLLECTION_COUNT = 25;
const COLLECTION_FIRST_LOAD_COUNT = 22;
const COLLECTION_BIN_COUNT = 12;
const MINUTE_MS = 60 * 1000;

function loadOf(id: string): LoadSeed {
  const load = LOAD_SEEDS.find((item) => item.id === id);
  if (!load) throw new Error(`없는 적재 기록: ${id}`);
  return load;
}

function binIdOf(index: number): string {
  return `B${String(index + 1).padStart(3, '0')}`;
}

function buildBins(): RawBinItem[] {
  const first = loadOf('mock-raw-load-0001');
  const update = loadOf('mock-raw-load-0005');
  return mockBins.map((bin, index) => {
    const fromFirst = index < MASTER_FIRST_LOAD_COUNT;
    const load = fromFirst ? first : update;
    return {
      bin_id: bin.bin_id,
      bin_name: bin.bin_name,
      zone_id: bin.zone_id,
      zone_name: bin.zone_name,
      bin_type: bin.bin_type,
      threshold_pct: bin.threshold_pct,
      file_name: load.file_name,
      source_row: (fromFirst ? index : index - MASTER_FIRST_LOAD_COUNT) + 2,
      loaded_at: load.loaded_at,
    };
  });
}

/**
 * 측정 45행(ME000001~): 수거함 B001~B015를 돌아가며, 측정 시각은 23가지(같은 시각이 있어 ID 순 정렬을 확인한다).
 * 적재율은 소수 둘째 자리까지의 결정적인 값.
 */
function buildMeasurements(): RawMeasurementItem[] {
  const load = loadOf('mock-raw-load-0002');
  const base = parseKst('2026-11-30 08:00:00') ?? 0;
  return Array.from({ length: MOCK_MEASUREMENT_COUNT }, (_unused, index) => ({
    measurement_id: `ME${String(index + 1).padStart(6, '0')}`,
    bin_id: binIdOf(index % MEASUREMENT_BIN_COUNT),
    measured_at: formatKst(base - (index % 23) * 53 * MINUTE_MS),
    fill_pct: ((index + 1) * 3719 % 10000) / 100,
    file_name: load.file_name,
    source_row: index + 2,
    loaded_at: load.loaded_at,
  }));
}

/** 수거 25행(CO000001~): 첫 적재 22행 + 갱신 3행. 수거 시각은 13가지(같은 시각이 있다). */
function buildCollections(): RawCollectionItem[] {
  const first = loadOf('mock-raw-load-0003');
  const update = loadOf('mock-raw-load-0004');
  const base = parseKst('2026-11-29 18:00:00') ?? 0;
  return Array.from({ length: MOCK_COLLECTION_COUNT }, (_unused, index) => {
    const fromFirst = index < COLLECTION_FIRST_LOAD_COUNT;
    const load = fromFirst ? first : update;
    return {
      collection_id: `CO${String(index + 1).padStart(6, '0')}`,
      bin_id: binIdOf(index % COLLECTION_BIN_COUNT),
      collected_at: formatKst(base - (index % 13) * 97 * MINUTE_MS),
      file_name: load.file_name,
      source_row: (fromFirst ? index : index - COLLECTION_FIRST_LOAD_COUNT) + 2,
      loaded_at: load.loaded_at,
    };
  });
}

/* ───── 요청 검사 ───── */

type FieldKind = 'datetime' | 'id' | 'name' | 'type' | 'number';

const STRING_MAX: Record<'id' | 'name' | 'type', number> = { id: RAW_ID_MAX, name: RAW_NAME_MAX, type: RAW_TYPE_MAX };

/** 요청 필드(백엔드 모델 정의 순서) */
const SEARCH_FIELDS: Record<RawKind, Readonly<Record<string, FieldKind>>> = {
  master: {
    loaded_from: 'datetime',
    loaded_to: 'datetime',
    bin_id: 'id',
    bin_name: 'name',
    zone_id: 'id',
    zone_name: 'name',
    bin_type: 'type',
    threshold_min: 'number',
    threshold_max: 'number',
  },
  measurements: {
    measured_from: 'datetime',
    measured_to: 'datetime',
    measurement_id: 'id',
    bin_id: 'id',
    fill_min: 'number',
    fill_max: 'number',
  },
  collections: {
    collected_from: 'datetime',
    collected_to: 'datetime',
    collection_id: 'id',
    bin_id: 'id',
  },
};

/** 기간(시작·종료 필드, 대상 열)과 수치 범위(최소·최대 필드, 대상 열) */
const PERIODS: Record<RawKind, { from: string; to: string; column: string }> = {
  master: { from: 'loaded_from', to: 'loaded_to', column: 'loaded_at' },
  measurements: { from: 'measured_from', to: 'measured_to', column: 'measured_at' },
  collections: { from: 'collected_from', to: 'collected_to', column: 'collected_at' },
};

const NUMBER_RANGES: Record<RawKind, { min: string; max: string; column: string } | null> = {
  master: { min: 'threshold_min', max: 'threshold_max', column: 'threshold_pct' },
  measurements: { min: 'fill_min', max: 'fill_max', column: 'fill_pct' },
  collections: null,
};

type Conditions = Record<string, string | number | null>;

function ok<T>(data: T): MockRawOutcome<T> {
  return { ok: true, data };
}

function fail<T>(status: number, body: ApiErrorBody): MockRawOutcome<T> {
  return { ok: false, status, body };
}

function validationError<T>(field: string, message: string): MockRawOutcome<T> {
  return fail(400, { code: 'VALIDATION_ERROR', message, field });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pageNumber(value: unknown, fallback: number, max: number): number | null {
  if (value === undefined) return fallback;
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max ? value : null;
}

function readValue(field: string, kind: FieldKind, value: unknown): MockRawOutcome<string | number | null> {
  if (value === undefined || value === null) return ok(null);
  if (kind === 'datetime') {
    if (typeof value === 'string' && parseKst(value) !== null) return ok(value);
    return fail(400, { code: 'INVALID_DATETIME', message: 'YYYY-MM-DD HH:mm:ss 형식으로 입력하세요.', field });
  }
  if (kind === 'number') {
    if (typeof value === 'number' && Number.isFinite(value)) return ok(value);
    return validationError(field, '유한한 수를 입력하세요.');
  }
  if (typeof value !== 'string') return validationError(field, '문자열을 입력하세요.');
  const max = STRING_MAX[kind];
  if (characterLength(value) > max) return validationError(field, `${max}자 이하로 입력하세요.`);
  return ok(stripLikeServer(value) || null);
}

/** 본문 검사: page·size → 필드(정의 순서) → 알 수 없는 필드 → 기간 → 수치 범위(백엔드 검증 순서) */
function readSearch(kind: RawKind, body: unknown): MockRawOutcome<{ conditions: Conditions; page: number; size: number }> {
  if (!isRecord(body)) return validationError('body', '올바른 값을 입력하세요.');
  const page = pageNumber(body.page, 1, MAX_PAGE);
  if (page === null) return validationError('page', `1 이상 ${MAX_PAGE} 이하의 정수를 입력하세요.`);
  const size = pageNumber(body.size, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
  if (size === null) return validationError('size', `1 이상 ${MAX_PAGE_SIZE} 이하의 정수를 입력하세요.`);
  const fields = SEARCH_FIELDS[kind];
  const conditions: Conditions = {};
  for (const [field, fieldKind] of Object.entries(fields)) {
    const read = readValue(field, fieldKind, body[field]);
    if (!read.ok) return read;
    conditions[field] = read.data;
  }
  const unknownField = Object.keys(body).find((key) => key !== 'page' && key !== 'size' && !(key in fields));
  if (unknownField) return validationError(unknownField, '알 수 없는 항목입니다.');
  const period = PERIODS[kind];
  const from = conditions[period.from];
  const to = conditions[period.to];
  if (typeof from === 'string' && typeof to === 'string' && from >= to) {
    return fail(400, { code: 'INVALID_RANGE', message: '시작 시각은 종료 시각보다 앞서야 합니다.', field: period.to });
  }
  const range = NUMBER_RANGES[kind];
  if (range) {
    const min = conditions[range.min];
    const max = conditions[range.max];
    if (typeof min === 'number' && typeof max === 'number' && min > max) {
      return fail(400, { code: 'INVALID_NUMBER_RANGE', message: '최솟값은 최댓값보다 클 수 없습니다.', field: range.max });
    }
  }
  return ok({ conditions, page, size });
}

/** 대소문자 구분 문자열 비교(utf8mb4_bin처럼 코드 단위 순서) */
function compareBinary(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function matches(kind: RawKind, row: Record<string, unknown>, conditions: Conditions): boolean {
  const fields = SEARCH_FIELDS[kind];
  for (const [field, fieldKind] of Object.entries(fields)) {
    const value = conditions[field];
    if (value === null) continue;
    if (fieldKind === 'id' || fieldKind === 'type') {
      if (row[field] !== value) return false;
    } else if (fieldKind === 'name') {
      const text = String(row[field]).toLowerCase();
      if (!text.includes(String(value).toLowerCase())) return false;
    }
  }
  const period = PERIODS[kind];
  const at = String(row[period.column]);
  const from = conditions[period.from];
  const to = conditions[period.to];
  if (typeof from === 'string' && at < from) return false;
  if (typeof to === 'string' && at >= to) return false;
  const range = NUMBER_RANGES[kind];
  if (range) {
    const number = Number(row[range.column]);
    const min = conditions[range.min];
    const max = conditions[range.max];
    if (typeof min === 'number' && number < min) return false;
    if (typeof max === 'number' && number > max) return false;
  }
  return true;
}

function pageOf<T>(rows: readonly T[], page: number, size: number): PageResponse<T> {
  return { items: rows.slice((page - 1) * size, page * size).map((row) => ({ ...row })), total: rows.length, page, size };
}

function createMockRawData() {
  let bins = buildBins();
  let measurements = buildMeasurements();
  let collections = buildCollections();
  let loads: LoadSeed[] = LOAD_SEEDS.map((load) => ({ ...load }));

  function rowCount(kind: RawKind): number {
    if (kind === 'master') return bins.length;
    return kind === 'measurements' ? measurements.length : collections.length;
  }

  function search<T extends object>(kind: RawKind, rows: readonly T[], body: unknown, compare: (a: T, b: T) => number) {
    const read = readSearch(kind, body);
    if (!read.ok) return read;
    const { conditions, page, size } = read.data;
    const matched = rows.filter((row) => matches(kind, row as Record<string, unknown>, conditions)).sort(compare);
    return ok(pageOf(matched, page, size));
  }

  return {
    reset(): void {
      bins = buildBins();
      measurements = buildMeasurements();
      collections = buildCollections();
      loads = LOAD_SEEDS.map((load) => ({ ...load }));
    },

    /** 테스트용: 한 파일 종류를 적재 전 상태(행·적재 기록 없음)로 만든다. */
    clear(kind: RawKind): void {
      if (kind === 'master') bins = [];
      else if (kind === 'measurements') measurements = [];
      else collections = [];
      loads = loads.filter((load) => load.kind !== kind);
    },

    /** 테스트용: master 행 1개를 더한다(시드에 없는 영문·기호 이름 확인). reset()으로 없어진다. */
    insertBin(item: RawBinItem): void {
      bins = [...bins, { ...item }];
    },

    /** GET /files: master·measurements·collections 순, 적재 기록은 최신순 */
    files(): RawDataFilesResponse {
      const files: RawDataFile[] = KINDS.map((kind) => {
        const own = loads
          .filter((load) => load.kind === kind)
          .sort((a, b) => compareBinary(b.loaded_at, a.loaded_at) || compareBinary(b.id, a.id))
          .map((load) => ({
            id: load.id,
            file_name: load.file_name,
            loaded_at: load.loaded_at,
            total_rows: load.total_rows,
            inserted: load.inserted,
            duplicates: load.duplicates,
            conflicts: load.conflicts,
            errors: load.errors,
          }));
        return {
          kind,
          table: RAW_TABLES[kind],
          headers: [...RAW_HEADERS[kind]],
          row_count: rowCount(kind),
          last_loaded_at: own[0]?.loaded_at ?? null,
          loads: own,
        };
      });
      return { files };
    },

    /** POST /bins/search: bin_id 오름차순 */
    searchBins(body: unknown): MockRawOutcome<PageResponse<RawBinItem>> {
      return search('master', bins, body, (a, b) => compareBinary(a.bin_id, b.bin_id));
    },

    /** POST /measurements/search: measured_at 내림차순, 같으면 measurement_id 오름차순 */
    searchMeasurements(body: unknown): MockRawOutcome<PageResponse<RawMeasurementItem>> {
      return search(
        'measurements',
        measurements,
        body,
        (a, b) => compareBinary(b.measured_at, a.measured_at) || compareBinary(a.measurement_id, b.measurement_id),
      );
    },

    /** POST /collections/search: collected_at 내림차순, 같으면 collection_id 오름차순 */
    searchCollections(body: unknown): MockRawOutcome<PageResponse<RawCollectionItem>> {
      return search(
        'collections',
        collections,
        body,
        (a, b) => compareBinary(b.collected_at, a.collected_at) || compareBinary(a.collection_id, b.collection_id),
      );
    },
  };
}

export const mockRawData = createMockRawData();
