import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { isTransientError, toApiError } from '../../api/errors';
import type {
  ActiveResultPeriod,
  ApiError,
  BinHourlyItem,
  BinLatestItem,
  PageResponse,
  PageSize,
  ResultRowSearchRequest,
} from '../../api/types';
import { DelayedSpinner } from '../../components/DelayedSpinner';
import { ErrorNotice } from '../../components/ErrorNotice';
import { FormAlert } from '../../components/form/FormAlert';
import { FormField } from '../../components/form/FormField';
import { FormSelectField } from '../../components/form/FormSelectField';
import type { FieldErrors, FormErrorState } from '../../components/form/formErrors';
import { ListPagination } from '../../components/ListPagination';
import { StatusBadge } from '../../components/StatusBadge';
import { stripLikeServer } from '../../lib/strip';
import { BinTypeLabel } from '../bins/BinTypeLabel';
import { formatCount, formatPercent } from '../dashboard/format';
import { NONE, RESULTS_MESSAGES, UNKNOWN } from './resultLabels';
import { useActiveResultsQuery, useSearchBinHourlyQuery, useSearchBinLatestQuery } from './resultsApi';

const QUERY_OPTIONS = { refetchOnMountOrArgChange: true } as const;
const DEFAULT_PAGE_SIZE: PageSize = 20;

type Field = 'period_start' | 'zone_id' | 'bin_id';
const FIELDS: readonly Field[] = ['period_start', 'zone_id', 'bin_id'];

interface RowConditions {
  /** null이면 기본 기간(현재 결과 중 시작이 가장 늦은 기간) */
  period_start: string | null;
  zone_id: string | null;
  bin_id: string | null;
}

const EMPTY_CONDITIONS: RowConditions = { period_start: null, zone_id: null, bin_id: null };

/** 조건으로 고칠 수 있는 오류(400)인지. 네트워크·5xx는 다시 시도 안내로 보인다. */
function conditionError(error: unknown): ApiError | null {
  if (!error) return null;
  const apiError = toApiError(error);
  return !isTransientError(apiError) && apiError.status === 400 ? apiError : null;
}

function formErrorsOf(error: ApiError | null): FormErrorState<Field> {
  if (!error) return { fields: {}, general: null };
  const field = FIELDS.find((name) => name === error.field);
  return field
    ? { fields: { [field]: error.message } as FieldErrors<Field>, general: null }
    : { fields: {}, general: error.message };
}

interface ConditionsProps {
  periods: readonly ActiveResultPeriod[];
  periodStart: string;
  serverError: ApiError | null;
  onApply: (conditions: RowConditions) => void;
}

function RowConditionsForm({ periods, periodStart, serverError, onApply }: ConditionsProps) {
  const idPrefix = useId();
  const [period, setPeriod] = useState<string | null>(null);
  const [zoneId, setZoneId] = useState('');
  const [binId, setBinId] = useState('');
  const errors = formErrorsOf(serverError);
  const periodValue = period !== null && periods.some((item) => item.period_start === period) ? period : periodStart;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onApply({
      period_start: periodValue,
      zone_id: stripLikeServer(zoneId) || null,
      bin_id: stripLikeServer(binId) || null,
    });
  }

  return (
    <>
      <FormAlert errors={errors} />
      <form className="query-form" onSubmit={handleSubmit} noValidate aria-label="반영된 결과 행 조회 조건">
        <FormSelectField
          id={`${idPrefix}-period`}
          label="기준 기간"
          value={periodValue}
          error={errors.fields.period_start}
          onChange={(event) => setPeriod(event.target.value)}
        >
          {periods.map((item) => (
            <option key={item.period_start} value={item.period_start}>
              {item.period_start} ~ {item.period_end}
            </option>
          ))}
        </FormSelectField>
        <FormField
          id={`${idPrefix}-zone`}
          label="구역 ID"
          value={zoneId}
          hint="정확히 일치(비우면 전체)"
          error={errors.fields.zone_id}
          autoComplete="off"
          onChange={(event) => setZoneId(event.target.value)}
        />
        <FormField
          id={`${idPrefix}-bin`}
          label="수거함 ID"
          value={binId}
          hint="정확히 일치(비우면 전체)"
          error={errors.fields.bin_id}
          autoComplete="off"
          onChange={(event) => setBinId(event.target.value)}
        />
        <div className="query-form__actions">
          <button type="submit" className="button">
            검색
          </button>
        </div>
      </form>
    </>
  );
}

function overBadge(value: number | null) {
  if (value === null) return <StatusBadge tone="unknown" label={UNKNOWN} />;
  return value === 1 ? <StatusBadge tone="warning" label="초과" /> : <StatusBadge tone="normal" label="정상" />;
}

function nameWithId(name: string, id: string): string {
  return `${name} (${id})`;
}

function LatestTable({ items }: { items: readonly BinLatestItem[] }) {
  return (
    <div className="table-scroll">
      <table className="data-table">
        <caption className="visually-hidden">{RESULTS_MESSAGES.latestTitle}</caption>
        <thead>
          <tr>
            <th scope="col">구역</th>
            <th scope="col">수거함</th>
            <th scope="col">유형</th>
            <th scope="col">측정 시각</th>
            <th scope="col">마지막 수거 시각</th>
            <th scope="col">적재율</th>
            <th scope="col">경보 기준</th>
            <th scope="col">초과 여부</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.bin_id}>
              <td>{nameWithId(item.zone_name, item.zone_id)}</td>
              <td>{nameWithId(item.bin_name, item.bin_id)}</td>
              <td>
                <BinTypeLabel type={item.bin_type} />
              </td>
              <td className="time">{item.measured_at ?? UNKNOWN}</td>
              <td className="time">{item.last_collected_at ?? NONE}</td>
              <td className="num">{item.fill_pct === null ? UNKNOWN : formatPercent(item.fill_pct)}</td>
              <td className="num">{formatPercent(item.threshold_pct)}</td>
              <td>{overBadge(item.is_over_threshold)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function HourlyTable({ items }: { items: readonly BinHourlyItem[] }) {
  return (
    <div className="table-scroll">
      <table className="data-table">
        <caption className="visually-hidden">{RESULTS_MESSAGES.hourlyTitle}</caption>
        <thead>
          <tr>
            <th scope="col">구역</th>
            <th scope="col">수거함</th>
            <th scope="col">시간대 시작</th>
            <th scope="col">측정 수</th>
            <th scope="col">초과 수</th>
            <th scope="col">평균 적재율</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={`${item.bin_id}-${item.hour_start}`}>
              <td>{nameWithId(item.zone_name, item.zone_id)}</td>
              <td>{nameWithId(item.bin_name, item.bin_id)}</td>
              <td className="time">{item.hour_start}</td>
              <td className="num">{formatCount(item.measurement_count)}</td>
              <td className="num">{formatCount(item.over_count)}</td>
              <td className="num">{formatPercent(item.avg_fill_pct)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface RowListProps<T> {
  title: string;
  navLabel: string;
  query: {
    currentData?: PageResponse<T>;
    data?: PageResponse<T>;
    isFetching: boolean;
    isError: boolean;
    error?: unknown;
    refetch: () => unknown;
  };
  pageSize: PageSize;
  onPage: (page: number) => void;
  onPageSize: (size: PageSize) => void;
  renderTable: (items: readonly T[]) => ReactNode;
}

function RowList<T>({ title, navLabel, query, pageSize, onPage, onPageSize, renderTable }: RowListProps<T>) {
  const titleId = useId();
  const list = query.currentData ?? (query.isFetching ? query.data : undefined);
  let body: ReactNode;
  if (list) {
    body = (
      <>
        {list.items.length === 0 ? (
          <p className="dashboard-notice dashboard-notice--block">{RESULTS_MESSAGES.rowsNone}</p>
        ) : (
          renderTable(list.items)
        )}
        <ListPagination
          total={list.total}
          page={list.page}
          pageSize={list.size}
          unit="행"
          navLabel={navLabel}
          selectedPageSize={pageSize}
          onPage={onPage}
          onPageSize={onPageSize}
        />
      </>
    );
  } else if (conditionError(query.error)) {
    body = <p className="dashboard-notice">{RESULTS_MESSAGES.checkConditions}</p>;
  } else if (query.isError) {
    body = <ErrorNotice onRetry={() => void query.refetch()} retrying={query.isFetching} />;
  } else {
    body = <DelayedSpinner label={RESULTS_MESSAGES.rowsLoading} />;
  }
  return (
    <section className="result-rows" aria-labelledby={titleId} aria-busy={query.isFetching}>
      <h3 id={titleId}>{title}</h3>
      {body}
    </section>
  );
}

/** 현재 결과가 있을 때의 조건·두 목록 */
function RowSearch({ periods }: { periods: readonly ActiveResultPeriod[] }) {
  const [conditions, setConditions] = useState<RowConditions>(EMPTY_CONDITIONS);
  const [latestPage, setLatestPage] = useState(1);
  const [hourlyPage, setHourlyPage] = useState(1);
  const [latestSize, setLatestSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
  const [hourlySize, setHourlySize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
  // 고른 기간이 현재 결과에서 빠졌거나 아직 고르지 않았으면 시작이 가장 늦은 기간(목록 첫 기간)을 쓴다.
  const periodStart =
    conditions.period_start !== null && periods.some((period) => period.period_start === conditions.period_start)
      ? conditions.period_start
      : periods[0].period_start;
  const base = { period_start: periodStart, zone_id: conditions.zone_id, bin_id: conditions.bin_id };
  const latestArgs: ResultRowSearchRequest = { ...base, page: latestPage, size: latestSize };
  const hourlyArgs: ResultRowSearchRequest = { ...base, page: hourlyPage, size: hourlySize };
  const latest = useSearchBinLatestQuery(latestArgs, QUERY_OPTIONS);
  const hourly = useSearchBinHourlyQuery(hourlyArgs, QUERY_OPTIONS);
  const serverError = conditionError(latest.error) ?? conditionError(hourly.error);

  function apply(next: RowConditions) {
    const same =
      next.period_start === periodStart && next.zone_id === conditions.zone_id && next.bin_id === conditions.bin_id;
    if (same && latestPage === 1 && hourlyPage === 1) {
      void latest.refetch();
      void hourly.refetch();
      return;
    }
    setConditions(next);
    setLatestPage(1);
    setHourlyPage(1);
  }

  return (
    <>
      <RowConditionsForm periods={periods} periodStart={periodStart} serverError={serverError} onApply={apply} />
      <RowList
        title={RESULTS_MESSAGES.latestTitle}
        navLabel="최신 상태 행 페이지 이동"
        query={latest}
        pageSize={latestSize}
        onPage={setLatestPage}
        onPageSize={(size) => {
          setLatestSize(size);
          setLatestPage(1);
        }}
        renderTable={(items) => <LatestTable items={items} />}
      />
      <RowList
        title={RESULTS_MESSAGES.hourlyTitle}
        navLabel="시간대 집계 행 페이지 이동"
        query={hourly}
        pageSize={hourlySize}
        onPage={setHourlyPage}
        onPageSize={(size) => {
          setHourlySize(size);
          setHourlyPage(1);
        }}
        renderTable={(items) => <HourlyTable items={items} />}
      />
    </>
  );
}

/**
 * 반영된 결과 행(R-8): 기준 기간(현재 결과 기간 중, 기본은 시작이 가장 늦은 기간)·구역 ID·수거함 ID(정확히 일치)로
 * 최신 상태·시간대 집계를 조회한다. 현재 결과가 없으면 조회 요청 없이 빈 안내를 보인다.
 */
export function ResultRowsCard() {
  const titleId = useId();
  const active = useActiveResultsQuery();
  const data = active.currentData ?? (active.isFetching ? active.data : undefined);

  let body: ReactNode;
  if (data) {
    body =
      data.periods.length === 0 ? (
        <p className="dashboard-notice dashboard-notice--block">{RESULTS_MESSAGES.rowsEmpty}</p>
      ) : (
        <RowSearch periods={data.periods} />
      );
  } else if (active.isError) {
    body = <ErrorNotice onRetry={() => void active.refetch()} retrying={active.isFetching} />;
  } else {
    body = <DelayedSpinner label={RESULTS_MESSAGES.rowsLoading} />;
  }

  return (
    <section className="dashboard-card" aria-labelledby={titleId}>
      <h2 id={titleId}>{RESULTS_MESSAGES.rowsTitle}</h2>
      {body}
    </section>
  );
}
