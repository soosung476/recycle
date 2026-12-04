import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DashboardZoneSummary } from '../../api/types';
import { mockSuperAdmin } from '../../mocks/fixtures';
import { listBodies, relaxBinsAsyncTimeout } from '../../test/bins';
import { DEFAULT_PERIOD, openDashboard, sectionByTitle } from '../../test/dashboard';
import { waitForPath } from '../../test/renderApp';
import { ZoneOverChartCard } from './ZoneCharts';

relaxBinsAsyncTimeout();

const CHART_TITLE = '구역별 기준 초과 건수';

function zone(zoneId: string, zoneName: string, overCount: number): DashboardZoneSummary {
  return {
    zone_id: zoneId,
    zone_name: zoneName,
    bin_count: 1,
    over_bin_count: 0,
    unknown_bin_count: 0,
    measurement_count: 10,
    over_count: overCount,
    over_rate_pct: overCount * 10,
  };
}

/** 차트 1의 막대(위에서부터 차례대로). 막대는 구역 ID 순이다. */
function bars(card: HTMLElement): SVGPathElement[] {
  return Array.from(card.querySelectorAll<SVGPathElement>('.recharts-bar-rectangle path'));
}

describe('차트 1 구역별 기준 초과 건수: 막대 클릭(S4 권고)', () => {
  // 응답 순서와 달리 화면은 구역 ID 순(PZ001 → PZ002 → PZ003)으로 막대를 그린다.
  const zones = [zone('PZ003', '다', 4), zone('PZ001', '가', 2), zone('PZ002', '나', 7)];

  it('막대를 누르면 그 막대 구역의 ID로 onOpenZoneBins를 부른다(구역 ID 순서 기준)', () => {
    const onOpenZoneBins = vi.fn();
    render(<ZoneOverChartCard zones={zones} zoneNames={new Map()} onOpenZoneBins={onOpenZoneBins} />);
    const card = screen.getByRole('region', { name: CHART_TITLE });
    const rendered = bars(card);
    expect(rendered).toHaveLength(3);
    expect(card.querySelector('.chart')).toHaveClass('chart--clickable');

    fireEvent.click(rendered[1]);
    expect(onOpenZoneBins).toHaveBeenLastCalledWith('PZ002');
    fireEvent.click(rendered[2]);
    expect(onOpenZoneBins).toHaveBeenLastCalledWith('PZ003');
    fireEvent.click(rendered[0]);
    expect(onOpenZoneBins).toHaveBeenLastCalledWith('PZ001');
    expect(onOpenZoneBins).toHaveBeenCalledTimes(3);
  });

  it('초과 0건 구역(막대 없음)이 사이에 있어도 그 뒤 막대는 자기 구역으로 간다', () => {
    const onOpenZoneBins = vi.fn();
    const withZero = [zone('PZ001', '가', 2), zone('PZ002', '나', 0), zone('PZ003', '다', 4)];
    render(<ZoneOverChartCard zones={withZero} zoneNames={new Map()} onOpenZoneBins={onOpenZoneBins} />);
    const rendered = bars(screen.getByRole('region', { name: CHART_TITLE }));
    expect(rendered).toHaveLength(2);

    fireEvent.click(rendered[1]);
    expect(onOpenZoneBins).toHaveBeenLastCalledWith('PZ003');
    fireEvent.click(rendered[0]);
    expect(onOpenZoneBins).toHaveBeenLastCalledWith('PZ001');
  });

  it('수거함 메뉴 권한이 없어 onOpenZoneBins가 없으면 막대를 눌러도 아무 일이 없고 안내도 없다', () => {
    render(<ZoneOverChartCard zones={zones} zoneNames={new Map()} />);
    const card = screen.getByRole('region', { name: CHART_TITLE });

    expect(() => fireEvent.click(bars(card)[0])).not.toThrow();
    expect(card.querySelector('.chart')).not.toHaveClass('chart--clickable');
    expect(within(card).queryByText(/막대를 누르면/)).not.toBeInTheDocument();
  });

  it('관리자 대시보드에서 PZ005 막대를 누르면 /admin/bins로 가서 대시보드 기간·PZ005·전체 탭·1쪽으로 조회한다', async () => {
    const { router } = await openDashboard('/admin/dashboard', mockSuperAdmin);
    const card = sectionByTitle(CHART_TITLE);
    const rendered = bars(card);
    // 15개 구역 중 PZ006(중앙도서관)은 초과 0건이라 막대가 그려지지 않는다.
    expect(rendered).toHaveLength(14);

    // 막대는 구역 ID 순(PZ001~PZ005, PZ007~)이므로 다섯 번째가 PZ005다.
    fireEvent.click(rendered[4]);

    await waitForPath(router, '/admin/bins');
    await waitFor(() => expect(listBodies('admin').length).toBeGreaterThanOrEqual(1));
    expect(listBodies('admin')[0]).toMatchObject({
      period_start: DEFAULT_PERIOD,
      zone_id: 'PZ005',
      tab: 'all',
      page: 1,
    });
  });
});
