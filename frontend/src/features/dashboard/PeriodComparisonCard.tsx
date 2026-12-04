import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { isTransientError } from '../../api/errors';
import type { ApiError, DashboardSummary } from '../../api/types';
import { DelayedSpinner } from '../../components/DelayedSpinner';
import { ErrorNotice } from '../../components/ErrorNotice';
import { DASHBOARD_MESSAGES } from './dashboardMessages';
import {
  formatCount,
  formatPeriodRange,
  formatSignedCount,
  NO_VALUE,
  splitPeriodStart,
} from './format';
import { checkPeriodDraft, type PeriodDraft } from './periodDraft';
import { PeriodStartInputs } from './PeriodStartInputs';

export interface CompareQueryState {
  /** 현재 비교 조건의 응답(조건이 바뀌면 새 응답 전까지 없다) */
  data: DashboardSummary | undefined;
  error: ApiError | null;
  isFetching: boolean;
  onRetry: () => void;
}

interface PeriodComparisonCardProps {
  /** 적용된 기간 시작 */
  periodStart: string;
  /** 적용된 비교 기간 시작. null이면 고르도록 안내한다. */
  comparePeriodStart: string | null;
  selected: DashboardSummary;
  compare: CompareQueryState;
  onApply: (comparePeriodStart: string) => void;
}

function CountValue({ value }: { value: number }) {
  return (
    <p className="comparison__value">
      <span className="comparison__number">{formatCount(value)}</span>
      <span className="comparison__unit">건</span>
    </p>
  );
}

function ComparisonCell({ title, range, children }: { title: string; range?: string; children: ReactNode }) {
  const titleId = useId();
  return (
    <section className="comparison__cell" aria-labelledby={titleId}>
      <h3 id={titleId}>{title}</h3>
      {range && <p className="comparison__range">{range}</p>}
      {children}
    </section>
  );
}

/**
 * KPI 기간 비교(R-12, 명세 '기간 비교'·주제 적용): 같은 구역의 두 기간 '기간 내 초과 관측 건수'와
 * 차이(선택 − 비교)를 보인다. 두 기간 길이는 모두 12시간이다.
 */
export function PeriodComparisonCard({
  periodStart,
  comparePeriodStart,
  selected,
  compare,
  onApply,
}: PeriodComparisonCardProps) {
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const [draft, setDraft] = useState<PeriodDraft>(() => splitPeriodStart(comparePeriodStart));
  const [clientError, setClientError] = useState<string | null>(null);

  const serverFieldError =
    compare.error && !isTransientError(compare.error) && compare.error.field === 'period_start'
      ? compare.error.message
      : undefined;
  const fieldError = clientError ?? serverFieldError;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const checked = checkPeriodDraft(draft, DASHBOARD_MESSAGES.comparePrompt);
    let error: string | null = null;
    if (!checked.ok) error = checked.error;
    else if (checked.periodStart === periodStart) error = DASHBOARD_MESSAGES.compareSamePeriod;
    if (error !== null || !checked.ok) {
      setClientError(error);
      event.currentTarget.querySelector<HTMLInputElement>('input[type="date"]')?.focus();
      return;
    }
    setClientError(null);
    onApply(checked.periodStart);
  }

  const selectedCount = selected.result?.over_count ?? null;
  const compareCount = compare.data?.result?.over_count ?? null;
  const difference =
    selectedCount !== null && compareCount !== null ? selectedCount - compareCount : null;

  let compareContent: ReactNode;
  if (!comparePeriodStart) {
    compareContent = <p className="dashboard-notice">{DASHBOARD_MESSAGES.comparePrompt}</p>;
  } else if (compare.data) {
    compareContent = compare.data.result ? (
      <CountValue value={compare.data.result.over_count} />
    ) : (
      <p className="dashboard-notice">{DASHBOARD_MESSAGES.noData}</p>
    );
  } else if (compare.error && serverFieldError) {
    compareContent = <p className="dashboard-notice">{DASHBOARD_MESSAGES.checkConditions}</p>;
  } else if (compare.error) {
    compareContent = <ErrorNotice onRetry={compare.onRetry} retrying={compare.isFetching} />;
  } else {
    compareContent = <DelayedSpinner label="비교 기간을 불러오는 중입니다" />;
  }

  return (
    <section className="dashboard-card" aria-labelledby={titleId}>
      <h2 id={titleId}>기간 비교 · 기간 내 초과 관측 건수</h2>
      <p className="dashboard-card__lead">
        같은 구역·같은 12시간 길이로 두 기간의 초과 관측 건수(건)를 비교합니다.
      </p>
      <form className="query-form" onSubmit={handleSubmit} noValidate>
        <PeriodStartInputs
          idPrefix={`${idPrefix}-compare`}
          dateLabel="비교 시작 날짜"
          hourLabel="비교 시작 시각"
          value={draft}
          onChange={(value) => {
            setDraft(value);
            setClientError(null);
          }}
          error={fieldError}
        />
        <div className="query-form__actions">
          <button type="submit" className="button">
            비교
          </button>
        </div>
      </form>
      <div className="comparison">
        <ComparisonCell
          title="선택 기간"
          range={formatPeriodRange(selected.period_start, selected.period_end)}
        >
          {selectedCount !== null ? (
            <CountValue value={selectedCount} />
          ) : (
            <p className="dashboard-notice">{DASHBOARD_MESSAGES.noData}</p>
          )}
        </ComparisonCell>
        <ComparisonCell
          title="비교 기간"
          range={comparePeriodStart ? formatPeriodRange(comparePeriodStart, compare.data?.period_end) : undefined}
        >
          {compareContent}
        </ComparisonCell>
        <ComparisonCell title="차이(선택 − 비교)">
          <p className="comparison__value comparison__value--difference">
            {difference === null ? NO_VALUE : `${formatSignedCount(difference)}건`}
          </p>
        </ComparisonCell>
      </div>
    </section>
  );
}
