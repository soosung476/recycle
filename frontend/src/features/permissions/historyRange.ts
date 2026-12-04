import dayjs from 'dayjs';
import type { FieldErrors } from '../../components/form/formErrors';
// customParseFormat·utc 플러그인을 켠다.
import '../../lib/kst';
import { PERMISSIONS_MESSAGES } from './permissionLabels';

/** 권한 이력 조회 조건의 입력란(서버 field와 같은 이름) */
export const HISTORY_FIELDS = ['role', 'menu_key', 'kind', 'changed_from', 'changed_to'] as const;
export type HistoryField = (typeof HISTORY_FIELDS)[number];

const DATE_FORMAT = 'YYYY-MM-DD';
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DATE_FORMAT_MESSAGE = '날짜를 YYYY-MM-DD 형식으로 입력하세요.';

function isValidDate(value: string): boolean {
  return DATE_PATTERN.test(value) && dayjs.utc(value, DATE_FORMAT, true).isValid();
}

/** 다음 날(YYYY-MM-DD). KST는 일광 절약 시간이 없으므로 UTC 달력으로 하루를 더한다. */
export function nextDay(date: string): string {
  return dayjs.utc(date, DATE_FORMAT, true).add(1, 'day').format(DATE_FORMAT);
}

export type HistoryRange =
  | { ok: true; changed_from: string | null; changed_to: string | null }
  | { ok: false; errors: FieldErrors<HistoryField> };

/**
 * 기간 입력(KST 날짜) → 서버 범위. 시작일 00:00:00 이상, 종료일 다음 날 00:00:00 미만(종료일 포함).
 * 빈 값은 조건 없음(null). 날짜가 아니거나 시작일이 종료일보다 늦으면 입력란 오류다(요청하지 않는다).
 */
export function historyRange(from: string, to: string): HistoryRange {
  const errors: FieldErrors<HistoryField> = {};
  if (from !== '' && !isValidDate(from)) errors.changed_from = DATE_FORMAT_MESSAGE;
  if (to !== '' && !isValidDate(to)) errors.changed_to = DATE_FORMAT_MESSAGE;
  if (Object.keys(errors).length === 0 && from !== '' && to !== '' && from > to) {
    errors.changed_to = PERMISSIONS_MESSAGES.rangeInvalid;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    changed_from: from === '' ? null : `${from} 00:00:00`,
    changed_to: to === '' ? null : `${nextDay(to)} 00:00:00`,
  };
}
