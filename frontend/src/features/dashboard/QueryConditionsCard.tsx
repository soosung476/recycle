import { useId, useState, type FormEvent } from 'react';
import { isTransientError } from '../../api/errors';
import type { ApiError, DashboardPeriod, DashboardZone } from '../../api/types';
import { FormAlert } from '../../components/form/FormAlert';
import {
  clientFormErrors,
  emptyFormErrors,
  serverFormErrors,
  type FieldErrors,
  type FormErrorState,
} from '../../components/form/formErrors';
import { FormSelectField } from '../../components/form/FormSelectField';
import { DASHBOARD_MESSAGES } from './dashboardMessages';
import type { DashboardConditions } from './dashboardSlice';
import { formatMinute, splitPeriodStart, toPeriodStart, zoneLabel } from './format';
import { checkPeriodDraft, type PeriodDraft } from './periodDraft';
import { PeriodStartInputs } from './PeriodStartInputs';

const QUERY_FIELDS = ['period_start', 'zone_id'] as const;
type QueryField = (typeof QUERY_FIELDS)[number];

interface QueryConditionsCardProps {
  zones: readonly DashboardZone[];
  zoneNames: ReadonlyMap<string, string>;
  periods: readonly DashboardPeriod[];
  conditions: DashboardConditions;
  /** 적용된 조건으로 summary를 부른 결과 오류. field가 period_start·zone_id면 해당 입력란에 붙인다. */
  serverError: ApiError | null;
  onApply: (periodStart: string, zoneId: string | null) => void;
}

/**
 * 조회 조건(R-6): 기간 시작(날짜 + 정시)과 구역. '조회'를 눌러야 KPI·비교·차트·표에 한꺼번에 적용한다.
 * 반영된 기간 빠른 선택 버튼은 입력란만 채운다.
 */
export function QueryConditionsCard({
  zones,
  zoneNames,
  periods,
  conditions,
  serverError,
  onApply,
}: QueryConditionsCardProps) {
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const quickId = `${idPrefix}-quick`;
  const [period, setPeriod] = useState<PeriodDraft>(() => splitPeriodStart(conditions.periodStart));
  const [zone, setZone] = useState(conditions.zoneId ?? '');
  const [clientErrors, setClientErrors] = useState<FieldErrors<QueryField> | null>(null);

  let errors: FormErrorState<QueryField> = emptyFormErrors();
  if (clientErrors) errors = clientFormErrors(clientErrors);
  else if (serverError && !isTransientError(serverError)) {
    errors = serverFormErrors(serverError, QUERY_FIELDS);
  }
  const { fields } = errors;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const checked = checkPeriodDraft(period, DASHBOARD_MESSAGES.dateRequired);
    if (!checked.ok) {
      setClientErrors({ period_start: checked.error });
      event.currentTarget.querySelector<HTMLInputElement>('input[type="date"]')?.focus();
      return;
    }
    setClientErrors(null);
    onApply(checked.periodStart, zone === '' ? null : zone);
  }

  function choosePeriod(periodStart: string) {
    setPeriod(splitPeriodStart(periodStart));
    setClientErrors(null);
  }

  const draftStart = toPeriodStart(period.date, period.hour);

  return (
    <section className="dashboard-card" aria-labelledby={titleId}>
      <h2 id={titleId}>조회 조건</h2>
      <FormAlert errors={errors} />
      <form className="query-form" onSubmit={handleSubmit} noValidate>
        <PeriodStartInputs
          idPrefix={`${idPrefix}-period`}
          dateLabel="시작 날짜"
          hourLabel="시작 시각"
          value={period}
          onChange={setPeriod}
          error={fields.period_start}
        />
        <FormSelectField
          id={`${idPrefix}-zone`}
          label="구역"
          value={zone}
          error={fields.zone_id}
          onChange={(event) => setZone(event.target.value)}
        >
          <option value="">전체 구역</option>
          {zones.map((item) => (
            <option key={item.zone_id} value={item.zone_id}>
              {zoneLabel(zoneNames, item)}
            </option>
          ))}
        </FormSelectField>
        <div className="query-form__actions">
          <button type="submit" className="button">
            조회
          </button>
        </div>
      </form>
      {periods.length > 0 && (
        <div className="quick-periods" role="group" aria-labelledby={quickId}>
          <span id={quickId} className="quick-periods__label">
            반영된 기간 빠른 선택
          </span>
          {periods.map((item) => (
            <button
              key={item.period_start}
              type="button"
              className="button button--secondary button--small"
              aria-pressed={draftStart === item.period_start}
              onClick={() => choosePeriod(item.period_start)}
            >
              {formatMinute(item.period_start)} ~ {formatMinute(item.period_end)}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
