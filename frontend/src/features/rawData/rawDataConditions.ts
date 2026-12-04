/**
 * 별도 데이터 관리 조회 조건(S8 R-4): 파일 종류마다 입력란 정의, 입력값 → 검색 본문 변환과 화면 검사.
 * 입력란 이름은 서버 요청 필드와 같다(서버 `field` 오류를 그 입력란에 붙인다).
 */
import dayjs from 'dayjs';
import type {
  PageSize,
  RawBinSearchRequest,
  RawCollectionSearchRequest,
  RawKind,
  RawMeasurementSearchRequest,
} from '../../api/types';
import type { FieldErrors } from '../../components/form/formErrors';
// customParseFormat·utc 플러그인을 켠다.
import '../../lib/kst';
import { stripLikeServer } from '../../lib/strip';

/** 백엔드 `app/raw_data/constants.py`의 문자열 길이 상한 */
export const RAW_ID_MAX_LENGTH = 50;
export const RAW_NAME_MAX_LENGTH = 100;
export const RAW_TYPE_MAX_LENGTH = 50;

export const RAW_KINDS: readonly RawKind[] = ['master', 'measurements', 'collections'];

const EXACT_HINT = '정확히 일치(대소문자 구분)';
const PARTIAL_HINT = '부분 일치(대소문자 무시)';
const FROM_HINT = '이 날 00:00부터(KST, 범위 포함)';
const TO_HINT = '이 날 24:00까지(KST, 종료일 포함)';
const MIN_HINT = '이 값 이상(범위 포함)';
const MAX_HINT = '이 값 이하(범위 포함)';

export type RawInput = 'date' | 'text' | 'number';

/** 파일 종류별 검색 본문(생성 요청 타입) */
interface RawSearchRequests {
  master: RawBinSearchRequest;
  measurements: RawMeasurementSearchRequest;
  collections: RawCollectionSearchRequest;
}

/** 파일 종류별 조건 필드 이름: 검색 본문에서 쪽·쪽 크기를 뺀 키. 입력란 이름이 서버 필드와 다르면 tsc가 잡는다. */
export type RawConditionName<K extends RawKind = RawKind> = K extends RawKind
  ? Exclude<keyof RawSearchRequests[K], 'page' | 'size'>
  : never;

export interface RawFieldDef<K extends RawKind = RawKind> {
  /** 서버 요청 필드 이름 */
  name: RawConditionName<K>;
  label: string;
  input: RawInput;
  hint: string;
  maxLength?: number;
}

interface RangeDef<K extends RawKind> {
  from: RawConditionName<K>;
  to: RawConditionName<K>;
}

export interface RawConditionsDef<K extends RawKind = RawKind> {
  fields: readonly RawFieldDef<K>[];
  /** 날짜 기간(시작·종료 입력란) */
  period: RangeDef<K>;
  /** 수치 범위(최소·최대 입력란). 없으면 null */
  numberRange: RangeDef<K> | null;
  /** 기간 설명(예: master는 업무 날짜가 없어 적재 시각으로 거른다) */
  periodNote: string;
}

export const RAW_CONDITIONS: { [K in RawKind]: RawConditionsDef<K> } = {
  master: {
    fields: [
      { name: 'loaded_from', label: '적재일 시작', input: 'date', hint: FROM_HINT },
      { name: 'loaded_to', label: '적재일 종료', input: 'date', hint: TO_HINT },
      { name: 'bin_id', label: '수거함 ID', input: 'text', hint: EXACT_HINT, maxLength: RAW_ID_MAX_LENGTH },
      { name: 'bin_name', label: '수거함 이름', input: 'text', hint: PARTIAL_HINT, maxLength: RAW_NAME_MAX_LENGTH },
      { name: 'zone_id', label: '구역 ID', input: 'text', hint: EXACT_HINT, maxLength: RAW_ID_MAX_LENGTH },
      { name: 'zone_name', label: '구역 이름', input: 'text', hint: PARTIAL_HINT, maxLength: RAW_NAME_MAX_LENGTH },
      { name: 'bin_type', label: '수거함 유형', input: 'text', hint: EXACT_HINT, maxLength: RAW_TYPE_MAX_LENGTH },
      { name: 'threshold_min', label: '경보 기준 최소', input: 'number', hint: MIN_HINT },
      { name: 'threshold_max', label: '경보 기준 최대', input: 'number', hint: MAX_HINT },
    ],
    period: { from: 'loaded_from', to: 'loaded_to' },
    numberRange: { from: 'threshold_min', to: 'threshold_max' },
    periodNote: 'master에는 업무 날짜가 없어 적재 시각으로 기간을 거릅니다.',
  },
  measurements: {
    fields: [
      { name: 'measured_from', label: '측정일 시작', input: 'date', hint: FROM_HINT },
      { name: 'measured_to', label: '측정일 종료', input: 'date', hint: TO_HINT },
      { name: 'measurement_id', label: '측정 ID', input: 'text', hint: EXACT_HINT, maxLength: RAW_ID_MAX_LENGTH },
      { name: 'bin_id', label: '수거함 ID', input: 'text', hint: EXACT_HINT, maxLength: RAW_ID_MAX_LENGTH },
      { name: 'fill_min', label: '적재율 최소', input: 'number', hint: MIN_HINT },
      { name: 'fill_max', label: '적재율 최대', input: 'number', hint: MAX_HINT },
    ],
    period: { from: 'measured_from', to: 'measured_to' },
    numberRange: { from: 'fill_min', to: 'fill_max' },
    periodNote: '측정 시각(measured_at)으로 기간을 거릅니다.',
  },
  collections: {
    fields: [
      { name: 'collected_from', label: '수거일 시작', input: 'date', hint: FROM_HINT },
      { name: 'collected_to', label: '수거일 종료', input: 'date', hint: TO_HINT },
      { name: 'collection_id', label: '수거 ID', input: 'text', hint: EXACT_HINT, maxLength: RAW_ID_MAX_LENGTH },
      { name: 'bin_id', label: '수거함 ID', input: 'text', hint: EXACT_HINT, maxLength: RAW_ID_MAX_LENGTH },
    ],
    period: { from: 'collected_from', to: 'collected_to' },
    numberRange: null,
    periodNote: '수거 시각(collected_at)으로 기간을 거릅니다.',
  },
};

/** 입력란 값(입력란 이름 → 입력한 글자) */
export type RawFormValues = Readonly<Record<string, string>>;
/** 검색 본문의 조건 부분. 비운 조건은 싣지 않는다. */
export type RawConditions = Readonly<Record<string, string | number>>;

export const RAW_MESSAGES = {
  dateFormat: '날짜를 YYYY-MM-DD 형식으로 입력하세요.',
  dateRange: '종료일은 시작일과 같거나 뒤여야 합니다.',
  number: '숫자(십진수)로 입력하세요.',
  numberRange: '최대는 최소보다 작을 수 없습니다.',
} as const;

const DATE_FORMAT = 'YYYY-MM-DD';
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
/** 유한한 십진수(부호·소수점 허용, 지수 표기·16진수·Infinity 제외) */
const DECIMAL_PATTERN = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

function isValidDate(value: string): boolean {
  return DATE_PATTERN.test(value) && dayjs.utc(value, DATE_FORMAT, true).isValid();
}

function nextDay(date: string): string {
  return dayjs.utc(date, DATE_FORMAT, true).add(1, 'day').format(DATE_FORMAT);
}

export type RawConditionsResult =
  | { ok: true; conditions: RawConditions }
  | { ok: false; errors: FieldErrors<string> };

/**
 * 입력값 → 검색 조건. 날짜는 시작일 00:00:00 이상·종료일 다음 날 00:00:00 미만(종료일 포함), 한쪽만 넣을 수 있다.
 * 문자열은 서버와 같은 규칙으로 앞뒤 공백을 지우고 빈 값이면 싣지 않는다. 수치는 유한한 십진수만 받는다.
 * 형식이 틀리거나 시작일 > 종료일·최소 > 최대면 입력란 오류를 돌려준다(요청하지 않는다).
 */
export function buildRawConditions(kind: RawKind, values: RawFormValues): RawConditionsResult {
  const def = RAW_CONDITIONS[kind];
  const errors: FieldErrors<string> = {};
  const conditions: Record<string, string | number> = {};
  for (const field of def.fields) {
    const value = stripLikeServer(values[field.name] ?? '');
    if (value === '') continue;
    if (field.input === 'date') {
      if (!isValidDate(value)) errors[field.name] = RAW_MESSAGES.dateFormat;
      else conditions[field.name] = field.name === def.period.to ? `${nextDay(value)} 00:00:00` : `${value} 00:00:00`;
    } else if (field.input === 'number') {
      const number = Number(value);
      if (!DECIMAL_PATTERN.test(value) || !Number.isFinite(number)) errors[field.name] = RAW_MESSAGES.number;
      else conditions[field.name] = number;
    } else {
      conditions[field.name] = value;
    }
  }
  const from = stripLikeServer(values[def.period.from] ?? '');
  const to = stripLikeServer(values[def.period.to] ?? '');
  if (!errors[def.period.from] && !errors[def.period.to] && from !== '' && to !== '' && from > to) {
    errors[def.period.to] = RAW_MESSAGES.dateRange;
  }
  const range = def.numberRange;
  if (range) {
    const min = conditions[range.from];
    const max = conditions[range.to];
    if (typeof min === 'number' && typeof max === 'number' && min > max) errors[range.to] = RAW_MESSAGES.numberRange;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, conditions };
}

export function sameConditions(a: RawConditions, b: RawConditions): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/** 서버 오류 field에 맞는 입력란 이름. 없으면 null(조건 영역 위에 보인다) */
export function rawFieldOf(kind: RawKind, field: string | null | undefined): string | null {
  const fields: readonly RawFieldDef[] = RAW_CONDITIONS[kind].fields;
  return fields.find((item) => item.name === field)?.name ?? null;
}

/**
 * 검색 본문의 조건 부분: 그 종류의 요청 필드(쪽·쪽 크기 제외)를 모두 필수 키로 둔다(값은 비우면 undefined).
 * 본문을 만들 때 요청 필드를 하나라도 빠뜨리면 '속성이 없다', 요청 필드가 아닌 이름을 넣으면 '알 수 없는 속성'으로
 * tsc가 잡는다. 조건 정의(RAW_CONDITIONS)의 이름도 RawConditionName이라 요청 필드만 받는다.
 */
export type RawConditionBody<K extends RawKind> = {
  [N in RawConditionName<K>]: RawSearchRequests[K][N];
};

/** 파일 종류별 검색 인자(그 종류의 생성 요청 타입으로 검사된다) */
export type RawSearchArgs =
  | { kind: 'master'; body: RawBinSearchRequest }
  | { kind: 'measurements'; body: RawMeasurementSearchRequest }
  | { kind: 'collections'; body: RawCollectionSearchRequest };

/** 조건에서 그 종류의 필드 값을 꺼낸다. 이름은 그 종류의 요청 필드만 받는다. 비운 조건은 undefined(본문에 싣지 않는다). */
function conditionReader<K extends RawKind>(conditions: RawConditions) {
  return {
    text(name: RawConditionName<K>): string | undefined {
      const value = conditions[name];
      return typeof value === 'string' ? value : undefined;
    },
    number(name: RawConditionName<K>): number | undefined {
      const value = conditions[name];
      return typeof value === 'number' ? value : undefined;
    },
  };
}

/** 적용한 조건·쪽·쪽 크기 → 그 파일 종류의 검색 본문(조건 부분은 RawConditionBody로 요청 필드를 빠짐없이 덮는다) */
export function rawSearchArgs(kind: RawKind, conditions: RawConditions, page: number, size: PageSize): RawSearchArgs {
  switch (kind) {
    case 'master': {
      const read = conditionReader<'master'>(conditions);
      const body: RawConditionBody<'master'> = {
        loaded_from: read.text('loaded_from'),
        loaded_to: read.text('loaded_to'),
        bin_id: read.text('bin_id'),
        bin_name: read.text('bin_name'),
        zone_id: read.text('zone_id'),
        zone_name: read.text('zone_name'),
        bin_type: read.text('bin_type'),
        threshold_min: read.number('threshold_min'),
        threshold_max: read.number('threshold_max'),
      };
      return { kind, body: { ...body, page, size } };
    }
    case 'measurements': {
      const read = conditionReader<'measurements'>(conditions);
      const body: RawConditionBody<'measurements'> = {
        measured_from: read.text('measured_from'),
        measured_to: read.text('measured_to'),
        measurement_id: read.text('measurement_id'),
        bin_id: read.text('bin_id'),
        fill_min: read.number('fill_min'),
        fill_max: read.number('fill_max'),
      };
      return { kind, body: { ...body, page, size } };
    }
    case 'collections': {
      const read = conditionReader<'collections'>(conditions);
      const body: RawConditionBody<'collections'> = {
        collected_from: read.text('collected_from'),
        collected_to: read.text('collected_to'),
        collection_id: read.text('collection_id'),
        bin_id: read.text('bin_id'),
      };
      return { kind, body: { ...body, page, size } };
    }
  }
}

/** 한 파일 탭에 적용한 조회 상태(입력값·조건·쪽·쪽 크기). 화면을 떠나기 전까지 탭마다 유지한다(R-6). */
export interface RawTabState {
  /** 적용한 입력값(탭에 돌아오면 입력란에 다시 채운다) */
  values: RawFormValues;
  conditions: RawConditions;
  page: number;
  size: PageSize;
}

/** 탭을 처음 열 때: 조건 없이 1쪽 */
export const INITIAL_TAB_STATE: RawTabState = { values: {}, conditions: {}, page: 1, size: 20 };
