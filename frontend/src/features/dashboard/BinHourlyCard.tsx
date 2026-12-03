import { useId, type ReactNode } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { isTransientError } from '../../api/errors';
import type { ApiError, DashboardBin, DashboardBinHourly, DashboardHourlyPoint } from '../../api/types';
import { DelayedSpinner } from '../../components/DelayedSpinner';
import { ErrorNotice } from '../../components/ErrorNotice';
import { FormSelectField } from '../../components/form/FormSelectField';
import { CHART_COLORS, THRESHOLD_DASH } from './chartTheme';
import { DASHBOARD_MESSAGES } from './dashboardMessages';
import {
  formatClockKst,
  formatCount,
  formatPercent,
  hourLabel,
  hourStartsOf,
  zoneLabel,
} from './format';

const CHART_HEIGHT = 300;
const CHART_INITIAL_WIDTH = 720;
const Y_TICKS = [0, 20, 40, 60, 80, 100];

export interface BinHourlyQueryState {
  /** 현재 선택 수거함의 응답(수거함·기간이 바뀌면 새 응답 전까지 없다) */
  data: DashboardBinHourly | undefined;
  error: ApiError | null;
  isFetching: boolean;
  /** 이 응답을 마지막으로 성공해 불러온 시각(epoch 밀리초). 다시 불러오기가 실패해도 바뀌지 않는다. */
  lastLoadedAt: number | undefined;
  onRetry: () => void;
}

interface BinHourlyCardProps {
  periodStart: string;
  bins: readonly DashboardBin[];
  zoneNames: ReadonlyMap<string, string>;
  selectedBinId: string | null;
  onSelectBin: (binId: string) => void;
  query: BinHourlyQueryState;
}

interface HourRow {
  hourStart: string;
  label: string;
  /** 관측이 없으면 null(끊긴 구간). 0으로 바꾸지 않는다. */
  avg: number | null;
  point: DashboardHourlyPoint | null;
}

/** 조회 기간의 12개 정시. 점이 없거나 measurement_count가 0인 시간대는 관측 없음이다. */
function hourRows(periodStart: string, points: readonly DashboardHourlyPoint[]): HourRow[] {
  const byHour = new Map(points.map((point) => [point.hour_start, point]));
  return hourStartsOf(periodStart).map((hourStart) => {
    const point = byHour.get(hourStart);
    const observed = point && point.measurement_count > 0 ? point : null;
    return { hourStart, label: hourLabel(hourStart), avg: observed?.avg_fill_pct ?? null, point: observed };
  });
}

/** 같은 구역 표시명끼리 묶는다(optgroup). 목록 순서(zone_id, bin_id)를 그대로 따른다. */
function groupByZone(bins: readonly DashboardBin[], zoneNames: ReadonlyMap<string, string>) {
  const groups: { zoneId: string; label: string; bins: DashboardBin[] }[] = [];
  for (const bin of bins) {
    const last = groups.at(-1);
    if (last && last.zoneId === bin.zone_id) last.bins.push(bin);
    else groups.push({ zoneId: bin.zone_id, label: zoneLabel(zoneNames, bin), bins: [bin] });
  }
  return groups;
}

function binLabel(bin: Pick<DashboardBin, 'bin_id' | 'bin_name'>): string {
  return `${bin.bin_name} (${bin.bin_id})`;
}

/** 다시 불러오기 실패 안내. 이 차트를 마지막으로 불러온 시각을 함께 보인다. */
function staleBinMessage(lastLoadedAt: number | undefined): string {
  if (lastLoadedAt === undefined) return DASHBOARD_MESSAGES.staleLoadFailed;
  return `${DASHBOARD_MESSAGES.staleLoadFailed} (${DASHBOARD_MESSAGES.chartLoadedAt} ${formatClockKst(lastLoadedAt)})`;
}

function chartSummary(bin: DashboardBin, rows: HourRow[]): string {
  const observed = rows.flatMap((row) => (row.avg === null ? [] : [row.avg]));
  const range =
    observed.length > 0
      ? ` 최고 ${formatPercent(Math.max(...observed))}, 최저 ${formatPercent(Math.min(...observed))}.`
      : '';
  return `${binLabel(bin)}의 시간대별 평균 적재율 꺾은선 차트. ${rows.length}개 시간대 중 ${observed.length}개 시간대에 관측이 있습니다.${range} 경보 기준 ${formatPercent(bin.threshold_pct)}.`;
}

function HourlyChart({ data, periodStart }: { data: DashboardBinHourly; periodStart: string }) {
  const rows = hourRows(periodStart, data.points);
  const { bin } = data;
  return (
    <>
      <p className="chart-legend">
        <span className="chart-legend__item">
          <span className="chart-legend__swatch chart-legend__swatch--line" aria-hidden="true" />
          평균 적재율(실선·점)
        </span>
        <span className="chart-legend__item chart-legend__item--warning">
          <span className="chart-legend__swatch chart-legend__swatch--dashed" aria-hidden="true" />
          <span>경보 기준 {formatPercent(bin.threshold_pct)}</span>
          <span>(점선)</span>
        </span>
      </p>
      <div className="chart" role="img" aria-label={chartSummary(bin, rows)}>
        <ResponsiveContainer
          width="100%"
          height={CHART_HEIGHT}
          initialDimension={{ width: CHART_INITIAL_WIDTH, height: CHART_HEIGHT }}
        >
          <LineChart
            data={rows}
            margin={{ top: 16, right: 24, bottom: 8, left: 0 }}
            accessibilityLayer={false}
          >
            <CartesianGrid stroke={CHART_COLORS.grid} />
            <XAxis dataKey="label" stroke={CHART_COLORS.axis} tick={{ fontSize: 12 }} />
            <YAxis
              domain={[0, 100]}
              ticks={Y_TICKS}
              allowDataOverflow
              tickFormatter={(value: number) => `${value}%`}
              stroke={CHART_COLORS.axis}
              tick={{ fontSize: 12 }}
            />
            <Tooltip formatter={(value) => [formatPercent(Number(value)), '평균 적재율']} />
            <ReferenceLine
              y={bin.threshold_pct}
              stroke={CHART_COLORS.warning}
              strokeDasharray={THRESHOLD_DASH}
              strokeWidth={2}
              ifOverflow="extendDomain"
              label={{ value: '경보 기준', position: 'insideTopRight', fill: CHART_COLORS.warning, fontSize: 12 }}
            />
            <Line
              type="linear"
              dataKey="avg"
              name="평균 적재율"
              stroke={CHART_COLORS.primary}
              strokeWidth={2}
              dot={{ r: 3, fill: CHART_COLORS.primary }}
              connectNulls={false}
              isAnimationActive={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <details className="chart-table">
        <summary>표로 보기</summary>
        <table className="data-table">
          <caption className="visually-hidden">{binLabel(bin)} 시간대별 평균 적재율</caption>
          <thead>
            <tr>
              <th scope="col">시간대</th>
              <th scope="col" className="num">
                유효 관측(건)
              </th>
              <th scope="col" className="num">
                초과 관측(건)
              </th>
              <th scope="col" className="num">
                평균 적재율(%)
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.hourStart}>
                <th scope="row">{row.label}</th>
                {row.point ? (
                  <>
                    <td className="num">{formatCount(row.point.measurement_count)}</td>
                    <td className="num">{formatCount(row.point.over_count)}</td>
                    <td className="num">{formatPercent(row.point.avg_fill_pct)}</td>
                  </>
                ) : (
                  <td colSpan={3} className="chart-table__empty">
                    {DASHBOARD_MESSAGES.noObservation}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </>
  );
}

/**
 * 차트 2 '선택 수거함의 시간대별 평균 적재율'(R-10·R-11). 수거함을 바꾸면 '조회' 없이 바로 다시 부른다.
 * 불러오기·오류·빈 결과는 이 카드 안에서만 보여 주고 다른 영역에 영향을 주지 않는다.
 */
export function BinHourlyCard({
  periodStart,
  bins,
  zoneNames,
  selectedBinId,
  onSelectBin,
  query,
}: BinHourlyCardProps) {
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const fieldError =
    query.error && !isTransientError(query.error) && query.error.field === 'bin_id'
      ? query.error.message
      : undefined;

  let content: ReactNode;
  if (bins.length === 0 || !selectedBinId) {
    content = <p className="dashboard-notice">{DASHBOARD_MESSAGES.noData}</p>;
  } else if (query.data) {
    // 성공한 뒤 다시 불러오기(1분 자동·지금 새로 고침)가 실패하면 마지막 성공 차트·표와 그 시각을 그대로 두고
    // 이 카드 안에 오류 안내와 다시 시도를 보인다(R-10·R-13 ⑦). 다른 영역에는 영향을 주지 않는다.
    content = (
      <>
        {query.error && (
          <ErrorNotice
            message={staleBinMessage(query.lastLoadedAt)}
            onRetry={query.onRetry}
            retrying={query.isFetching}
          />
        )}
        <HourlyChart data={query.data} periodStart={periodStart} />
      </>
    );
  } else if (query.error && fieldError) {
    content = <p className="dashboard-notice">{DASHBOARD_MESSAGES.checkConditions}</p>;
  } else if (query.error) {
    content = <ErrorNotice onRetry={query.onRetry} retrying={query.isFetching} />;
  } else {
    content = <DelayedSpinner label="수거함 추이를 불러오는 중입니다" />;
  }

  return (
    <section className="dashboard-card" aria-labelledby={titleId}>
      <h2 id={titleId}>선택 수거함의 시간대별 평균 적재율</h2>
      {bins.length > 0 && selectedBinId && (
        <div className="bin-select">
          <FormSelectField
            id={`${idPrefix}-bin`}
            label="수거함"
            value={selectedBinId}
            error={fieldError}
            onChange={(event) => onSelectBin(event.target.value)}
          >
            {groupByZone(bins, zoneNames).map((group) => (
              <optgroup key={group.zoneId} label={group.label}>
                {group.bins.map((bin) => (
                  <option key={bin.bin_id} value={bin.bin_id}>
                    {binLabel(bin)}
                  </option>
                ))}
              </optgroup>
            ))}
          </FormSelectField>
        </div>
      )}
      {content}
    </section>
  );
}
