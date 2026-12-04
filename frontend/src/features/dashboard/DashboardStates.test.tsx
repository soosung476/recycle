import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DASHBOARD_PATHS } from '../../api/config';
import type { DashboardFilters, DashboardSummary } from '../../api/types';
import { mockZones } from '../../mocks/dashboardData';
import { mockDb } from '../../mocks/db';
import { mockSuperAdmin } from '../../mocks/fixtures';
import { apiUrl, dashboardCallKey } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import {
  CLOCK_JUMP_MS,
  dashboardCalls,
  DEFAULT_PERIOD,
  expectedTotals,
  expectKpis,
  FIRST_LOAD_TIMEOUT_MS,
  kpiValueText,
  kstClock,
  metaValue,
  openDashboard,
  resultSetOf,
  showsZeroCount,
  zoneDetailRows,
} from '../../test/dashboard';
import { renderApp } from '../../test/renderApp';

const LOAD_ERROR = '데이터를 불러오지 못했습니다';
const NO_DATA = '조건에 맞는 데이터가 없습니다';

async function openAdminDashboardShell() {
  mockDb.signIn(mockSuperAdmin);
  const app = renderApp('/admin/dashboard');
  await screen.findByRole('heading', { level: 1, name: '대시보드' }, { timeout: FIRST_LOAD_TIMEOUT_MS });
  return app;
}

/** 응답이 더 오지 않을 만큼 기다린다(호출 0회 확인용). */
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

describe('대시보드 상태별 표시(AC-6)', () => {
  afterEach(() => {
    // vi.setSystemTime으로 고정한 시계를 되돌린다.
    vi.useRealTimers();
  });

  it('(①) 반영된 기간이 없으면 "반영된 결과가 없습니다"만 보이고 summary를 부르지 않는다', async () => {
    server.use(
      http.get(apiUrl(DASHBOARD_PATHS.admin.filters), () =>
        HttpResponse.json({
          scope: 'all',
          zones: [...mockZones],
          periods: [],
          default_period_start: null,
        } satisfies DashboardFilters),
      ),
    );
    await openAdminDashboardShell();

    expect(await screen.findByText('반영된 결과가 없습니다')).toBeInTheDocument();
    await settle();
    expect(dashboardCalls('admin').summary).toBe(0);
    expect(dashboardCalls('admin').binHourly).toBe(0);
    expect(screen.queryByRole('region', { name: '조회 조건' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '현재 기준 초과 수거함' })).not.toBeInTheDocument();
    expect(showsZeroCount()).toBe(false);
  });

  it('(②) summary result가 null이면 조회 조건은 남기고 KPI·차트·표 자리에 안내를 보이며 0개·0건을 보이지 않는다', async () => {
    server.use(
      http.post(apiUrl(DASHBOARD_PATHS.admin.summary), async ({ request }) => {
        const body = (await request.clone().json()) as { period_start: string };
        mockDb.recordCall(dashboardCallKey('admin', 'summary'), body);
        return HttpResponse.json({
          period_start: body.period_start,
          period_end: '2026-11-29 12:00:00',
          result: null,
        } satisfies DashboardSummary);
      }),
    );
    await openAdminDashboardShell();

    await waitFor(() => expect(screen.getAllByText(NO_DATA).length).toBeGreaterThanOrEqual(3));
    // 조회 조건은 그대로 남는다.
    expect(screen.getByRole('region', { name: '조회 조건' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '조회' })).toBeInTheDocument();
    // KPI·차트·표 대신 안내
    expect(screen.queryByRole('region', { name: '현재 기준 초과 수거함' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '기간 내 초과 관측' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '구역·기간 상세' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '구역별 기준 초과 건수' })).not.toBeInTheDocument();
    const chart2 = screen.getByRole('region', { name: '선택 수거함의 시간대별 평균 적재율' });
    expect(within(chart2).getByText(NO_DATA)).toBeInTheDocument();
    // 비교도 양쪽 모두 결과가 없고 차이는 —
    const difference = screen.getByRole('region', { name: '차이(선택 − 비교)' });
    expect(difference).toHaveTextContent('—');
    expect(showsZeroCount()).toBe(false);
    expect(screen.queryByText(LOAD_ERROR)).not.toBeInTheDocument();
    expect(dashboardCalls('admin').binHourly).toBe(0);
  });

  it.each([
    ['500', () => HttpResponse.json({ code: 'INTERNAL_ERROR', message: '내부 오류', trace_id: 't-1' }, { status: 500 })],
    ['네트워크 오류', () => HttpResponse.error()],
  ])(
    '(③) summary가 %s이면 불러오지 못했다는 안내와 다시 시도를 보이고, 다시 시도가 성공하면 값을 보인다',
    async (_label, failure) => {
      let failing = true;
      server.use(
        http.post(apiUrl(DASHBOARD_PATHS.admin.summary), async ({ request }) => {
          if (!failing) return undefined;
          mockDb.recordCall(dashboardCallKey('admin', 'summary'), await request.clone().json());
          return failure();
        }),
      );
      const { user } = await openAdminDashboardShell();

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(LOAD_ERROR);
      expect(within(alert).getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: '현재 기준 초과 수거함' })).not.toBeInTheDocument();
      expect(showsZeroCount()).toBe(false);
      expect(screen.queryByText(NO_DATA)).not.toBeInTheDocument();
      // 조회 조건은 남아 있다.
      expect(screen.getByRole('region', { name: '조회 조건' })).toBeInTheDocument();
      const callsBeforeRetry = dashboardCalls('admin').summary;

      failing = false;
      await user.click(within(alert).getByRole('button', { name: '다시 시도' }));

      await screen.findByRole('region', { name: '현재 기준 초과 수거함' });
      expect(dashboardCalls('admin').summary).toBeGreaterThan(callsBeforeRetry);
      expectKpis(expectedTotals(DEFAULT_PERIOD));
    },
  );

  it('(④) 구역 over_count 0은 0과 0.0%로 보인다(목 데이터 11-29 중앙도서관)', async () => {
    await openDashboard('/admin/dashboard', mockSuperAdmin);
    const set = resultSetOf(DEFAULT_PERIOD);
    const pz006 = set.hourly.filter((row) => row.zone_id === 'PZ006');
    const measurements = pz006.reduce((sum, row) => sum + row.measurement_count, 0);
    expect(pz006.reduce((sum, row) => sum + row.over_count, 0)).toBe(0);
    expect(measurements).toBeGreaterThan(0);

    const row = zoneDetailRows().find((cells) => cells[0] === '중앙도서관');
    expect(row?.slice(4)).toEqual([measurements.toLocaleString('en-US'), '0', '0.0%']);
  });

  it('(④) 유효 관측 0건(over_rate_pct null)은 —로, 실제 0은 0으로 보인다', async () => {
    const summary: DashboardSummary = {
      period_start: DEFAULT_PERIOD,
      period_end: '2026-11-29 12:00:00',
      result: {
        files: [
          { result_type: 'bin_latest', file_name: 'bin_latest.xlsx', uploaded_at: '2026-11-30 09:30:00' },
          { result_type: 'bin_hourly', file_name: 'bin_hourly.xlsx', uploaded_at: '2026-11-30 09:30:00' },
        ],
        bin_count: 16,
        over_bin_count: 0,
        unknown_bin_count: 0,
        measurement_count: 25,
        over_count: 0,
        over_rate_pct: 0,
        zones: [
          {
            zone_id: mockZones[0].zone_id,
            zone_name: mockZones[0].zone_name,
            bin_count: 8,
            over_bin_count: 0,
            unknown_bin_count: 0,
            measurement_count: 25,
            over_count: 0,
            over_rate_pct: 0,
          },
          {
            zone_id: mockZones[2].zone_id,
            zone_name: mockZones[2].zone_name,
            bin_count: 8,
            over_bin_count: 0,
            unknown_bin_count: 0,
            measurement_count: 0,
            over_count: 0,
            over_rate_pct: null,
          },
        ],
        bins: [],
      },
    };
    server.use(http.post(apiUrl(DASHBOARD_PATHS.admin.summary), () => HttpResponse.json(summary)));
    await openDashboard('/admin/dashboard', mockSuperAdmin);

    expect(zoneDetailRows()).toEqual([
      ['금촌2동 행정복지센터', '8', '0', '0', '25', '0', '0.0%'],
      ['문산 행정복지센터', '8', '0', '0', '0', '0', '—'],
    ]);
    // 실제 0인 KPI는 0으로 보인다(조회 성공 결과의 0).
    expect(kpiValueText('현재 기준 초과 수거함')).toBe('0개');
    expect(kpiValueText('기간 내 초과 관측')).toBe('0건');
  });

  it('(⑤) filters가 실패하면 오류 안내와 다시 시도를 보이고, 다시 시도가 성공하면 대시보드를 보인다', async () => {
    let failing = true;
    server.use(
      http.get(apiUrl(DASHBOARD_PATHS.admin.filters), () => {
        if (!failing) return undefined;
        mockDb.recordCall(dashboardCallKey('admin', 'filters'));
        return new HttpResponse(null, { status: 503 });
      }),
    );
    const { user } = await openAdminDashboardShell();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(LOAD_ERROR);
    expect(screen.queryByRole('region', { name: '조회 조건' })).not.toBeInTheDocument();
    expect(dashboardCalls('admin').summary).toBe(0);
    expect(showsZeroCount()).toBe(false);

    failing = false;
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));

    await screen.findByRole('region', { name: '현재 기준 초과 수거함' });
    expectKpis(expectedTotals(DEFAULT_PERIOD));
  });

  it('(⑥) 성공 뒤 다시 불러오기가 실패하면 오류 안내와 함께 마지막 성공 값과 그 시각을 그대로 둔다', async () => {
    // 처음 불러온 시각을 고정해 두고, 실패하는 다시 불러오기는 몇 분 뒤에 일어나게 해 두 시각을 구분한다.
    const firstLoadedAt = Date.now();
    vi.setSystemTime(firstLoadedAt);
    const { user } = await openDashboard('/admin/dashboard', mockSuperAdmin);
    const expected = expectedTotals(DEFAULT_PERIOD);
    expectKpis(expected);
    const loadedAt = metaValue('마지막으로 불러온 시각');
    expect(loadedAt).toBe(kstClock(firstLoadedAt));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    let failing = true;
    server.use(
      http.post(apiUrl(DASHBOARD_PATHS.admin.summary), () =>
        failing ? new HttpResponse(null, { status: 500 }) : undefined,
      ),
    );
    const failedAt = firstLoadedAt + CLOCK_JUMP_MS;
    vi.setSystemTime(failedAt);
    expect(kstClock(failedAt)).not.toBe(loadedAt);
    await user.click(screen.getByRole('button', { name: '지금 새로 고침' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(LOAD_ERROR);
    expect(within(alert).getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    // 마지막 성공 값과 그 시각은 그대로다.
    expectKpis(expected);
    expect(zoneDetailRows()).toHaveLength(15);
    expect(metaValue('마지막으로 불러온 시각')).toBe(loadedAt);
    expect(metaValue('기준 기간')).toContain(DEFAULT_PERIOD);

    // 다시 시도가 성공하면 안내가 사라지고, 그때 비로소 불러온 시각이 바뀐다.
    failing = false;
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expectKpis(expected);
    expect(metaValue('마지막으로 불러온 시각')).toBe(kstClock(failedAt));
  });
});
