import { skipToken } from '@reduxjs/toolkit/query/react';
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { isTransientError, toApiError } from '../../api/errors';
import type { ApiError, DashboardBin, DashboardFilters, DashboardSummary } from '../../api/types';
import { useAppDispatch, useAppSelector } from '../../app/hooks';
import { DelayedSpinner } from '../../components/DelayedSpinner';
import { ErrorNotice } from '../../components/ErrorNotice';
import { binDetailPathFor, binsPathFor, findMenuByPath, type Area } from '../../routes/paths';
import { selectMenus } from '../auth/authSlice';
import { binListSetFromDashboard } from '../bins/binsSlice';
import { BinHourlyCard } from './BinHourlyCard';
import {
  DASHBOARD_REFRESH_INTERVAL_MS,
  useDashboardBinHourlyQuery,
  useDashboardFiltersQuery,
  useDashboardSummaryQuery,
} from './dashboardApi';
import { DASHBOARD_MESSAGES } from './dashboardMessages';
import {
  binSelected,
  comparePeriodApplied,
  conditionsApplied,
  conditionsInitialized,
  defaultComparePeriodStart,
  selectDashboardConditions,
  type DashboardConditions,
} from './dashboardSlice';
import { formatClockKst, NO_VALUE, zoneDisplayNames } from './format';
import { KpiCards } from './KpiCards';
import { PeriodComparisonCard } from './PeriodComparisonCard';
import { QueryConditionsCard } from './QueryConditionsCard';
import { PeriodMetaItem, UploadMetaItem } from './ResultMeta';
import { ZoneDetailTableCard, ZoneOverChartCard } from './ZoneCharts';

/** 화면에 있는 동안 1분마다 다시 부르고, 다시 열면(마운트) 바로 다시 부른다(U11). */
const QUERY_OPTIONS = {
  pollingInterval: DASHBOARD_REFRESH_INTERVAL_MS,
  refetchOnMountOrArgChange: true,
} as const;

const EMPTY_BINS: readonly DashboardBin[] = [];

/** 오류를 화면 오류로. 없으면 null */
function errorOf(error: unknown): ApiError | null {
  return error ? toApiError(error) : null;
}

/** 입력란에 붙일 수 있는 조건 오류(400 등)인지. 네트워크·5xx는 다시 시도 안내로 보인다. */
function isConditionError(error: ApiError | null): boolean {
  return error !== null && !isTransientError(error) && error.status === 400;
}

interface BaseInfoProps {
  conditions: DashboardConditions;
  summary: DashboardSummary | undefined;
  lastLoadedAt: number | undefined;
}

/** 기준 정보(R-8): 기준 기간, 결과 파일별 업로드 시각, 마지막으로 불러온 시각, 자동 새로 고침 안내 */
function BaseInfo({ conditions, summary, lastLoadedAt }: BaseInfoProps) {
  return (
    <dl className="dashboard-meta">
      <PeriodMetaItem periodStart={conditions.periodStart} periodEnd={summary?.period_end} />
      <UploadMetaItem files={summary?.result?.files ?? []} />
      <div className="dashboard-meta__item">
        <dt>마지막으로 불러온 시각</dt>
        <dd>{lastLoadedAt ? formatClockKst(lastLoadedAt) : NO_VALUE}</dd>
      </div>
      <p className="dashboard-meta__auto">{DASHBOARD_MESSAGES.autoRefresh}</p>
    </dl>
  );
}

/**
 * 대시보드(S3). 관리자 `/admin/dashboard`와 사용자 `/dashboard`가 같은 컴포넌트를 쓰고 영역만 다르다.
 * 순서: 제목·기준 정보 → 조회 조건 → KPI 2개 → 기간 비교 → 차트 1·구역별 상세 표 → 차트 2.
 */
export function DashboardPage({ area }: { area: Area }) {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const titleId = useId();
  const conditions = useAppSelector((state) => selectDashboardConditions(state, area));
  const menus = useAppSelector(selectMenus);
  const [refreshing, setRefreshing] = useState(false);
  // 결과 탐색(S4): 그 영역의 수거함 메뉴 권한이 있을 때만 목록·상세 연결을 보인다.
  const binsPath = binsPathFor(area);
  const canOpenBins = findMenuByPath(menus, binsPath) !== null;

  const filtersQuery = useDashboardFiltersQuery(area, QUERY_OPTIONS);
  const filters: DashboardFilters | undefined = filtersQuery.data;
  const hasZones = filters ? !(filters.scope === 'assigned' && filters.zones.length === 0) : false;
  const hasPeriods = (filters?.periods.length ?? 0) > 0;
  const active = conditions && filters && hasZones && hasPeriods ? conditions : null;

  // 처음 열면 가장 최근 반영 기간(R3)과 전체 구역으로 시작한다. 이후 새로 고침으로 기본 기간이 바뀌어도
  // 이미 적용된 조건은 그대로 둔다(R-7).
  useEffect(() => {
    if (!filters || conditions || !hasZones || !hasPeriods) return;
    const periodStart = filters.default_period_start ?? filters.periods[0].period_start;
    dispatch(
      conditionsInitialized({
        area,
        periodStart,
        comparePeriodStart: defaultComparePeriodStart(filters.periods, periodStart),
      }),
    );
  }, [area, conditions, dispatch, filters, hasPeriods, hasZones]);

  const summaryArgs = active
    ? { area, period_start: active.periodStart, zone_id: active.zoneId }
    : skipToken;
  const summaryQuery = useDashboardSummaryQuery(summaryArgs, QUERY_OPTIONS);
  const summary = summaryQuery.currentData;
  const summaryError = errorOf(summaryQuery.error);

  const compareArgs =
    active && active.comparePeriodStart && active.comparePeriodStart !== active.periodStart
      ? { area, period_start: active.comparePeriodStart, zone_id: active.zoneId }
      : skipToken;
  const compareQuery = useDashboardSummaryQuery(compareArgs, QUERY_OPTIONS);
  const compareError = errorOf(compareQuery.error);

  const bins = summary?.result?.bins ?? EMPTY_BINS;
  const storedBinId = active?.binId ?? null;
  const selectedBinId =
    storedBinId && bins.some((bin) => bin.bin_id === storedBinId)
      ? storedBinId
      : (bins[0]?.bin_id ?? null);
  const binArgs =
    active && summary?.result && selectedBinId
      ? { area, period_start: active.periodStart, bin_id: selectedBinId }
      : skipToken;
  const binQuery = useDashboardBinHourlyQuery(binArgs, QUERY_OPTIONS);

  // 조건이 바뀌어 고른 수거함이 새 목록에 없으면 첫 수거함으로 바꿔 둔다(R-10).
  useEffect(() => {
    if (!active || !summary?.result || selectedBinId === active.binId) return;
    dispatch(binSelected({ area, binId: selectedBinId }));
  }, [active, area, dispatch, selectedBinId, summary]);

  const zoneNames = useMemo(() => zoneDisplayNames(filters?.zones ?? []), [filters]);

  function applyConditions(periodStart: string, zoneId: string | null) {
    if (!active || !filters) return;
    if (periodStart === active.periodStart && zoneId === active.zoneId) {
      // 같은 조건으로 다시 조회하면 지금 값을 다시 부른다.
      void summaryQuery.refetch();
      if (compareArgs !== skipToken) void compareQuery.refetch();
      return;
    }
    dispatch(
      conditionsApplied({
        area,
        periodStart,
        zoneId,
        defaultComparePeriodStart: defaultComparePeriodStart(filters.periods, periodStart),
      }),
    );
  }

  function applyCompare(comparePeriodStart: string) {
    if (!active) return;
    if (comparePeriodStart === active.comparePeriodStart) {
      if (compareArgs !== skipToken) void compareQuery.refetch();
      return;
    }
    dispatch(comparePeriodApplied({ area, comparePeriodStart }));
  }

  /** 그 구역의 수거함 목록으로: 목록 조건을 대시보드 적용 기간·그 구역·'전체' 탭·1쪽으로 맞추고 이동한다. */
  function openZoneBins(zoneId: string) {
    if (!active) return;
    dispatch(binListSetFromDashboard({ area, periodStart: active.periodStart, zoneId }));
    void navigate(binsPath);
  }

  /** 차트 2 선택 수거함의 상세로: 목록 조건을 대시보드 기간·그 수거함의 구역·'전체' 탭으로 맞춘다. */
  function prepareBinDetail(bin: DashboardBin) {
    if (!active) return;
    dispatch(binListSetFromDashboard({ area, periodStart: active.periodStart, zoneId: bin.zone_id }));
  }

  /** '지금 새로 고침': 현재 조건의 쿼리를 모두 즉시 다시 부른다. 그동안 기존 값은 그대로 둔다. */
  async function refreshNow() {
    if (refreshing) return;
    setRefreshing(true);
    const pending: PromiseLike<unknown>[] = [filtersQuery.refetch()];
    if (summaryArgs !== skipToken) pending.push(summaryQuery.refetch());
    if (compareArgs !== skipToken) pending.push(compareQuery.refetch());
    if (binArgs !== skipToken) pending.push(binQuery.refetch());
    await Promise.allSettled(pending);
    setRefreshing(false);
  }

  // 성공한 뒤 다시 불러오기가 실패하면 마지막 성공 값을 두고 위에 오류 안내를 보인다(R-13 ⑦).
  // 다시 시도 중(실패한 조회 중 하나라도 다시 불러오는 중)에는 버튼을 잠근다.
  const staleFailures = [
    filters && filtersQuery.isError ? filtersQuery : null,
    summary && summaryQuery.isError ? summaryQuery : null,
    compareQuery.currentData && compareQuery.isError ? compareQuery : null,
  ].filter((query) => query !== null);
  const staleNotice =
    staleFailures.length > 0 ? (
      <ErrorNotice
        message={DASHBOARD_MESSAGES.staleLoadFailed}
        onRetry={() => staleFailures.forEach((query) => void query.refetch())}
        retrying={staleFailures.some((query) => query.isFetching)}
      />
    ) : null;

  // 처음 불러오는 동안(filters → 조건 초기화 → summary)의 스피너는 화면의 한 자리(content 뒤)에만 둔다.
  // 단계가 바뀌어도 같은 스피너가 이어져 300ms 지연이 처음부터 다시 시작하거나 깜빡이지 않는다.
  let loading = false;
  let content: ReactNode = null;
  if (!filters) {
    if (filtersQuery.isError) {
      content = (
        <ErrorNotice
          onRetry={() => void filtersQuery.refetch()}
          retrying={filtersQuery.isFetching}
        />
      );
    } else {
      loading = true;
    }
  } else if (!hasZones || !hasPeriods) {
    // 담당 구역이 없거나(K6) 반영된 결과가 없으면 안내만 보이고 summary를 부르지 않는다.
    content = (
      <>
        {staleNotice}
        <p className="dashboard-notice dashboard-notice--block">
          {hasZones ? DASHBOARD_MESSAGES.noResults : DASHBOARD_MESSAGES.noZones}
        </p>
      </>
    );
  } else if (!active) {
    loading = true;
  } else {
    let dataArea: ReactNode = null;
    if (summary) {
      const result = summary.result;
      const noData = <p className="dashboard-notice dashboard-notice--block">{DASHBOARD_MESSAGES.noData}</p>;
      dataArea = (
        <>
          {result ? <KpiCards result={result} /> : noData}
          <PeriodComparisonCard
            key={active.comparePeriodStart ?? ''}
            periodStart={active.periodStart}
            comparePeriodStart={active.comparePeriodStart}
            selected={summary}
            compare={{
              data: compareQuery.currentData,
              error: compareError,
              isFetching: compareQuery.isFetching,
              onRetry: () => void compareQuery.refetch(),
            }}
            onApply={applyCompare}
          />
          {result ? (
            <>
              <ZoneOverChartCard
                zones={result.zones}
                zoneNames={zoneNames}
                onOpenZoneBins={canOpenBins ? openZoneBins : undefined}
              />
              <ZoneDetailTableCard
                zones={result.zones}
                zoneNames={zoneNames}
                onOpenZoneBins={canOpenBins ? openZoneBins : undefined}
              />
            </>
          ) : (
            noData
          )}
          <BinHourlyCard
            periodStart={active.periodStart}
            bins={bins}
            zoneNames={zoneNames}
            selectedBinId={selectedBinId}
            onSelectBin={(binId) => dispatch(binSelected({ area, binId }))}
            query={{
              data: binQuery.currentData,
              error: errorOf(binQuery.error),
              isFetching: binQuery.isFetching,
              lastLoadedAt: binQuery.fulfilledTimeStamp,
              onRetry: () => void binQuery.refetch(),
            }}
            detailLink={
              canOpenBins
                ? { pathFor: (binId) => binDetailPathFor(area, binId), onOpen: prepareBinDetail }
                : undefined
            }
          />
        </>
      );
    } else if (summaryError && isConditionError(summaryError)) {
      dataArea = (
        <p className="dashboard-notice dashboard-notice--block">{DASHBOARD_MESSAGES.checkConditions}</p>
      );
    } else if (summaryError) {
      dataArea = (
        <ErrorNotice onRetry={() => void summaryQuery.refetch()} retrying={summaryQuery.isFetching} />
      );
    } else {
      loading = true;
    }

    content = (
      <>
        <BaseInfo
          conditions={active}
          summary={summary}
          lastLoadedAt={summaryQuery.fulfilledTimeStamp}
        />
        {staleNotice}
        <QueryConditionsCard
          zones={filters.zones}
          zoneNames={zoneNames}
          periods={filters.periods}
          conditions={active}
          serverError={isConditionError(summaryError) ? summaryError : null}
          onApply={applyConditions}
        />
        {dataArea !== null && <div className="dashboard-data">{dataArea}</div>}
      </>
    );
  }

  return (
    <section className="page page--dashboard" aria-labelledby={titleId}>
      <div className="dashboard-header">
        <h1 id={titleId}>대시보드</h1>
        <button
          type="button"
          className="button button--secondary"
          onClick={() => void refreshNow()}
          disabled={refreshing}
        >
          {refreshing ? DASHBOARD_MESSAGES.refreshing : DASHBOARD_MESSAGES.refresh}
        </button>
      </div>
      {content}
      {loading && <DelayedSpinner label={DASHBOARD_MESSAGES.loading} />}
    </section>
  );
}
