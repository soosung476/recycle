/**
 * 전처리 결과 관리 목 서버(S7). 백엔드 `app/results/{service,apply,current,reader,validation}.py`의 규칙을 흉내 낸다.
 *
 * - 인증·관리자 역할·메뉴 실행권(admin_results read·apply·download) 확인은 handlers.ts가 하고, 여기서는 그 뒤의
 *   검사와 응답을 만든다. 묶음과 업로드는 요청자 본인 것만 다룬다(다른 관리자의 묶음·업로드는 404).
 * - 파일 검사는 단순화했다.
 *   - CSV: 확장자·헤더 순서·빈 파일·기준 기간(모든 행 같은 정시 시작·12시간)·행 수·간단한 행 오류
 *     (필수값 빈칸, 수치 형식·범위, 시각 형식, master에 없는 수거함, 열 개수)를 실제로 검사한다.
 *   - XLSX: 내용을 읽지 않고 파일명 규칙으로 고정 결과를 준다(`XLSX_RULES` 참고).
 * - 정규화 지문: 유효한 업로드의 정규화 행(결과 키 순 정렬, 수치는 같은 표기, 빈값은 null)을 JSON 문자열로 만든 값이다.
 *   같은 내용이면 파일명·형식·행 순서가 달라도 같다.
 * - 시각은 `Date.now()`(KST 문자열)를 쓴다. 테스트는 `vi.setSystemTime`으로 시각을 옮긴다.
 *
 * 시드: 대시보드 목(dashboardData.ts)의 두 기간(11/28·11/29)이 현재 결과로 반영되어 있다.
 */
import type {
  ActiveResultFile,
  ActiveResultsResponse,
  ApiErrorBody,
  ApplyOutcome,
  BinHourlyItem,
  BinLatestItem,
  FileFormat,
  PageResponse,
  ResultApplyResponse,
  ResultBatchListResponse,
  ResultBatchState,
  ResultBatchView,
  ResultType,
  ResultUploadView,
} from '../api/types';
import { characterLength } from '../features/account/validation';
import { RESULT_HEADERS, RESULT_TYPES } from '../features/results/resultLabels';
import { formatKst, parseKst } from '../lib/kst';
import { stripLikeServer } from '../lib/strip';
import { MOCK_PERIOD_HOURS, mockBins, mockResultSets } from './dashboardData';

export type MockResultsOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; body: ApiErrorBody; headers?: Record<string, string> };

const HOUR_MS = 60 * 60 * 1000;
const PERIOD_MS = MOCK_PERIOD_HOURS * HOUR_MS;
/** 묶음 수명(생성 + 24시간) */
export const MOCK_BATCH_TTL_MS = 24 * HOUR_MS;
/** 새 묶음을 만드는 업로드 간격(같은 IP 60초에 1번. 목은 클라이언트가 하나라 전체에 건다) */
export const MOCK_RATE_LIMIT_MS = 60 * 1000;
const PIN_NAME_MAX = 100;
const FILE_NAME_MAX = 255;
const PREVIEW_ROWS = 10;
const ERROR_LIMIT = 100;
const VALUE_MAX = 2000;
const ID_MAX = 50;
const NAME_MAX = 100;
const MAX_PAGE = 100_000;
const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 20;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMBER_PATTERN = /^-?\d+(\.\d+)?$/;
/** UTF-8 BOM(U+FEFF). CSV 앞의 BOM은 지우고, 오류 행 CSV 앞에는 붙인다. */
const UTF8_BOM = String.fromCharCode(0xfeff);

/** 백엔드 ERROR_CATALOG 문구 */
export const RESULT_ERRORS = {
  unsupportedFileType: { code: 'UNSUPPORTED_FILE_TYPE', message: '.xlsx 또는 .csv 파일만 올릴 수 있습니다.' },
  emptyFile: { code: 'EMPTY_FILE', message: '헤더 아래에 데이터 행이 없습니다.' },
  batchNotFound: { code: 'BATCH_NOT_FOUND', message: '업로드 묶음을 찾을 수 없습니다.' },
  rateLimited: { code: 'RATE_LIMITED', message: '업로드 요청이 너무 잦습니다. 잠시 후 다시 시도하세요.' },
  uploadNotFound: { code: 'NOT_FOUND', message: '업로드를 찾을 수 없습니다.' },
} as const;

const REQUIRED = '필수값이 비어 있습니다.';
const DATETIME_FORMAT = 'YYYY-MM-DD HH:mm:ss 문자열 또는 날짜·시간 셀이어야 합니다.';
const NOT_A_NUMBER = '숫자가 아닙니다(천 단위 쉼표·단위 기호·지수 표기는 쓸 수 없음).';
const TOO_MANY_DECIMALS = '소수점 아래 4자리까지만 쓸 수 있습니다.';
const OUT_OF_RANGE = '0~100 범위를 벗어났습니다.';
const UNKNOWN_TRIPLE = 'fill_pct·is_over_threshold·measured_at은 모두 비우거나(미확인) 모두 채워야 합니다.';

/* ───── 내부 모양 ───── */

type NormalizedRow = Record<string, string | null>;

interface MockRowError {
  row: number;
  field: string | null;
  reason: string;
  value: string | null;
}

interface MockUpload {
  upload_id: string;
  /** 업로드 순서(묶음 순서 키. 서버의 (업로드 시각, UUID v7)) */
  seq: number;
  batch_id: string;
  owner_id: string;
  result_type: ResultType;
  pin_name: string;
  file_name: string;
  file_format: FileFormat;
  uploaded_at: string;
  exported_at: string | null;
  row_count: number;
  errors: MockRowError[];
  preview_rows: NormalizedRow[];
  fingerprint: string | null;
  /** 유효한 업로드의 정규화 행(반영할 때 집계 행이 된다) */
  rows: NormalizedRow[];
}

interface MockBatch {
  batch_id: string;
  owner_id: string;
  status: ResultBatchState;
  period_start: string;
  period_end: string;
  created_at: string;
  expires_at_ms: number;
  slots: Record<ResultType, string | null>;
}

interface MockActiveFile extends ActiveResultFile {
  fingerprint: string;
}

interface MockActivePeriod {
  period_start: string;
  period_end: string;
  applied_at: string;
  /** 반영된 묶음의 순서 키 */
  order: number;
  files: Record<ResultType, MockActiveFile>;
  latest: BinLatestItem[];
  hourly: BinHourlyItem[];
}

export interface MockUploadInput {
  ownerId: string;
  /** 없으면(파일 칸이 비었거나 파일이 아님) 400 VALIDATION_ERROR field file */
  file: { name: string; text: string } | null;
  result_type: unknown;
  pin_name: unknown;
  batch_id: unknown;
}

/* ───── 공통 ───── */

function ok<T>(data: T): MockResultsOutcome<T> {
  return { ok: true, data };
}

function fail<T>(status: number, body: ApiErrorBody, headers?: Record<string, string>): MockResultsOutcome<T> {
  return headers ? { ok: false, status, body: { ...body }, headers } : { ok: false, status, body: { ...body } };
}

function validationError<T>(field: string, message: string): MockResultsOutcome<T> {
  return fail(400, { code: 'VALIDATION_ERROR', message, field });
}

function fileError<T>(code: string, message: string): MockResultsOutcome<T> {
  return fail(400, { code, message, field: 'file' });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isResultType(value: unknown): value is ResultType {
  return value === 'bin_latest' || value === 'bin_hourly';
}

const nowMs = () => Date.now();

/** 순서 있는 목 UUID(v7 모양). 앞 조각으로 종류를 나눈다. */
function mockUuid(prefix: string, seq: number): string {
  return `${prefix}-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

/** 같은 값이면 같은 문자열(`80` = `80.0` = `80.00`). 자릿수를 반올림하지 않는다. */
function canonicalNumber(text: string): string {
  return String(Number(text));
}

function truncateValue(value: string | null): string | null {
  if (value === null || value.length <= VALUE_MAX) return value;
  return `${value.slice(0, VALUE_MAX)}…(잘림)`;
}

/* ───── 결과 키·지문 ───── */

const KEY_COLUMNS: Record<ResultType, readonly string[]> = {
  bin_latest: ['bin_id'],
  bin_hourly: ['bin_id', 'hour_start'],
};

function fingerprintOf(resultType: ResultType, rows: readonly NormalizedRow[]): string {
  const headers = RESULT_HEADERS[resultType];
  const order = ['period_start', 'period_end', ...KEY_COLUMNS[resultType]];
  const sortKey = (row: NormalizedRow) => order.map((name) => row[name] ?? '').join('\u0000');
  const sorted = [...rows].sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  return JSON.stringify({ result_type: resultType, rows: sorted.map((row) => headers.map((name) => row[name])) });
}

/** 숫자·null 값 행을 정규화 문자열 행으로 바꾼다(시드·XLSX 고정 결과). */
function normalizeTyped(row: object, resultType: ResultType): NormalizedRow {
  const record = row as Record<string, unknown>;
  const normalized: NormalizedRow = {};
  for (const name of RESULT_HEADERS[resultType]) {
    const value = record[name];
    normalized[name] = value === null || value === undefined ? null : String(value);
  }
  return normalized;
}

function toLatestItem(row: NormalizedRow): BinLatestItem {
  const num = (name: string) => (row[name] === null ? null : Number(row[name]));
  return {
    period_start: row.period_start ?? '',
    period_end: row.period_end ?? '',
    zone_id: row.zone_id ?? '',
    zone_name: row.zone_name ?? '',
    bin_id: row.bin_id ?? '',
    bin_name: row.bin_name ?? '',
    bin_type: row.bin_type ?? '',
    measured_at: row.measured_at,
    last_collected_at: row.last_collected_at,
    fill_pct: num('fill_pct'),
    threshold_pct: Number(row.threshold_pct),
    is_over_threshold: num('is_over_threshold'),
  };
}

function toHourlyItem(row: NormalizedRow): BinHourlyItem {
  return {
    period_start: row.period_start ?? '',
    period_end: row.period_end ?? '',
    zone_id: row.zone_id ?? '',
    zone_name: row.zone_name ?? '',
    bin_id: row.bin_id ?? '',
    bin_name: row.bin_name ?? '',
    hour_start: row.hour_start ?? '',
    measurement_count: Number(row.measurement_count),
    over_count: Number(row.over_count),
    avg_fill_pct: Number(row.avg_fill_pct),
  };
}

/* ───── 파일 읽기 ───── */

interface DataRow {
  line: number;
  cells: string[];
  /** 열 개수가 헤더와 다르면 그 개수 */
  width: number | null;
}

interface ParsedFile {
  file_format: FileFormat;
  rows: DataRow[];
  exported_at: string | null;
}

/** 따옴표를 지원하는 단순 CSV 파서. 줄마다 시작 행 번호(헤더 1행)를 남긴다. */
function parseCsv(text: string): { line: number; values: string[] }[] {
  const records: { line: number; values: string[] }[] = [];
  let values: string[] = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let recordLine = 1;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        if (char === '\n') line += 1;
        cell += char;
      }
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === ',') {
      values.push(cell);
      cell = '';
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      values.push(cell);
      records.push({ line: recordLine, values });
      values = [];
      cell = '';
      line += 1;
      recordLine = line;
    } else cell += char;
  }
  if (cell !== '' || values.length > 0) {
    values.push(cell);
    records.push({ line: recordLine, values });
  }
  return records;
}

function readCsv(text: string, resultType: ResultType): MockResultsOutcome<ParsedFile> {
  const records = parseCsv(text.startsWith(UTF8_BOM) ? text.slice(1) : text);
  const headers = RESULT_HEADERS[resultType];
  const header = (records[0]?.values ?? []).map((value) => value.trim());
  if (header.join(',') !== headers.join(',')) {
    return fileError(
      'INVALID_HEADER',
      `첫 행 헤더가 ${resultType} 결과 헤더와 다릅니다. 필요한 헤더(이 순서): ${headers.join(',')}`,
    );
  }
  const rows: DataRow[] = [];
  for (const record of records.slice(1)) {
    if (record.values.every((value) => value.trim() === '')) continue;
    const cells = [...record.values.slice(0, headers.length)];
    while (cells.length < headers.length) cells.push('');
    rows.push({ line: record.line, cells, width: record.values.length === headers.length ? null : record.values.length });
  }
  if (rows.length === 0) return fileError(RESULT_ERRORS.emptyFile.code, RESULT_ERRORS.emptyFile.message);
  return ok({ file_format: 'csv', rows, exported_at: null });
}

/* ───── XLSX 파일명 규칙 ───── */

/**
 * XLSX는 내용을 읽지 않고 파일명(대소문자 무시)으로 고정 결과를 준다.
 * - `bad_header`: 400 INVALID_HEADER
 * - `empty`: 400 EMPTY_FILE
 * - 다른 결과 종류의 이름(`bin_latest`를 bin_hourly로 올림 등): 400 INVALID_HEADER
 * - `2026-11-29`: 11/29 기간, 그 밖에는 11/28 기간(SYNCBOX 샘플과 같은 기간)의 유효한 결과.
 *   행은 대시보드 목(dashboardData.ts)의 그 기간 행이라 시드 현재 결과와 지문이 같다(same_as_active true).
 * - `error`: 위 기간·행에 행 오류 120건(행마다 fill_pct 또는 avg_fill_pct 1건, 첫 값은 `=1+1`)을 더한다.
 */
export const XLSX_EXPORTED_AT = '2026-11-30 08:10:00';
export const XLSX_ERROR_COUNT = 120;

interface FixedResult {
  period_start: string;
  period_end: string;
  normalized: NormalizedRow[];
  errors: MockRowError[];
  exported_at: string | null;
}

function xlsxResult(fileName: string, resultType: ResultType): MockResultsOutcome<FixedResult> {
  const name = fileName.toLowerCase();
  const headers = RESULT_HEADERS[resultType];
  const otherType = resultType === 'bin_latest' ? 'bin_hourly' : 'bin_latest';
  if (name.includes('bad_header') || name.includes(otherType)) {
    return fileError(
      'INVALID_HEADER',
      `첫 행 헤더가 ${resultType} 결과 헤더와 다릅니다. 필요한 헤더(이 순서): ${headers.join(',')}`,
    );
  }
  if (name.includes('empty')) return fileError(RESULT_ERRORS.emptyFile.code, RESULT_ERRORS.emptyFile.message);
  const periodStart = name.includes('2026-11-29') ? '2026-11-29 00:00:00' : '2026-11-28 00:00:00';
  const set = mockResultSets.find((item) => item.period_start === periodStart);
  if (!set) throw new Error(`목 결과 기간이 없습니다: ${periodStart}`);
  const typed = resultType === 'bin_latest' ? set.latest : set.hourly;
  const normalized = typed.map((row) => normalizeTyped(row, resultType));
  const errors: MockRowError[] = [];
  if (name.includes('error')) {
    const field = resultType === 'bin_latest' ? 'fill_pct' : 'avg_fill_pct';
    for (let index = 0; index < XLSX_ERROR_COUNT; index += 1) {
      errors.push({ row: index + 2, field, reason: OUT_OF_RANGE, value: index === 0 ? '=1+1' : String(101 + index) });
    }
  }
  return ok({
    period_start: set.period_start,
    period_end: set.period_end,
    normalized,
    errors,
    exported_at: XLSX_EXPORTED_AT,
  });
}

/* ───── 기간·행 검사(CSV) ───── */

function periodError<T>(row: number, field: string, message: string): MockResultsOutcome<T> {
  return fail(400, { code: 'INVALID_PERIOD', message, field, row });
}

function readPeriod(rows: readonly DataRow[]): MockResultsOutcome<{ start: string; end: string; row: number }> {
  let first: { start: string; end: string; row: number } | null = null;
  for (const row of rows) {
    const values: Record<'period_start' | 'period_end', string> = {
      period_start: row.cells[0].trim(),
      period_end: row.cells[1].trim(),
    };
    for (const field of ['period_start', 'period_end'] as const) {
      if (values[field] === '') return periodError(row.line, field, `${field} 값이 비어 있습니다.`);
      if (parseKst(values[field]) === null) return periodError(row.line, field, `${field}는 ${DATETIME_FORMAT}`);
    }
    if (first === null) {
      first = { start: values.period_start, end: values.period_end, row: row.line };
      if (!first.start.endsWith(':00:00')) {
        return periodError(row.line, 'period_start', 'period_start는 정시(분·초 0)여야 합니다.');
      }
      if ((parseKst(first.end) ?? 0) - (parseKst(first.start) ?? 0) !== PERIOD_MS) {
        return periodError(row.line, 'period_end', 'period_end는 period_start + 12시간이어야 합니다.');
      }
      continue;
    }
    for (const field of ['period_start', 'period_end'] as const) {
      const expected = field === 'period_start' ? first.start : first.end;
      if (values[field] !== expected) {
        return periodError(
          row.line,
          field,
          `${field}가 ${first.row}행(${expected})과 다릅니다. 한 파일에는 기준 기간 하나만 둘 수 있습니다.`,
        );
      }
    }
  }
  if (!first) throw new Error('데이터 행이 없습니다.');
  return ok(first);
}

const binMaster = new Map(mockBins.map((bin) => [bin.bin_id, bin.zone_id]));

/** 한 행을 검사해 정규화 값과 오류를 모은다. */
function checkRow(
  resultType: ResultType,
  row: DataRow,
  period: { start: string; end: string },
): { values: NormalizedRow; errors: MockRowError[] } {
  const headers = RESULT_HEADERS[resultType];
  const raw: Record<string, string> = {};
  headers.forEach((name, index) => {
    raw[name] = row.cells[index].trim();
  });
  const values: NormalizedRow = {};
  for (const name of headers) values[name] = raw[name] === '' ? null : raw[name];
  const errors: MockRowError[] = [];
  const failAt = (field: string | null, reason: string, value: string | null = field ? values[field] : null) =>
    errors.push({ row: row.line, field, reason, value: truncateValue(value) });

  if (row.width !== null) {
    failAt(null, `열 개수가 헤더와 다릅니다(헤더 ${headers.length}개, 이 행 ${row.width}개).`, row.cells.join(','));
    return { values, errors };
  }

  const text = (name: string, max: number, required = true) => {
    if (values[name] === null) {
      if (required) failAt(name, REQUIRED);
      return;
    }
    if (characterLength(values[name] ?? '') > max) failAt(name, `${max}자 이하여야 합니다.`);
  };
  const number = (name: string, options: { required: boolean; range?: [number, number]; integer?: boolean }) => {
    const value = values[name];
    if (value === null) {
      if (options.required) failAt(name, REQUIRED);
      return null;
    }
    if (!NUMBER_PATTERN.test(value)) {
      failAt(name, NOT_A_NUMBER);
      return null;
    }
    if ((value.split('.')[1] ?? '').replace(/0+$/, '').length > 4) {
      failAt(name, TOO_MANY_DECIMALS);
      return null;
    }
    const parsed = Number(value);
    if (options.integer && (!Number.isInteger(parsed) || parsed < 0)) {
      failAt(name, '0 이상 정수여야 합니다.');
      return null;
    }
    if (options.range && (parsed < options.range[0] || parsed > options.range[1])) {
      failAt(name, OUT_OF_RANGE);
      return null;
    }
    values[name] = canonicalNumber(value);
    return parsed;
  };
  const datetime = (name: string, required: boolean) => {
    const value = values[name];
    if (value === null) {
      if (required) failAt(name, REQUIRED);
      return null;
    }
    const parsed = parseKst(value);
    if (parsed === null) {
      failAt(name, DATETIME_FORMAT);
      return null;
    }
    return parsed;
  };

  text('zone_id', ID_MAX);
  text('zone_name', NAME_MAX);
  text('bin_id', ID_MAX);
  text('bin_name', NAME_MAX);
  const binId = values.bin_id;
  if (binId !== null && characterLength(binId) <= ID_MAX) {
    const zoneOfBin = binMaster.get(binId);
    if (zoneOfBin === undefined) failAt('bin_id', '기준(master)에 없는 수거함입니다.');
    else if (values.zone_id !== null && values.zone_id !== zoneOfBin) {
      failAt('zone_id', `수거함 ${binId}의 기준 구역(${zoneOfBin})과 다릅니다.`);
    }
  }
  const periodEndMs = parseKst(period.end) ?? 0;
  const periodStartMs = parseKst(period.start) ?? 0;

  if (resultType === 'bin_latest') {
    text('bin_type', ID_MAX);
    const measured = datetime('measured_at', false);
    const collected = datetime('last_collected_at', false);
    for (const [name, value] of [
      ['measured_at', measured],
      ['last_collected_at', collected],
    ] as const) {
      if (value !== null && value >= periodEndMs) failAt(name, 'period_end보다 앞선 시각이어야 합니다.');
    }
    const fill = number('fill_pct', { required: false, range: [0, 100] });
    const threshold = number('threshold_pct', { required: true, range: [0, 100] });
    const over = number('is_over_threshold', { required: false });
    if (over !== null && over !== 0 && over !== 1) failAt('is_over_threshold', '0 또는 1이어야 합니다.');
    const filled = [raw.fill_pct, raw.is_over_threshold, raw.measured_at].filter((value) => value !== '').length;
    if (filled !== 0 && filled !== 3) failAt('fill_pct', UNKNOWN_TRIPLE);
    if (fill !== null && threshold !== null && (over === 0 || over === 1)) {
      const expected = fill > threshold ? 1 : 0;
      if (over !== expected) {
        failAt('is_over_threshold', `fill_pct > threshold_pct이면 1, 아니면 0이어야 합니다(기대 값 ${expected}).`);
      }
    }
    if (measured !== null && collected !== null && measured <= collected) {
      failAt('measured_at', 'last_collected_at보다 늦은 시각이어야 합니다.');
    }
  } else {
    const hour = datetime('hour_start', true);
    if (hour !== null) {
      if (!(values.hour_start ?? '').endsWith(':00:00')) failAt('hour_start', '정시(분·초 0)여야 합니다.');
      else if (hour < periodStartMs || hour >= periodEndMs) {
        failAt('hour_start', 'period_start 이상 period_end 미만이어야 합니다.');
      }
    }
    const measurements = number('measurement_count', { required: true, integer: true });
    const overs = number('over_count', { required: true, integer: true });
    if (measurements !== null && overs !== null && overs > measurements) {
      failAt('over_count', 'measurement_count 이하여야 합니다.');
    }
    number('avg_fill_pct', { required: true, range: [0, 100] });
  }
  const order = new Map(headers.map((name, index) => [name, index]));
  errors.sort((a, b) => (order.get(a.field ?? '') ?? -1) - (order.get(b.field ?? '') ?? -1));
  return { values, errors };
}

/** 파일을 읽고 기간·행을 검사한다. 파일 수준·기간 오류는 400 */
function checkFile(
  file: { name: string; text: string },
  fileFormat: FileFormat,
  resultType: ResultType,
): MockResultsOutcome<FixedResult> {
  if (fileFormat === 'xlsx') return xlsxResult(file.name, resultType);
  const parsed = readCsv(file.text, resultType);
  if (!parsed.ok) return parsed;
  const period = readPeriod(parsed.data.rows);
  if (!period.ok) return period;
  const errors: MockRowError[] = [];
  const normalized: NormalizedRow[] = [];
  for (const row of parsed.data.rows) {
    const checked = checkRow(resultType, row, period.data);
    errors.push(...checked.errors);
    normalized.push(checked.values);
  }
  return ok({
    period_start: period.data.start,
    period_end: period.data.end,
    normalized,
    errors,
    exported_at: null,
  });
}

/* ───── 저장소 ───── */

function buildSeedPeriods(): MockActivePeriod[] {
  return mockResultSets.map((set) => {
    const files = {} as Record<ResultType, MockActiveFile>;
    for (const resultType of RESULT_TYPES) {
      const typed = resultType === 'bin_latest' ? set.latest : set.hourly;
      const normalized = typed.map((row) => normalizeTyped(row, resultType));
      files[resultType] = {
        result_type: resultType,
        pin_name: resultType === 'bin_latest' ? 'latest-pin' : 'hourly-pin',
        file_name: `${resultType}.xlsx`,
        file_format: 'xlsx',
        uploaded_at: set.uploaded_at,
        row_count: typed.length,
        fingerprint: fingerprintOf(resultType, normalized),
      };
    }
    return {
      period_start: set.period_start,
      period_end: set.period_end,
      applied_at: set.uploaded_at,
      order: 0,
      files,
      latest: set.latest.map((row) => ({ ...row })),
      hourly: set.hourly.map((row) => ({ ...row })),
    };
  });
}

function pageOf(body: unknown): MockResultsOutcome<{ page: number; size: number }> {
  const record = isRecord(body) ? body : {};
  const page = record.page ?? 1;
  const size = record.size ?? DEFAULT_PAGE_SIZE;
  if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > MAX_PAGE) {
    return validationError('page', '올바른 값을 입력하세요.');
  }
  if (typeof size !== 'number' || !Number.isInteger(size) || size < 1 || size > MAX_PAGE_SIZE) {
    return validationError('size', '올바른 값을 입력하세요.');
  }
  return ok({ page, size });
}

const SEARCH_FIELDS = ['period_start', 'zone_id', 'bin_id', 'page', 'size'];

function createMockResults() {
  let batches: MockBatch[] = [];
  let uploads: MockUpload[] = [];
  let active: MockActivePeriod[] = buildSeedPeriods();
  let seq = 0;
  let lastNewBatchAtMs: number | null = null;
  let rateLimitEnabled = true;

  const uploadById = (id: string | null) => (id ? (uploads.find((item) => item.upload_id === id) ?? null) : null);

  function isOpen(batch: MockBatch | undefined, ownerId: string): batch is MockBatch {
    return !!batch && batch.owner_id === ownerId && batch.status === 'pending' && batch.expires_at_ms > nowMs();
  }

  function isVisible(batch: MockBatch | undefined, ownerId: string): batch is MockBatch {
    return !!batch && batch.owner_id === ownerId && batch.status !== 'expired' && batch.expires_at_ms > nowMs();
  }

  function activeOf(periodStart: string): MockActivePeriod | undefined {
    return active.find((period) => period.period_start === periodStart);
  }

  function uploadView(upload: MockUpload, periodStart: string): ResultUploadView {
    const valid = upload.errors.length === 0;
    const current = activeOf(periodStart)?.files[upload.result_type];
    return {
      upload_id: upload.upload_id,
      result_type: upload.result_type,
      pin_name: upload.pin_name,
      file_name: upload.file_name,
      file_format: upload.file_format,
      uploaded_at: upload.uploaded_at,
      exported_at: upload.exported_at,
      row_count: upload.row_count,
      valid,
      error_count: upload.errors.length,
      errors: upload.errors.slice(0, ERROR_LIMIT).map(({ row, field, reason }) => ({ row, field, reason })),
      preview_rows: upload.preview_rows.map((row) => ({ ...row })),
      same_as_active: valid && upload.fingerprint !== null && current ? upload.fingerprint === current.fingerprint : null,
    };
  }

  function batchView(batch: MockBatch): ResultBatchView {
    const latest = uploadById(batch.slots.bin_latest);
    const hourly = uploadById(batch.slots.bin_hourly);
    const missing = RESULT_TYPES.filter((type) => batch.slots[type] === null);
    const ready =
      batch.status === 'pending' &&
      missing.length === 0 &&
      RESULT_TYPES.every((type) => (uploadById(batch.slots[type])?.errors.length ?? 1) === 0);
    return {
      batch_id: batch.batch_id,
      status: batch.status,
      period_start: batch.period_start,
      period_end: batch.period_end,
      created_at: batch.created_at,
      expires_at: formatKst(batch.expires_at_ms),
      ready,
      missing,
      files: {
        bin_latest: latest ? uploadView(latest, batch.period_start) : null,
        bin_hourly: hourly ? uploadView(hourly, batch.period_start) : null,
      },
    };
  }

  function periodMismatch<T>(batch: MockBatch, start: string, end: string): MockResultsOutcome<T> | null {
    if (batch.period_start === start && batch.period_end === end) return null;
    return fail(400, {
      code: 'PERIOD_MISMATCH',
      message: `파일의 기준 기간(${start} ~ ${end})이 묶음의 기간(${batch.period_start} ~ ${batch.period_end})과 다릅니다. 같은 기간의 파일을 올리세요.`,
      field: batch.period_start !== start ? 'period_start' : 'period_end',
      row: 2,
    });
  }

  return {
    reset(): void {
      batches = [];
      uploads = [];
      active = buildSeedPeriods();
      seq = 0;
      lastNewBatchAtMs = null;
      rateLimitEnabled = true;
    },

    /** 새 묶음 업로드 60초 제한(기본 켬). 테스트에서 끈다(서버 `UPLOAD_RATE_LIMIT_ENABLED=false`). */
    setRateLimitEnabled(enabled: boolean): void {
      rateLimitEnabled = enabled;
    },

    /** POST /uploads */
    upload(input: MockUploadInput): MockResultsOutcome<ResultBatchView> {
      if (!input.file) return validationError('file', '파일을 선택하세요.');
      if (!isResultType(input.result_type)) return validationError('result_type', '올바른 결과 종류를 선택하세요.');
      const resultType = input.result_type;
      const pinName = typeof input.pin_name === 'string' ? stripLikeServer(input.pin_name) : '';
      if (pinName === '') return validationError('pin_name', '출력 Pin을 입력하세요.');
      if (characterLength(pinName) > PIN_NAME_MAX) {
        return validationError('pin_name', `출력 Pin은 ${PIN_NAME_MAX}자 이하여야 합니다.`);
      }
      const rawBatchId = input.batch_id === null || input.batch_id === undefined || input.batch_id === '' ? null : input.batch_id;
      if (rawBatchId !== null && (typeof rawBatchId !== 'string' || !UUID_PATTERN.test(rawBatchId))) {
        return validationError('batch_id', '올바른 묶음 ID가 아닙니다.');
      }
      const batchId = rawBatchId as string | null;

      const fileName = stripLikeServer(input.file.name.split(/[\\/]/).pop() ?? '');
      if (fileName === '') return validationError('file', '파일을 선택하세요.');
      if (characterLength(fileName) > FILE_NAME_MAX) {
        return validationError('file', `파일 이름은 ${FILE_NAME_MAX}자 이하여야 합니다.`);
      }
      const extension = fileName.toLowerCase().split('.').pop();
      if (!fileName.includes('.') || (extension !== 'xlsx' && extension !== 'csv')) {
        return fileError(RESULT_ERRORS.unsupportedFileType.code, RESULT_ERRORS.unsupportedFileType.message);
      }
      const fileFormat: FileFormat = extension;

      let target: MockBatch | null = null;
      const now = nowMs();
      if (batchId !== null) {
        const found = batches.find((batch) => batch.batch_id === batchId);
        if (!isOpen(found, input.ownerId)) return fail(404, RESULT_ERRORS.batchNotFound);
        target = found;
      } else if (rateLimitEnabled && lastNewBatchAtMs !== null && now - lastNewBatchAtMs < MOCK_RATE_LIMIT_MS) {
        const wait = Math.max(1, Math.ceil((lastNewBatchAtMs + MOCK_RATE_LIMIT_MS - now) / 1000));
        return fail(429, RESULT_ERRORS.rateLimited, { 'Retry-After': String(wait) });
      }

      const checked = checkFile(input.file, fileFormat, resultType);
      if (!checked.ok) return checked;
      const result = checked.data;
      if (target) {
        const mismatch = periodMismatch<ResultBatchView>(target, result.period_start, result.period_end);
        if (mismatch) return mismatch;
      } else {
        seq += 1;
        target = {
          batch_id: mockUuid('0193b000', seq),
          owner_id: input.ownerId,
          status: 'pending',
          period_start: result.period_start,
          period_end: result.period_end,
          created_at: formatKst(now),
          expires_at_ms: now + MOCK_BATCH_TTL_MS,
          slots: { bin_latest: null, bin_hourly: null },
        };
        batches = [...batches, target];
        lastNewBatchAtMs = now;
      }

      seq += 1;
      const upload: MockUpload = {
        upload_id: mockUuid('0193a000', seq),
        seq,
        batch_id: target.batch_id,
        owner_id: input.ownerId,
        result_type: resultType,
        pin_name: pinName,
        file_name: fileName,
        file_format: fileFormat,
        uploaded_at: formatKst(now),
        exported_at: result.exported_at,
        row_count: result.normalized.length,
        errors: result.errors,
        preview_rows: result.normalized.slice(0, PREVIEW_ROWS),
        fingerprint: result.errors.length === 0 ? fingerprintOf(resultType, result.normalized) : null,
        rows: result.normalized,
      };
      uploads = [...uploads, upload];
      // 같은 종류 칸이 이미 있으면 교체한다(이전 업로드는 REPLACED).
      target.slots = { ...target.slots, [resultType]: upload.upload_id };
      return ok(batchView(target));
    },

    /** GET /batches: 본인의 만료 전 대기 묶음(생성 최신순) */
    listBatches(ownerId: string): ResultBatchListResponse {
      const open = batches.filter((batch) => isOpen(batch, ownerId)).reverse();
      return { batches: open.map(batchView) };
    },

    /** GET /batches/{id} */
    getBatch(ownerId: string, batchId: string): MockResultsOutcome<ResultBatchView> {
      const batch = batches.find((item) => item.batch_id === batchId);
      return isVisible(batch, ownerId) ? ok(batchView(batch)) : fail(404, RESULT_ERRORS.batchNotFound);
    },

    /** POST /batches/{id}/cancel */
    cancel(ownerId: string, batchId: string): MockResultsOutcome<ResultBatchView> {
      const batch = batches.find((item) => item.batch_id === batchId);
      if (!isOpen(batch, ownerId)) return fail(404, RESULT_ERRORS.batchNotFound);
      batch.status = 'cancelled';
      return ok(batchView(batch));
    },

    /** POST /batches/{id}/apply */
    apply(ownerId: string, batchId: string): MockResultsOutcome<ResultApplyResponse> {
      const batch = batches.find((item) => item.batch_id === batchId);
      if (!isOpen(batch, ownerId)) return fail(404, RESULT_ERRORS.batchNotFound);
      const slots = RESULT_TYPES.map((type) => uploadById(batch.slots[type]));
      const missing = RESULT_TYPES.filter((_type, index) => slots[index] === null);
      const invalid = RESULT_TYPES.filter((_type, index) => (slots[index]?.errors.length ?? 0) > 0);
      if (missing.length > 0 || invalid.length > 0) {
        const parts = [
          ...(missing.length > 0 ? [`빈 칸: ${missing.join(', ')}`] : []),
          ...(invalid.length > 0 ? [`오류가 있는 결과 종류: ${invalid.join(', ')}`] : []),
        ];
        return fail(400, {
          code: 'BATCH_NOT_READY',
          message: `묶음을 반영할 수 없습니다(${parts.join('; ')}). 두 결과 파일을 모두 올리고 오류를 고친 뒤 다시 반영하세요.`,
        });
      }
      const [latest, hourly] = slots as [MockUpload, MockUpload];
      const order = Math.max(latest.seq, hourly.seq);
      const current = activeOf(batch.period_start);
      if (current && current.order > order) {
        batch.status = 'superseded';
        return ok({ outcome: 'superseded', batch: batchView(batch), files: [] });
      }
      const reused: Record<ResultType, boolean> = {
        bin_latest: current?.files.bin_latest.fingerprint === latest.fingerprint,
        bin_hourly: current?.files.bin_hourly.fingerprint === hourly.fingerprint,
      };
      const activeFile = (upload: MockUpload): MockActiveFile => ({
        result_type: upload.result_type,
        pin_name: upload.pin_name,
        file_name: upload.file_name,
        file_format: upload.file_format,
        uploaded_at: upload.uploaded_at,
        row_count: upload.row_count,
        fingerprint: upload.fingerprint ?? '',
      });
      const next: MockActivePeriod = {
        period_start: batch.period_start,
        period_end: batch.period_end,
        applied_at: formatKst(nowMs()),
        order,
        files: { bin_latest: activeFile(latest), bin_hourly: activeFile(hourly) },
        latest: reused.bin_latest && current ? current.latest : latest.rows.map(toLatestItem),
        hourly: reused.bin_hourly && current ? current.hourly : hourly.rows.map(toHourlyItem),
      };
      active = [...active.filter((period) => period.period_start !== batch.period_start), next];
      batch.status = 'applied';
      const outcome: ApplyOutcome = reused.bin_latest && reused.bin_hourly ? 'already_applied' : 'applied';
      return ok({
        outcome,
        batch: batchView(batch),
        files: RESULT_TYPES.map((type) => ({ result_type: type, reused: reused[type] })),
      });
    },

    /** GET /active: 현재 결과(기간 시작 최신순) */
    activeResults(): ActiveResultsResponse {
      const periods = [...active].sort((a, b) => b.period_start.localeCompare(a.period_start));
      return {
        periods: periods.map((period) => {
          const files: ActiveResultFile[] = RESULT_TYPES.map((type) => {
            const file = period.files[type];
            return {
              result_type: file.result_type,
              pin_name: file.pin_name,
              file_name: file.file_name,
              file_format: file.file_format,
              uploaded_at: file.uploaded_at,
              row_count: file.row_count,
            };
          });
          return {
            period_start: period.period_start,
            period_end: period.period_end,
            applied_at: period.applied_at,
            uploaded_at: files.map((file) => file.uploaded_at).sort().at(-1) ?? period.applied_at,
            files,
          };
        }),
      };
    },

    /** POST /bin-latest/search·/bin-hourly/search */
    searchRows<T extends 'bin_latest' | 'bin_hourly'>(
      resultType: T,
      body: unknown,
    ): MockResultsOutcome<PageResponse<T extends 'bin_latest' ? BinLatestItem : BinHourlyItem>> {
      if (!isRecord(body)) return validationError('body', '올바른 값을 입력하세요.');
      const unknownField = Object.keys(body).find((key) => !SEARCH_FIELDS.includes(key));
      if (unknownField) return validationError(unknownField, '알 수 없는 항목입니다.');
      const periodStart = body.period_start;
      if (typeof periodStart !== 'string' || parseKst(periodStart) === null) {
        return fail(400, { code: 'INVALID_DATETIME', message: 'YYYY-MM-DD HH:mm:ss 형식으로 입력하세요.', field: 'period_start' });
      }
      if (!periodStart.endsWith(':00:00')) return validationError('period_start', 'period_start는 정시(분·초 0)여야 합니다.');
      const exact: Record<'zone_id' | 'bin_id', string | null> = { zone_id: null, bin_id: null };
      for (const key of ['zone_id', 'bin_id'] as const) {
        const value = body[key];
        if (value === undefined || value === null) continue;
        if (typeof value !== 'string') return validationError(key, '올바른 값을 입력하세요.');
        if (characterLength(value) > ID_MAX) return validationError(key, `${ID_MAX}자 이하로 입력하세요.`);
        exact[key] = stripLikeServer(value) || null;
      }
      const paging = pageOf(body);
      if (!paging.ok) return paging;
      const { page, size } = paging.data;
      const period = activeOf(periodStart);
      const rows: (BinLatestItem | BinHourlyItem)[] = period ? (resultType === 'bin_latest' ? period.latest : period.hourly) : [];
      const matched = rows
        .filter((row) => (exact.zone_id === null || row.zone_id === exact.zone_id) && (exact.bin_id === null || row.bin_id === exact.bin_id))
        .sort(
          (a, b) =>
            a.zone_id.localeCompare(b.zone_id) ||
            a.bin_id.localeCompare(b.bin_id) ||
            ('hour_start' in a && 'hour_start' in b ? a.hour_start.localeCompare(b.hour_start) : 0),
        );
      const items = matched.slice((page - 1) * size, page * size).map((row) => ({ ...row }));
      return ok({ items, total: matched.length, page, size } as PageResponse<
        T extends 'bin_latest' ? BinLatestItem : BinHourlyItem
      >);
    },

    /** GET /uploads/{id}/errors.csv: UTF-8 BOM, CRLF, `row,field,reason,value`, 모든 오류(파일 행 순서) */
    errorCsv(ownerId: string, uploadId: string): MockResultsOutcome<{ fileName: string; content: string }> {
      const upload = uploads.find((item) => item.upload_id === uploadId);
      if (!upload || upload.owner_id !== ownerId) return fail(404, RESULT_ERRORS.uploadNotFound);
      const lines = [['row', 'field', 'reason', 'value']];
      for (const error of upload.errors) {
        lines.push([String(error.row), csvCell(error.field), csvCell(error.reason), csvCell(error.value)]);
      }
      return ok({
        fileName: `${upload.result_type}_errors_${upload.upload_id}.csv`,
        content: `${UTF8_BOM}${lines.map((cells) => cells.map(quoteCsv).join(',')).join('\r\n')}\r\n`,
      });
    },
  };
}

/** Excel 수식 주입 방지: `=`·`+`·`-`·`@`·탭·CR로 시작하면 앞에 `'`를 붙인다. */
function csvCell(value: string | null): string {
  if (value === null) return '';
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/** Python csv.writer(기본 QUOTE_MINIMAL)처럼 쉼표·따옴표·줄바꿈이 있으면 따옴표로 감싼다. */
function quoteCsv(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export const mockResults = createMockResults();
