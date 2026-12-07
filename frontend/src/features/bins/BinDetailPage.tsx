import { skipToken } from '@reduxjs/toolkit/query/react';
import { useId, useMemo, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { toApiError } from '../../api/errors';
import type { ApiError, BinDetail } from '../../api/types';
import { useAppSelector } from '../../app/hooks';
import { DelayedSpinner } from '../../components/DelayedSpinner';
import { ErrorNotice } from '../../components/ErrorNotice';
import { StatusBadge } from '../../components/StatusBadge';
import { binsPathFor, type Area } from '../../routes/paths';
import { selectMenus } from '../auth/authSlice';
import { DASHBOARD_MESSAGES } from '../dashboard/dashboardMessages';
import {
  binLabel,
  formatExcessPct,
  formatPercent,
  NO_VALUE,
  zoneDisplayNames,
  zoneLabel,
} from '../dashboard/format';
import { BinHourlyChart } from '../dashboard/HourlyChart';
import { PeriodMetaItem, UploadMetaItem } from '../dashboard/ResultMeta';
import { BIN_STATUS_LABELS, BIN_STATUS_TONES, binStatusOf } from './binLabels';
import { useBinDetailQuery, useBinFiltersQuery } from './binsApi';
import { BINS_MESSAGES } from './binsMessages';
import { BIN_LIST_RETURN_STATE, selectBinListConditions } from './binsSlice';
import { InspectionCard } from './InspectionCard';
import { BinTypeLabel } from './BinTypeLabel';

const QUERY_OPTIONS = { refetchOnMountOrArgChange: true } as const;

function errorOf(error: unknown): ApiError | null {
  return error ? toApiError(error) : null;
}

/** '센서 최신 상태'(명세 7.5). 미확인은 설명을 보이고 0으로 바꾸지 않는다. */
function SensorCard({ detail }: { detail: BinDetail }) {
  const titleId = useId();
  const { latest, bin } = detail;
  let body: ReactNode;
  if (!latest) {
    body = <p className="dashboard-notice">{DASHBOARD_MESSAGES.noData}</p>;
  } else {
    const status = binStatusOf(latest.is_over_threshold);
    body = (
      <>
        {status === 'unknown' && <p className="dashboard-notice">{BINS_MESSAGES.unknownStatus}</p>}
        <dl className="definition-grid sensor-grid">
          <dt>상태</dt>
          <dd>
            <StatusBadge tone={BIN_STATUS_TONES[status]} label={BIN_STATUS_LABELS[status]} />
          </dd>
          <dt>적재율</dt>
          <dd className="num">{formatPercent(latest.fill_pct)}</dd>
          <dt>경보 기준</dt>
          <dd className="num">{formatPercent(bin.threshold_pct)}</dd>
          <dt>초과 폭</dt>
          <dd className="num">{formatExcessPct(latest.excess_pct)}</dd>
          <dt>측정 시각</dt>
          <dd>{latest.measured_at ?? NO_VALUE}</dd>
          <dt>최근 수거 시각</dt>
          <dd>{latest.last_collected_at ?? NO_VALUE}</dd>
        </dl>
      </>
    );
  }
  return (
    <section className="dashboard-card" aria-labelledby={titleId}>
      <h2 id={titleId}>센서 최신 상태</h2>
      {body}
    </section>
  );
}

function HourlyCard({ detail }: { detail: BinDetail }) {
  const titleId = useId();
  const hasResult = detail.latest !== null || detail.points.length > 0;
  return (
    <section className="dashboard-card" aria-labelledby={titleId}>
      <h2 id={titleId}>시간대별 평균 적재율</h2>
      {hasResult ? (
        <BinHourlyChart bin={detail.bin} points={detail.points} periodStart={detail.period_start} />
      ) : (
        <p className="dashboard-notice">{DASHBOARD_MESSAGES.noData}</p>
      )}
    </section>
  );
}

/**
 * 수거함 상세(S4). 사용자 `/bins/:binId`와 관리자 `/admin/bins/:binId`가 같은 컴포넌트를 쓴다.
 * 접근은 상위 수거함 메뉴의 MenuRoute 판정을 따른다. 기간은 목록 조건의 기간이고,
 * 직접 열어 목록 조건이 없으면 기본 기간(가장 최근 반영)이다.
 */
export function BinDetailPage({ area }: { area: Area }) {
  const { binId = '' } = useParams();
  const titleId = useId();
  const listPath = binsPathFor(area);
  const conditions = useAppSelector((state) => selectBinListConditions(state, area));
  const menus = useAppSelector(selectMenus);

  const filtersQuery = useBinFiltersQuery(area, QUERY_OPTIONS);
  const filters = filtersQuery.data;
  const hasZones = filters ? !(filters.scope === 'assigned' && filters.zones.length === 0) : false;
  const hasPeriods = (filters?.periods.length ?? 0) > 0;
  const periodStart =
    conditions?.periodStart ?? filters?.default_period_start ?? filters?.periods[0]?.period_start ?? null;
  const ready = filters && hasZones && hasPeriods && periodStart !== null;

  const detailQuery = useBinDetailQuery(
    ready ? { area, period_start: periodStart, bin_id: binId } : skipToken,
    QUERY_OPTIONS,
  );
  const detail = detailQuery.currentData;
  const detailError = errorOf(detailQuery.error);
  const zoneNames = useMemo(() => zoneDisplayNames(filters?.zones ?? []), [filters]);

  let title: string = BINS_MESSAGES.detailTitle;
  let content: ReactNode;
  if (!filters) {
    content = filtersQuery.isError ? (
      <ErrorNotice onRetry={() => void filtersQuery.refetch()} retrying={filtersQuery.isFetching} />
    ) : (
      <DelayedSpinner label={BINS_MESSAGES.detailLoading} />
    );
  } else if (!hasZones || !hasPeriods) {
    content = (
      <p className="dashboard-notice dashboard-notice--block">
        {hasZones ? DASHBOARD_MESSAGES.noResults : DASHBOARD_MESSAGES.noZones}
      </p>
    );
  } else if (detail) {
    title = binLabel(detail.bin);
    content = (
      <>
        <dl className="dashboard-meta">
          <div className="dashboard-meta__item">
            <dt>구역</dt>
            <dd>{zoneLabel(zoneNames, detail.bin)}</dd>
          </div>
          <div className="dashboard-meta__item">
            <dt>유형</dt>
            <dd>
              <BinTypeLabel type={detail.bin.bin_type} />
            </dd>
          </div>
          <PeriodMetaItem periodStart={detail.period_start} periodEnd={detail.period_end} />
          <UploadMetaItem files={detail.files} />
        </dl>
        <div className="bin-detail-grid">
          <SensorCard detail={detail} />
          <InspectionCard
            key={detail.bin.bin_id}
            area={area}
            binId={detail.bin.bin_id}
            inspection={detail.inspection}
            menus={menus}
            onConflict={() => void detailQuery.refetch()}
          />
        </div>
        <HourlyCard detail={detail} />
      </>
    );
  } else if (detailError?.status === 404) {
    content = (
      <div className="dashboard-notice dashboard-notice--block">
        <p className="not-found__message">{BINS_MESSAGES.notFound}</p>
        <p>
          <Link to={listPath} state={BIN_LIST_RETURN_STATE}>
            {BINS_MESSAGES.goToList}
          </Link>
        </p>
      </div>
    );
  } else if (detailError) {
    content = (
      <ErrorNotice onRetry={() => void detailQuery.refetch()} retrying={detailQuery.isFetching} />
    );
  } else {
    content = <DelayedSpinner label={BINS_MESSAGES.detailLoading} />;
  }

  return (
    <section className="page page--dashboard page--bin-detail" aria-labelledby={titleId}>
      <p className="back-link-row">
        <Link to={listPath} state={BIN_LIST_RETURN_STATE} className="back-link">
          <span aria-hidden="true">← </span>
          {BINS_MESSAGES.backToList}
        </Link>
      </p>
      <div className="dashboard-header">
        <h1 id={titleId}>{title}</h1>
      </div>
      {content}
    </section>
  );
}
