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
import { useMediaQuery } from '../../lib/useMediaQuery';
import { BAR_THICKNESS, CHART_COLORS, HORIZONTAL_BAR_RADIUS, TOOLTIP_CONTENT_STYLE } from './chartTheme';
import { formatCount, formatPercent, zoneLabel } from './format';

interface ZoneRowsProps {
  zones: readonly DashboardZoneSummary[];
  zoneNames: ReadonlyMap<string, string>;
  /**
   * 그 구역의 수거함 목록으로 가기(결과 탐색, S4). 수거함 메뉴 권한이 없으면 넘기지 않아 연결을 숨긴다.
   */
  onOpenZoneBins?: (zoneId: string) => void;
}

/** 표의 행 동작 칸('수거함 목록 보기'). 값 칸이 아니라는 표시로 class를 붙인다. */
export const ROW_ACTION_CLASS = 'data-table__action';

const BAR_ROW_HEIGHT = 32;
/** 좁은 화면에서는 구역 이름이 세 줄까지 접히므로 행을 높인다. */
const BAR_ROW_HEIGHT_NARROW = 46;
const CHART_PADDING = 48;
const CHART_INITIAL_WIDTH = 720;
/** 구역 이름 칸 너비. 좁은 화면(768px 이하)에서는 줄여서 막대 자리를 남기고 이름은 두 줄까지 접는다. */
const ZONE_LABEL_WIDTH = 240;
const ZONE_LABEL_WIDTH_NARROW = 128;
const NARROW_QUERY = '(max-width: 768px)';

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
export function ZoneOverChartCard({ zones, zoneNames, onOpenZoneBins }: ZoneRowsProps) {
  const titleId = useId();
  const narrow = useMediaQuery(NARROW_QUERY);
  const labelWidth = narrow ? ZONE_LABEL_WIDTH_NARROW : ZONE_LABEL_WIDTH;
  const rows = sortedByZoneId(zones).map((zone) => ({
    zone_id: zone.zone_id,
    label: zoneLabel(zoneNames, zone),
    over_count: zone.over_count,
  }));
  const height = rows.length * (narrow ? BAR_ROW_HEIGHT_NARROW : BAR_ROW_HEIGHT) + CHART_PADDING;

  return (
    <section className="dashboard-card" aria-labelledby={titleId}>
      <h2 id={titleId}>구역별 기준 초과 건수</h2>
      <p className="dashboard-card__lead">단위: 건(기간 내 시간대 집계의 초과 관측 합)</p>
      {onOpenZoneBins && (
        <p className="chart-hint">막대를 누르면 그 구역의 수거함 목록으로 이동합니다.</p>
      )}
      <div
        className={onOpenZoneBins ? 'chart chart--clickable' : 'chart'}
        role="img"
        aria-label={chartSummary(rows)}
      >
        <ResponsiveContainer
          width="100%"
          height={height}
          initialDimension={{ width: CHART_INITIAL_WIDTH, height }}
        >
          <BarChart
            data={rows}
            layout="vertical"
            margin={{ top: 8, right: narrow ? 44 : 56, bottom: 8, left: narrow ? 0 : 8 }}
            accessibilityLayer={false}
          >
            <CartesianGrid horizontal={false} stroke={CHART_COLORS.grid} />
            <XAxis
              type="number"
              allowDecimals={false}
              tickFormatter={(value: number) => formatCount(value)}
              stroke={CHART_COLORS.axisLine}
              tick={{ fontSize: 12, fill: CHART_COLORS.axis }}
            />
            <YAxis
              type="category"
              dataKey="label"
              width={labelWidth}
              tick={{ fontSize: narrow ? 11 : 12, fill: CHART_COLORS.text, width: labelWidth - 8 }}
              stroke={CHART_COLORS.axisLine}
            />
            <Tooltip
              formatter={(value) => [`${formatCount(Number(value))}건`, '초과 관측']}
              cursor={{ fill: CHART_COLORS.cursor }}
              contentStyle={TOOLTIP_CONTENT_STYLE}
            />
            <Bar
              dataKey="over_count"
              name="초과 관측(건)"
              fill={CHART_COLORS.primary}
              radius={HORIZONTAL_BAR_RADIUS}
              maxBarSize={BAR_THICKNESS}
              isAnimationActive={false}
              onClick={(_bar, index) => {
                const row = rows[index];
                if (row && onOpenZoneBins) onOpenZoneBins(row.zone_id);
              }}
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
 * 수거함 메뉴 권한이 있으면 행마다 '수거함 목록 보기'를 둔다(결과 탐색, S4).
 */
export function ZoneDetailTableCard({ zones, zoneNames, onOpenZoneBins }: ZoneRowsProps) {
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
              {onOpenZoneBins && (
                <th scope="col" className={ROW_ACTION_CLASS}>
                  수거함
                </th>
              )}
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
                {onOpenZoneBins && (
                  <td className={ROW_ACTION_CLASS}>
                    <button
                      type="button"
                      className="button button--secondary button--small"
                      onClick={() => onOpenZoneBins(zone.zone_id)}
                    >
                      수거함 목록 보기{' '}
                      <span className="visually-hidden">({zoneLabel(zoneNames, zone)})</span>
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
