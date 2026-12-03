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
import { FormField } from '../../components/form/FormField';
import { FormSelectField } from '../../components/form/FormSelectField';
import { DASHBOARD_MESSAGES } from '../dashboard/dashboardMessages';
import { splitPeriodStart, toPeriodStart, zoneLabel } from '../dashboard/format';
import { checkPeriodDraft, type PeriodDraft } from '../dashboard/periodDraft';
import { PeriodStartInputs } from '../dashboard/PeriodStartInputs';
import { QuickPeriods } from '../dashboard/QuickPeriods';
import type { BinListConditions } from './binsSlice';
import { checkKeyword, KEYWORD_MAX_LENGTH } from './binValidation';

/** 이 카드의 입력란에 붙일 수 있는 서버 오류 field */
const QUERY_FIELDS = ['period_start', 'zone_id', 'bin_type', 'keyword'] as const;
type QueryField = (typeof QUERY_FIELDS)[number];

export interface BinListQuery {
  periodStart: string;
  zoneId: string | null;
  binType: string | null;
  keyword: string;
}

interface BinListConditionsCardProps {
  zones: readonly DashboardZone[];
  zoneNames: ReadonlyMap<string, string>;
  periods: readonly DashboardPeriod[];
  binTypes: readonly string[];
  conditions: BinListConditions;
  /** 적용된 조건으로 list를 부른 결과 오류(400). field가 이 카드의 입력란이면 그 입력란에 붙인다. */
  serverError: ApiError | null;
  onApply: (query: BinListQuery) => void;
}

/**
 * 수거함 목록 조회 조건(R-5 ①): 기간 시작(날짜 + 정시)·구역·수거함 유형·검색어. '조회'를 눌러야 적용한다.
 * 날짜 오류와 50자를 넘는 검색어는 입력란 오류로 보이고 API를 부르지 않는다.
 */
export function BinListConditionsCard({
  zones,
  zoneNames,
  periods,
  binTypes,
  conditions,
  serverError,
  onApply,
}: BinListConditionsCardProps) {
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const keywordId = `${idPrefix}-keyword`;
  const [period, setPeriod] = useState<PeriodDraft>(() => splitPeriodStart(conditions.periodStart));
  const [zone, setZone] = useState(conditions.zoneId ?? '');
  const [binType, setBinType] = useState(conditions.binType ?? '');
  const [keyword, setKeyword] = useState(conditions.keyword);
  const [clientErrors, setClientErrors] = useState<FieldErrors<QueryField> | null>(null);

  let errors: FormErrorState<QueryField> = emptyFormErrors();
  if (clientErrors) errors = clientFormErrors(clientErrors);
  else if (serverError && !isTransientError(serverError)) {
    errors = serverFormErrors(serverError, QUERY_FIELDS);
  }
  const { fields } = errors;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const periodCheck = checkPeriodDraft(period, DASHBOARD_MESSAGES.dateRequired);
    const keywordCheck = checkKeyword(keyword);
    const nextErrors: FieldErrors<QueryField> = {};
    if (!periodCheck.ok) nextErrors.period_start = periodCheck.error;
    if (!keywordCheck.ok) nextErrors.keyword = keywordCheck.error;
    if (!periodCheck.ok || !keywordCheck.ok) {
      setClientErrors(nextErrors);
      const target = periodCheck.ok
        ? form.querySelector<HTMLInputElement>(`[id="${keywordId}"]`)
        : form.querySelector<HTMLInputElement>('input[type="date"]');
      target?.focus();
      return;
    }
    setClientErrors(null);
    setKeyword(keywordCheck.value);
    onApply({
      periodStart: periodCheck.periodStart,
      zoneId: zone === '' ? null : zone,
      binType: binType === '' ? null : binType,
      keyword: keywordCheck.value,
    });
  }

  function choosePeriod(periodStart: string) {
    setPeriod(splitPeriodStart(periodStart));
    setClientErrors(null);
  }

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
        <FormSelectField
          id={`${idPrefix}-type`}
          label="수거함 유형"
          value={binType}
          error={fields.bin_type}
          onChange={(event) => setBinType(event.target.value)}
        >
          <option value="">전체</option>
          {binTypes.map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </FormSelectField>
        <FormField
          id={keywordId}
          label="검색어"
          type="search"
          value={keyword}
          hint={`수거함 ID·이름 일부, ${KEYWORD_MAX_LENGTH}자 이하`}
          error={fields.keyword}
          onChange={(event) => setKeyword(event.target.value)}
        />
        <div className="query-form__actions">
          <button type="submit" className="button">
            조회
          </button>
        </div>
      </form>
      <QuickPeriods
        periods={periods}
        selectedPeriodStart={toPeriodStart(period.date, period.hour)}
        onChoose={choosePeriod}
      />
    </section>
  );
}
