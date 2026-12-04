import { useId } from 'react';
import type { DashboardResult } from '../../api/types';
import { formatCount, formatPercent } from './format';

interface KpiCardProps {
  title: string;
  value: number;
  /** 단위 글자(개·건). 두 KPI의 단위를 글자로 구분한다(명세 4절 '지표를 표시할 때 주의할 점'). */
  unit: string;
  note: string;
}

function KpiCard({ title, value, unit, note }: KpiCardProps) {
  const titleId = useId();
  return (
    <section className="dashboard-card kpi" aria-labelledby={titleId}>
      <h2 id={titleId} className="kpi__title">
        {title}
      </h2>
      <p className="kpi__value">
        <span className="kpi__number">{formatCount(value)}</span>
        <span className="kpi__unit">{unit}</span>
      </p>
      <p className="kpi__note">{note}</p>
    </section>
  );
}

/**
 * KPI 2개(R-8).
 * - KPI 1 '현재 기준 초과 수거함': 기간 종료 시점 최신 상태의 초과 수거함 수(개)
 * - KPI 2 '기간 내 초과 관측': 시간대 집계의 초과 관측 건수 합(건)
 */
export function KpiCards({ result }: { result: DashboardResult }) {
  return (
    <div className="kpi-grid">
      <KpiCard
        title="현재 기준 초과 수거함"
        value={result.over_bin_count}
        unit="개"
        note={`기간 종료 시점 최신 상태 · 전체 ${formatCount(result.bin_count)}개 중 · 미확인 ${formatCount(result.unknown_bin_count)}개 제외`}
      />
      <KpiCard
        title="기간 내 초과 관측"
        value={result.over_count}
        unit="건"
        note={`유효 관측 ${formatCount(result.measurement_count)}건 · 초과 관측률 ${formatPercent(result.over_rate_pct)}`}
      />
    </div>
  );
}
