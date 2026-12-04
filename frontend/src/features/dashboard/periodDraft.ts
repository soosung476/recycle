import { stripLikeServer } from '../../lib/strip';
import { DASHBOARD_MESSAGES } from './dashboardMessages';
import { toPeriodStart } from './format';

/** 기간 시작 입력값 */
export interface PeriodDraft {
  /** `YYYY-MM-DD`(date 입력값). 비었거나 올바르지 않을 수 있다. */
  date: string;
  /** '00'~'23' */
  hour: string;
}

/** 입력한 기간 시작을 검사한다. 통과하면 period_start, 아니면 입력란 오류 문구 */
export function checkPeriodDraft(
  draft: PeriodDraft,
  requiredMessage: string,
): { ok: true; periodStart: string } | { ok: false; error: string } {
  if (stripLikeServer(draft.date) === '') return { ok: false, error: requiredMessage };
  const periodStart = toPeriodStart(draft.date, draft.hour);
  if (!periodStart) return { ok: false, error: DASHBOARD_MESSAGES.dateInvalid };
  return { ok: true, periodStart };
}
