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
import type { DashboardBin, DashboardHourlyPoint } from '../../api/types';
import { CHART_COLORS, THRESHOLD_DASH, TOOLTIP_CONTENT_STYLE } from './chartTheme';
import { DASHBOARD_MESSAGES } from './dashboardMessages';
import { binLabel, formatCount, formatPercent, hourLabel, hourStartsOf } from './format';

const CHART_HEIGHT = 300;
const CHART_INITIAL_WIDTH = 720;
const Y_TICKS = [0, 20, 40, 60, 80, 100];

type ChartBin = Pick<DashboardBin, 'bin_id' | 'bin_name' | 'threshold_pct'>;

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

function chartSummary(bin: ChartBin, rows: HourRow[]): string {
  const observed = rows.flatMap((row) => (row.avg === null ? [] : [row.avg]));
  const range =
    observed.length > 0
      ? ` 최고 ${formatPercent(Math.max(...observed))}, 최저 ${formatPercent(Math.min(...observed))}.`
      : '';
  return `${binLabel(bin)}의 시간대별 평균 적재율 꺾은선 차트. ${rows.length}개 시간대 중 ${observed.length}개 시간대에 관측이 있습니다.${range} 경보 기준 ${formatPercent(bin.threshold_pct)}.`;
}

interface BinHourlyChartProps {
  bin: ChartBin;
  points: readonly DashboardHourlyPoint[];
  periodStart: string;
}

/**
 * 선택 수거함의 시간대별 평균 적재율(차트 2, R-10·R-11). 대시보드 차트 2와 수거함 상세(S4)가 함께 쓴다.
 * 12개 정시를 모두 두고 관측이 없는 시간대는 선을 끊는다. 경보 기준은 점선과 글자로 보이고,
 * 같은 값을 '표로 보기' 표로도 제공한다.
 */
export function BinHourlyChart({ bin, points, periodStart }: BinHourlyChartProps) {
  const rows = hourRows(periodStart, points);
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
            <XAxis
              dataKey="label"
              stroke={CHART_COLORS.axisLine}
              tick={{ fontSize: 12, fill: CHART_COLORS.axis }}
            />
            <YAxis
              domain={[0, 100]}
              ticks={Y_TICKS}
              allowDataOverflow
              tickFormatter={(value: number) => `${value}%`}
              stroke={CHART_COLORS.axisLine}
              tick={{ fontSize: 12, fill: CHART_COLORS.axis }}
            />
            <Tooltip
              formatter={(value) => [formatPercent(Number(value)), '평균 적재율']}
              contentStyle={TOOLTIP_CONTENT_STYLE}
            />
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
              dot={{ r: 4, fill: CHART_COLORS.primary, strokeWidth: 0 }}
              activeDot={{ r: 5, fill: CHART_COLORS.primary, stroke: CHART_COLORS.surface, strokeWidth: 2 }}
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
