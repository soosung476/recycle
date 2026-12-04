import dayjs from 'dayjs';
import customParseFormat from 'dayjs/plugin/customParseFormat';
import utc from 'dayjs/plugin/utc';

dayjs.extend(customParseFormat);
dayjs.extend(utc);

/** API 날짜·시간 형식 (KST, 초 단위, 타임존 접미사 없음) */
export const KST_FORMAT = 'YYYY-MM-DD HH:mm:ss';

const KST_OFFSET_HOURS = 9;
const KST_PATTERN = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

/**
 * KST `YYYY-MM-DD HH:mm:ss` 문자열을 epoch 밀리초로 바꾼다.
 * 형식이 다르거나 없는 날짜(예: 2월 30일)면 null이다.
 * KST는 일광 절약 시간이 없어 UTC+9 고정 오프셋으로 계산한다.
 */
export function parseKst(value: string): number | null {
  if (!KST_PATTERN.test(value)) return null;
  const parsed = dayjs.utc(value, KST_FORMAT, true);
  if (!parsed.isValid()) return null;
  return parsed.subtract(KST_OFFSET_HOURS, 'hour').valueOf();
}

/** epoch 밀리초를 KST `YYYY-MM-DD HH:mm:ss` 문자열로 바꾼다. */
export function formatKst(epochMs: number): string {
  return dayjs.utc(epochMs).add(KST_OFFSET_HOURS, 'hour').format(KST_FORMAT);
}
