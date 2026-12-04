import { act, fireEvent, screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DASHBOARD_PATHS } from '../../api/config';
import type { DashboardFilters } from '../../api/types';
import { mockResultSets, mockZones } from '../../mocks/dashboardData';
import { mockSuperAdmin } from '../../mocks/fixtures';
import { apiUrl } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import { waitForPath } from '../../test/renderApp';
import {
  binHourlyBodies,
  chartTableRows,
  dashboardCalls,
  DEFAULT_PERIOD,
  expectedTotals,
  expectKpis,
  metaValue,
  openDashboard,
  OTHER_PERIOD,
  summaryBodies,
} from '../../test/dashboard';
import { DASHBOARD_REFRESH_INTERVAL_MS } from './dashboardApi';

/** MSW·undici 소켓 정리용으로 흘려 보낼 가짜 시간(팀 교훈: 실제 타이머로 돌리기 전에 흘린다) */
const SOCKET_SETTLE_MS = 10_000;

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** 기본 화면이 다 불러와질 때까지(차트 2 포함) 기다린다. */
async function openLoadedAdminDashboard() {
  const app = await openDashboard('/admin/dashboard', mockSuperAdmin);
  await expect.poll(() => dashboardCalls('admin').binHourly).toBeGreaterThanOrEqual(1);
  await expect.poll(() => summaryBodies('admin').length).toBeGreaterThanOrEqual(2);
  return app;
}

const distinct = (bodies: unknown[]) => new Set(bodies.map((body) => JSON.stringify(body)));

describe('자동 새로 고침(AC-10, 가짜 타이머)', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
  });

  afterEach(async () => {
    await vi.advanceTimersByTimeAsync(SOCKET_SETTLE_MS);
    vi.useRealTimers();
  });

  it('상수는 1분이다', () => {
    expect(DASHBOARD_REFRESH_INTERVAL_MS).toBe(60_000);
  });

  it('(①) 60초가 지나면 filters·summary·bin-hourly를 각각 다시 부르고 적용된 조건(본문)은 같다', async () => {
    await openLoadedAdminDashboard();
    const before = dashboardCalls('admin');
    const summaryBefore = summaryBodies('admin');
    const binBefore = binHourlyBodies('admin');

    // 1분이 되기 직전에는 다시 부르지 않는다.
    await advance(DASHBOARD_REFRESH_INTERVAL_MS - 1_000);
    expect(dashboardCalls('admin')).toEqual(before);

    await advance(1_000);
    await vi.waitFor(() => {
      const after = dashboardCalls('admin');
      expect(after.filters).toBeGreaterThan(before.filters);
      expect(after.summary).toBeGreaterThan(before.summary);
      expect(after.binHourly).toBeGreaterThan(before.binHourly);
    });
    const newSummaries = summaryBodies('admin').slice(summaryBefore.length);
    expect(newSummaries.length).toBeGreaterThanOrEqual(1);
    expect(newSummaries).toContainEqual({ period_start: DEFAULT_PERIOD, zone_id: null });
    for (const body of newSummaries) expect(distinct(summaryBefore)).toContain(JSON.stringify(body));
    const newBins = binHourlyBodies('admin').slice(binBefore.length);
    expect(newBins).toEqual([{ period_start: DEFAULT_PERIOD, bin_id: 'B001' }]);
    expectKpis(expectedTotals(DEFAULT_PERIOD));
  });

  it('(①) 자동 새로 고침에서 bin-hourly만 실패하면 차트 2 카드 안에만 오류를 보이고 마지막 차트·KPI는 그대로다', async () => {
    await openLoadedAdminDashboard();
    const chartTitle = '선택 수거함의 시간대별 평균 적재율';
    const chartCard = screen.getByRole('region', { name: chartTitle });
    await within(chartCard).findByText('경보 기준 80.0%');
    const rowsBefore = chartTableRows(chartTitle);
    const expected = expectedTotals(DEFAULT_PERIOD);
    const before = dashboardCalls('admin');

    let failedBinCalls = 0;
    server.use(
      http.post(apiUrl(DASHBOARD_PATHS.admin.binHourly), () => {
        failedBinCalls += 1;
        return HttpResponse.json(
          { code: 'INTERNAL_ERROR', message: '내부 오류', trace_id: 't-4' },
          { status: 500 },
        );
      }),
    );

    await advance(DASHBOARD_REFRESH_INTERVAL_MS);
    await vi.waitFor(() => {
      expect(failedBinCalls).toBeGreaterThanOrEqual(1);
      expect(dashboardCalls('admin').summary).toBeGreaterThan(before.summary);
    });

    const alert = await within(chartCard).findByRole('alert');
    expect(alert).toHaveTextContent('데이터를 불러오지 못했습니다');
    expect(within(alert).getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    // 오류는 차트 2 카드 안에만 있고, 마지막 성공 차트·표와 KPI는 그대로다.
    expect(screen.getAllByRole('alert')).toEqual([alert]);
    expect(chartTableRows(chartTitle)).toEqual(rowsBefore);
    expectKpis(expected);
  });

  it('(②) 지금 새로 고침은 즉시 다시 부르고, 진행 중에는 버튼을 잠그며 기존 KPI를 그대로 둔다', async () => {
    await openLoadedAdminDashboard();
    const expected = expectedTotals(DEFAULT_PERIOD);
    const before = dashboardCalls('admin');

    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // summary 응답을 붙잡아 둔다(풀어 주면 원래 핸들러가 처리하고 호출을 기록한다).
    let heldSummaries = 0;
    server.use(
      http.post(apiUrl(DASHBOARD_PATHS.admin.summary), async () => {
        heldSummaries += 1;
        await gate;
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: '지금 새로 고침' }));

    const busy = screen.getByRole('button', { name: '새로 고치는 중…' });
    expect(busy).toBeDisabled();
    // 즉시(타이머를 흘리지 않고) 현재 조건의 쿼리를 다시 부른다: 선택·비교 summary 2건
    await vi.waitFor(() => {
      const after = dashboardCalls('admin');
      expect(after.filters).toBeGreaterThan(before.filters);
      expect(after.binHourly).toBeGreaterThan(before.binHourly);
      expect(heldSummaries).toBe(2);
    });
    // 다시 불러오는 동안 기존 값이 남고 화면 전체가 스피너로 바뀌지 않는다.
    expect(screen.getByRole('button', { name: '새로 고치는 중…' })).toBeDisabled();
    expectKpis(expected);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: '구역·기간 상세' })).toBeInTheDocument();
    // 잠긴 버튼을 다시 눌러도 더 부르지 않는다.
    const during = dashboardCalls('admin').filters;
    fireEvent.click(screen.getByRole('button', { name: '새로 고치는 중…' }));
    expect(dashboardCalls('admin').filters).toBe(during);

    release();

    expect(await screen.findByRole('button', { name: '지금 새로 고침' })).toBeEnabled();
    expect(dashboardCalls('admin').summary).toBe(before.summary + 2);
    expectKpis(expected);
  });

  it('(③) 다시 불러온 filters의 default_period_start가 바뀌어도 적용된 기간은 바뀌지 않는다', async () => {
    await openLoadedAdminDashboard();
    const summaryBefore = summaryBodies('admin').length;
    const filtersBefore = dashboardCalls('admin').filters;

    // 새 결과를 반영해 기본 기간이 11-28로 바뀐 것과 같은 filters 응답
    const changed: DashboardFilters = {
      scope: 'all',
      zones: [...mockZones],
      periods: [...mockResultSets]
        .sort((a, b) => b.period_start.localeCompare(a.period_start))
        .map(({ period_start, period_end, uploaded_at }) => ({
          period_start,
          period_end,
          uploaded_at,
        })),
      default_period_start: OTHER_PERIOD,
    };
    let changedServed = 0;
    server.use(
      http.get(apiUrl(DASHBOARD_PATHS.admin.filters), () => {
        changedServed += 1;
        return HttpResponse.json(changed);
      }),
    );

    await advance(DASHBOARD_REFRESH_INTERVAL_MS);
    await vi.waitFor(() => expect(changedServed).toBeGreaterThanOrEqual(1));
    await vi.waitFor(() =>
      expect(summaryBodies('admin').length).toBeGreaterThan(summaryBefore),
    );

    expect(dashboardCalls('admin').filters).toBe(filtersBefore);
    expect(metaValue('기준 기간')).toBe(
      '2026-11-29 00:00:00 ~ 2026-11-29 12:00:00 (KST, 종료 시각 제외)',
    );
    const query = screen.getByRole('region', { name: '조회 조건' });
    expect(within(query).getByLabelText('시작 날짜')).toHaveValue('2026-11-29');
    // 새로 고침 뒤 summary 본문도 적용된 조건(11-29) 그대로다(비교 기간 11-28 포함).
    const newSummaries = summaryBodies('admin').slice(summaryBefore);
    expect(newSummaries).toContainEqual({ period_start: DEFAULT_PERIOD, zone_id: null });
    for (const body of newSummaries) {
      expect([DEFAULT_PERIOD, OTHER_PERIOD]).toContain((body as { period_start: string }).period_start);
    }
    expectKpis(expectedTotals(DEFAULT_PERIOD));
  });

  it('(④) 대시보드를 떠나면 60초가 지나도 summary를 더 부르지 않는다', async () => {
    const { router } = await openLoadedAdminDashboard();

    const nav = screen.getByRole('navigation', { name: '주 메뉴' });
    fireEvent.click(within(nav).getByRole('link', { name: '내 정보' }));
    await waitForPath(router, '/admin/me');
    await screen.findByRole('heading', { name: '내 정보' });
    const left = dashboardCalls('admin');

    await advance(DASHBOARD_REFRESH_INTERVAL_MS);
    await advance(DASHBOARD_REFRESH_INTERVAL_MS);

    expect(dashboardCalls('admin')).toEqual(left);
  });
});
