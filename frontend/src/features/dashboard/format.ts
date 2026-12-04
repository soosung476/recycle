/**
 * 대시보드 표시 규칙(U12·S4·F6). 화면 전체(KPI·비교·차트·표·선택 목록)가 이 순수 함수들을 함께 쓴다.
 * - 건수·개수: 천 단위 쉼표(1,234)
 * - 적재율·비율: 소수 1자리와 %(12.3%, 80.0%)
 * - 차이: 부호(+12, -5, 0)
 * - 초과 폭(적재율 − 경보 기준): 부호·소수 1자리·%p(+12.3%p, -4.0%p, 0.0%p)
 * - 값이 없으면(null) '—'. 0으로 바꾸지 않는다.
 * - 이름이 겹치는 구역은 '이름 · 구역ID'
 * - 기간 종료 시각 = 기간 시작 + 12시간(KST, dayjs)
 */
import { formatKst, KST_FORMAT, parseKst } from '../../lib/kst';

/** 값이 없음(null·undefined)을 나타내는 표시 */
export const NO_VALUE = '—';

/** 재활용 조회 기간 길이(명세 7.3: period_end = period_start + 12시간) */
export const PERIOD_HOURS = 12;

const HOUR_MS = 60 * 60 * 1000;

const countFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const percentFormatter = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

function isNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** 건수·개수: 1234 → '1,234', null → '—' */
export function formatCount(value: number | null | undefined): string {
  if (!isNumber(value)) return NO_VALUE;
  if (value < 0) return `-${countFormatter.format(-value)}`;
  return countFormatter.format(value);
}

/** 적재율·비율: 12.345 → '12.3%', 80 → '80.0%', null → '—' */
export function formatPercent(value: number | null | undefined): string {
  if (!isNumber(value)) return NO_VALUE;
  if (value < 0) return `-${percentFormatter.format(-value)}%`;
  return `${percentFormatter.format(value)}%`;
}

/** 차이(건수): 12 → '+12', -5 → '-5', 0 → '0', null → '—' */
export function formatSignedCount(value: number | null | undefined): string {
  if (!isNumber(value)) return NO_VALUE;
  if (value === 0) return '0';
  return value > 0 ? `+${formatCount(value)}` : formatCount(value);
}

/**
 * 초과 폭(적재율 − 경보 기준, 퍼센트포인트): 12.34 → '+12.3%p', -4 → '-4.0%p', 0 → '0.0%p', null → '—'.
 * 반올림해서 0.0이 되면 부호를 붙이지 않는다.
 */
export function formatExcessPct(value: number | null | undefined): string {
  if (!isNumber(value)) return NO_VALUE;
  const magnitude = percentFormatter.format(Math.abs(value));
  const zero = percentFormatter.format(0);
  if (magnitude === zero) return `${zero}%p`;
  return `${value > 0 ? '+' : '-'}${magnitude}%p`;
}

export interface ZoneLike {
  zone_id: string;
  zone_name: string;
}

/**
 * 구역 표시명(S4). 주어진 목록(조회 범위의 구역) 안에서 이름이 겹치는 구역은 '이름 · 구역ID',
 * 겹치지 않으면 이름만 쓴다. zone_id → 표시명.
 */
export function zoneDisplayNames(zones: readonly ZoneLike[]): Map<string, string> {
  const nameCounts = new Map<string, number>();
  for (const zone of zones) {
    nameCounts.set(zone.zone_name, (nameCounts.get(zone.zone_name) ?? 0) + 1);
  }
  const names = new Map<string, string>();
  for (const zone of zones) {
    const duplicated = (nameCounts.get(zone.zone_name) ?? 0) > 1;
    names.set(zone.zone_id, duplicated ? `${zone.zone_name} · ${zone.zone_id}` : zone.zone_name);
  }
  return names;
}

/** 수거함 표시: '이름 (ID)' */
export function binLabel(bin: { bin_id: string; bin_name: string }): string {
  return `${bin.bin_name} (${bin.bin_id})`;
}

/** 표시명 목록에 없는 구역(계약 밖 값)은 이름 · ID로 구분해 보인다. */
export function zoneLabel(names: ReadonlyMap<string, string>, zone: ZoneLike): string {
  return names.get(zone.zone_id) ?? `${zone.zone_name} · ${zone.zone_id}`;
}

/**
 * 기간 종료 시각(KST) = 시작 + 12시간. 날짜·연도가 넘어가도 맞게 계산한다.
 * 시작이 `YYYY-MM-DD HH:mm:ss` 형식이 아니면 null이다.
 */
export function periodEndOf(periodStart: string): string | null {
  const startMs = parseKst(periodStart);
  if (startMs === null) return null;
  return formatKst(startMs + PERIOD_HOURS * HOUR_MS);
}

/** '시작 ~ 종료'. 종료를 계산하지 못하면 '—' */
export function formatPeriodRange(periodStart: string, periodEnd?: string | null): string {
  const end = periodEnd ?? periodEndOf(periodStart);
  return `${periodStart} ~ ${end ?? NO_VALUE}`;
}

/** 기간의 12개 정시 시작 시각(KST). 시작이 올바르지 않으면 빈 목록 */
export function hourStartsOf(periodStart: string): string[] {
  const startMs = parseKst(periodStart);
  if (startMs === null) return [];
  return Array.from({ length: PERIOD_HOURS }, (_unused, hour) =>
    formatKst(startMs + hour * HOUR_MS),
  );
}

/** '2026-11-29 08:00:00' → '08:00' */
export function hourLabel(hourStart: string): string {
  return hourStart.slice(11, 16);
}

/** epoch 밀리초 → KST 'HH:mm:ss' */
export function formatClockKst(epochMs: number): string {
  return formatKst(epochMs).slice(11);
}

/** 정시 선택 값 '00'~'23' */
export const HOUR_OPTIONS: readonly string[] = Array.from({ length: 24 }, (_unused, hour) =>
  String(hour).padStart(2, '0'),
);

/** 날짜(YYYY-MM-DD)와 정시(HH)로 기간 시작을 만든다. 형식이나 달력 날짜가 틀리면 null */
export function toPeriodStart(date: string, hour: string): string | null {
  const value = `${date} ${hour}:00:00`;
  return parseKst(value) === null ? null : value;
}

/** 기간 시작을 입력란 값(날짜·정시)으로 나눈다. */
export function splitPeriodStart(periodStart: string | null): { date: string; hour: string } {
  if (!periodStart || parseKst(periodStart) === null) return { date: '', hour: '00' };
  return { date: periodStart.slice(0, 10), hour: periodStart.slice(11, 13) };
}

/** 빠른 선택 버튼 등에 쓰는 짧은 시각 'YYYY-MM-DD HH:mm' */
export function formatMinute(value: string): string {
  return value.length === KST_FORMAT.length ? value.slice(0, 16) : value;
}
