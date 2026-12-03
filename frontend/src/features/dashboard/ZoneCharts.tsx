import { useId } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { DashboardZoneSummary } from '../../api/types';
import { CHART_COLORS } from './chartTheme';
import { formatCount, formatPercent, zoneLabel } from './format';

interface ZoneRowsProps {
  zones: readonly DashboardZoneSummary[];
  zoneNames: ReadonlyMap<string, string>;
}

const BAR_ROW_HEIGHT = 32;
const CHART_PADDING = 48;
const CHART_INITIAL_WIDTH = 720;

/** 구역 ID 순으로 정렬한 행(계약도 zone_id 순이지만 화면에서 한 번 더 맞춘다) */
function sortedByZoneId(zones: readonly DashboardZoneSummary[]): DashboardZoneSummary[] {
  return [...zones].sort((a, b) => a.zone_id.localeCompare(b.zone_id));
}

function chartSummary(rows: { label: string; over_count: number }[]): string {
  const top = rows.reduce<{ label: string; over_count: number } | null>(
    (best, row) => (!best || row.over_count > best.over_count ? row : best),
    null,
  );
  const total = rows.reduce((sum, row) => sum + row.over_count, 0);
  const topText = top ? ` 가장 많은 구역은 ${top.label}(${formatCount(top.over_count)}건)입니다.` : '';
  return `구역별 기준 초과 건수 가로 막대 차트. 구역 ${formatCount(rows.length)}개, 합계 ${formatCount(total)}건.${topText}`;
}

/**
 * 차트 1 '구역별 기준 초과 건수'(R-9): 구역별 over_count(건)의 가로 막대 차트.
 * 막대 끝에 값을 글자로 쓰고, 같은 데이터를 '표로 보기' 표로도 제공한다(R-11).
 */
export function ZoneOverChartCard({ zones, zoneNames }: ZoneRowsProps) {
  const titleId = useId();
  const rows = sortedByZoneId(zones).map((zone) => ({
    zone_id: zone.zone_id,
    label: zoneLabel(zoneNames, zone),
    over_count: zone.over_count,
  }));
  const height = rows.length * BAR_ROW_HEIGHT + CHART_PADDING;

  return (
    <section className="dashboard-card" aria-labelledby={titleId}>
      <h2 id={titleId}>구역별 기준 초과 건수</h2>
      <p className="dashboard-card__lead">단위: 건(기간 내 시간대 집계의 초과 관측 합)</p>
      <div className="chart" role="img" aria-label={chartSummary(rows)}>
        <ResponsiveContainer
          width="100%"
          height={height}
          initialDimension={{ width: CHART_INITIAL_WIDTH, height }}
        >
          <BarChart
            data={rows}
            layout="vertical"
            margin={{ top: 8, right: 56, bottom: 8, left: 8 }}
            accessibilityLayer={false}
          >
            <CartesianGrid horizontal={false} stroke={CHART_COLORS.grid} />
            <XAxis
              type="number"
              allowDecimals={false}
              tickFormatter={(value: number) => formatCount(value)}
              stroke={CHART_COLORS.axis}
            />
            <YAxis
              type="category"
              dataKey="label"
              width={240}
              tick={{ fontSize: 12, fill: CHART_COLORS.text }}
              stroke={CHART_COLORS.axis}
            />
            <Tooltip
              formatter={(value) => [`${formatCount(Number(value))}건`, '초과 관측']}
              cursor={{ fill: CHART_COLORS.cursor }}
            />
            <Bar
              dataKey="over_count"
              name="초과 관측(건)"
              fill={CHART_COLORS.primary}
              isAnimationActive={false}
            >
              <LabelList
                dataKey="over_count"
                position="right"
                fill={CHART_COLORS.text}
                formatter={(value) => `${formatCount(Number(value))}건`}
              />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      <details className="chart-table">
        <summary>표로 보기</summary>
        <table className="data-table">
          <caption className="visually-hidden">구역별 기준 초과 건수</caption>
          <thead>
            <tr>
              <th scope="col">구역</th>
              <th scope="col" className="num">
                초과 관측(건)
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.zone_id}>
                <th scope="row">{row.label}</th>
                <td className="num">{formatCount(row.over_count)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}

/**
 * 구역·기간 상세 표(R-9): 구역 ID 순. 실제 0은 0·0.0%로, 초과 관측률이 없으면(유효 관측 0건) '—'로 쓴다.
 */
export function ZoneDetailTableCard({ zones, zoneNames }: ZoneRowsProps) {
  const titleId = useId();
  return (
    <section className="dashboard-card" aria-labelledby={titleId}>
      <h2 id={titleId}>구역·기간 상세</h2>
      <div className="table-scroll">
        <table className="data-table" aria-labelledby={titleId}>
          <thead>
            <tr>
              <th scope="col">구역</th>
              <th scope="col" className="num">
                수거함 수
              </th>
              <th scope="col" className="num">
                현재 초과 수거함(개)
              </th>
              <th scope="col" className="num">
                미확인(개)
              </th>
              <th scope="col" className="num">
                유효 관측(건)
              </th>
              <th scope="col" className="num">
                초과 관측(건)
              </th>
              <th scope="col" className="num">
                초과 관측률(%)
              </th>
            </tr>
          </thead>
          <tbody>
            {sortedByZoneId(zones).map((zone) => (
              <tr key={zone.zone_id}>
                <th scope="row">{zoneLabel(zoneNames, zone)}</th>
                <td className="num">{formatCount(zone.bin_count)}</td>
                <td className="num">{formatCount(zone.over_bin_count)}</td>
                <td className="num">{formatCount(zone.unknown_bin_count)}</td>
                <td className="num">{formatCount(zone.measurement_count)}</td>
                <td className="num">{formatCount(zone.over_count)}</td>
                <td className="num">{formatPercent(zone.over_rate_pct)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
