import { useId } from 'react';
import type { DashboardPeriod } from '../../api/types';
import { formatMinute } from './format';

interface QuickPeriodsProps {
  periods: readonly DashboardPeriod[];
  /** 입력란의 기간 시작(올바르지 않으면 null). 같은 기간 버튼을 눌린 상태로 보인다. */
  selectedPeriodStart: string | null;
  onChoose: (periodStart: string) => void;
}

/** 반영된 기간 빠른 선택 버튼. 누르면 입력란만 채우고 조회는 하지 않는다(대시보드·수거함 목록 공용). */
export function QuickPeriods({ periods, selectedPeriodStart, onChoose }: QuickPeriodsProps) {
  const labelId = useId();
  if (periods.length === 0) return null;
  return (
    <div className="quick-periods" role="group" aria-labelledby={labelId}>
      <span id={labelId} className="quick-periods__label">
        반영된 기간 빠른 선택
      </span>
      {periods.map((item) => (
        <button
          key={item.period_start}
          type="button"
          className="button button--secondary button--small"
          aria-pressed={selectedPeriodStart === item.period_start}
          onClick={() => onChoose(item.period_start)}
        >
          {formatMinute(item.period_start)} ~ {formatMinute(item.period_end)}
        </button>
      ))}
    </div>
  );
}
