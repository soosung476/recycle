import { FormField } from '../../components/form/FormField';
import { FormSelectField } from '../../components/form/FormSelectField';
import { HOUR_OPTIONS, NO_VALUE, periodEndOf, toPeriodStart } from './format';
import type { PeriodDraft } from './periodDraft';

interface PeriodStartInputsProps {
  idPrefix: string;
  dateLabel: string;
  hourLabel: string;
  value: PeriodDraft;
  onChange: (value: PeriodDraft) => void;
  /** 기간 시작(period_start) 오류. 날짜 입력란에 붙인다. */
  error?: string;
}

/**
 * 기간 시작 입력: 날짜(type=date) + 정시(00:00~23:00, R2). 옆에 계산한 종료 시각(시작 + 12시간)을
 * '종료 시각 제외'와 함께 보인다.
 */
export function PeriodStartInputs({
  idPrefix,
  dateLabel,
  hourLabel,
  value,
  onChange,
  error,
}: PeriodStartInputsProps) {
  const periodStart = toPeriodStart(value.date, value.hour);
  const periodEnd = periodStart ? periodEndOf(periodStart) : null;
  const endId = `${idPrefix}-end`;

  return (
    <div className="period-inputs">
      <FormField
        id={`${idPrefix}-date`}
        label={dateLabel}
        type="date"
        value={value.date}
        error={error}
        onChange={(event) => onChange({ ...value, date: event.target.value })}
      />
      <FormSelectField
        id={`${idPrefix}-hour`}
        label={hourLabel}
        value={value.hour}
        onChange={(event) => onChange({ ...value, hour: event.target.value })}
      >
        {HOUR_OPTIONS.map((hour) => (
          <option key={hour} value={hour}>
            {hour}:00
          </option>
        ))}
      </FormSelectField>
      <p className="period-inputs__end" id={endId} aria-live="polite">
        <span className="period-inputs__end-label">종료 시각</span>{' '}
        <span className="period-inputs__end-value">{periodEnd ?? NO_VALUE}</span>{' '}
        <span className="period-inputs__end-note">(KST, 종료 시각 제외)</span>
      </p>
    </div>
  );
}
