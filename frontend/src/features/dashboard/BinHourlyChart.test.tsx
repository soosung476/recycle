import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DASHBOARD_PATHS } from '../../api/config';
import { mockBins } from '../../mocks/dashboardData';
import { mockDb } from '../../mocks/db';
import { mockSuperAdmin } from '../../mocks/fixtures';
import { apiUrl, dashboardCallKey } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import {
  binHourlyBodies,
  chartTableRows,
  CLOCK_JUMP_MS,
  dashboardCalls,
  DEFAULT_PERIOD,
  expectedTotals,
  expectKpis,
  kstClock,
  metaValue,
  openDashboard,
  OTHER_PERIOD,
  pct,
  resultSetOf,
  sectionByTitle,
} from '../../test/dashboard';

const CARD = '선택 수거함의 시간대별 평균 적재율';

function card() {
  return sectionByTitle(CARD);
}

function binSelect() {
  return within(card()).getByLabelText('수거함') as HTMLSelectElement;
}

const HOURS = ['00', '01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11'].map(
  (hour) => `${hour}:00`,
);

describe('차트 2 선택 수거함의 시간대별 평균 적재율(AC-8)', () => {
  afterEach(() => {
    // vi.setSystemTime으로 고정한 시계를 되돌린다.
    vi.useRealTimers();
  });

  it('(①②③) 기본 선택은 첫 수거함이고, 표로 보기의 12개 시간대 중 관측 없는 시간대는 "관측 없음"이며 경보 기준을 글자로 보인다', async () => {
    await openDashboard('/admin/dashboard', mockSuperAdmin);

    // ① 기본 선택은 bins의 첫 수거함(B001), 본문은 {period_start, bin_id}
    expect(binSelect()).toHaveValue('B001');
    await expect
      .poll(() => binHourlyBodies('admin'))
      .toContainEqual({ period_start: DEFAULT_PERIOD, bin_id: 'B001' });
    expect(binHourlyBodies('admin')[0]).toEqual({ period_start: DEFAULT_PERIOD, bin_id: 'B001' });

    // ③ 경보 기준을 글자로
    const b001 = mockBins.find((bin) => bin.bin_id === 'B001');
    expect(b001?.threshold_pct).toBe(80);
    expect(await within(card()).findByText('경보 기준 80.0%')).toBeInTheDocument();

    // ② 12개 시간대 행. 원본 행이 없는 시간대는 '관측 없음'(0.0%가 아니다)
    const rows = chartTableRows(CARD);
    expect(rows.map((row) => row[0])).toEqual(HOURS);
    const points = resultSetOf(DEFAULT_PERIOD).hourly.filter((row) => row.bin_id === 'B001');
    const observedHours = new Set(points.map((row) => row.hour_start.slice(11, 16)));
    expect(observedHours.size).toBeLessThan(12);
    expect(observedHours.size).toBeGreaterThan(0);
    for (const row of rows) {
      const point = points.find((item) => item.hour_start.slice(11, 16) === row[0]);
      if (point) {
        expect(row.slice(1)).toEqual([
          String(point.measurement_count),
          String(point.over_count),
          pct(point.avg_fill_pct),
        ]);
      } else {
        expect(row.slice(1)).toEqual(['관측 없음']);
      }
    }
    expect(rows.find((row) => row[0] === '02:00')).toEqual(['02:00', '관측 없음']);
    expect(rows.find((row) => row[0] === '02:00')?.join('')).not.toContain('0.0%');

    // 차트 요소에는 내용 요약 aria-label이 있다.
    const chart = within(card()).getByRole('img');
    expect(chart.getAttribute('aria-label')).toContain(
      `12개 시간대 중 ${observedHours.size}개 시간대에 관측이 있습니다.`,
    );
    expect(chart.getAttribute('aria-label')).toContain('경보 기준 80.0%');
    expect(within(card()).getByText('표로 보기').tagName).toBe('SUMMARY');
  });

  it('(④) 다른 수거함을 고르면 조회 없이 새 bin_id로 다시 부른다', async () => {
    const { user } = await openDashboard('/admin/dashboard', mockSuperAdmin);
    await within(card()).findByText('경보 기준 80.0%');
    const summaryCalls = dashboardCalls('admin').summary;

    await user.selectOptions(binSelect(), 'B004');

    await expect
      .poll(() => binHourlyBodies('admin'))
      .toContainEqual({ period_start: DEFAULT_PERIOD, bin_id: 'B004' });
    // B004 경보 기준 90
    expect(await within(card()).findByText('경보 기준 90.0%')).toBeInTheDocument();
    expect(binSelect()).toHaveValue('B004');
    expect(dashboardCalls('admin').summary).toBe(summaryCalls);
  });

  it('(⑤) bin-hourly가 500이면 차트 2 카드 안에만 오류와 다시 시도를 보이고 KPI는 그대로다', async () => {
    let failing = true;
    server.use(
      http.post(apiUrl(DASHBOARD_PATHS.admin.binHourly), () =>
        failing
          ? HttpResponse.json(
              { code: 'INTERNAL_ERROR', message: '내부 오류', trace_id: 't-2' },
              { status: 500 },
            )
          : undefined,
      ),
    );
    const { user } = await openDashboard('/admin/dashboard', mockSuperAdmin);

    const alert = await within(card()).findByRole('alert');
    expect(alert).toHaveTextContent('데이터를 불러오지 못했습니다');
    // 오류는 이 카드에만 있다.
    expect(screen.getAllByRole('alert')).toEqual([alert]);
    expectKpis(expectedTotals(DEFAULT_PERIOD));
    expect(screen.getByRole('region', { name: '구역·기간 상세' })).toBeInTheDocument();

    failing = false;
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));
    expect(await within(card()).findByText('경보 기준 80.0%')).toBeInTheDocument();
    expect(within(card()).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('(⑤·R-13 ⑦) 성공 뒤 bin-hourly 다시 불러오기가 실패하면 카드 안에 오류와 다시 시도를 보이고 마지막 차트·표와 그 시각을 그대로 둔다', async () => {
    // 처음 불러온 시각을 고정해 두고, 실패하는 다시 불러오기는 그보다 나중 시각에 일어나게 한다.
    const firstLoadedAt = Date.now();
    vi.setSystemTime(firstLoadedAt);
    const { user } = await openDashboard('/admin/dashboard', mockSuperAdmin);
    await within(card()).findByText('경보 기준 80.0%');
    const rowsBefore = chartTableRows(CARD);
    expect(rowsBefore).toHaveLength(12);
    const expected = expectedTotals(DEFAULT_PERIOD);
    expectKpis(expected);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    const callsBefore = dashboardCalls('admin');

    let failing = true;
    server.use(
      http.post(apiUrl(DASHBOARD_PATHS.admin.binHourly), async ({ request }) => {
        if (!failing) return undefined;
        mockDb.recordCall(dashboardCallKey('admin', 'bin-hourly'), await request.clone().json());
        return HttpResponse.json(
          { code: 'INTERNAL_ERROR', message: '내부 오류', trace_id: 't-3' },
          { status: 500 },
        );
      }),
    );
    const refreshedAt = firstLoadedAt + CLOCK_JUMP_MS;
    vi.setSystemTime(refreshedAt);
    await user.click(screen.getByRole('button', { name: '지금 새로 고침' }));

    // 차트 2 카드 안에만 오류 안내와 다시 시도가 보인다.
    const alert = await within(card()).findByRole('alert');
    expect(alert).toHaveTextContent('데이터를 불러오지 못했습니다');
    expect(alert).toHaveTextContent(`이 차트를 마지막으로 불러온 시각 ${kstClock(firstLoadedAt)}`);
    expect(within(alert).getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toEqual([alert]);
    expect(dashboardCalls('admin').binHourly).toBeGreaterThan(callsBefore.binHourly);

    // 마지막 성공 차트·표는 그대로 둔다(실패를 빈 차트나 0으로 바꾸지 않는다).
    expect(chartTableRows(CARD)).toEqual(rowsBefore);
    expect(within(card()).getByText('경보 기준 80.0%')).toBeInTheDocument();
    expect(within(card()).getByRole('img')).toBeInTheDocument();
    expect(binSelect()).toHaveValue('B001');
    // 다른 영역은 영향을 받지 않는다: KPI 값과 summary 기준의 마지막으로 불러온 시각(성공한 새로 고침)
    expectKpis(expected);
    expect(metaValue('마지막으로 불러온 시각')).toBe(kstClock(refreshedAt));

    // 다시 시도가 성공하면 안내가 사라지고 차트·표가 남는다.
    failing = false;
    const retriesBefore = dashboardCalls('admin').binHourly;
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(within(card()).queryByRole('alert')).not.toBeInTheDocument());
    expect(dashboardCalls('admin').binHourly).toBeGreaterThan(retriesBefore);
    expect(binHourlyBodies('admin').at(-1)).toEqual({ period_start: DEFAULT_PERIOD, bin_id: 'B001' });
    expect(chartTableRows(CARD)).toEqual(rowsBefore);
    expectKpis(expected);
  });

  it('(⑥) 구역을 바꿔 선택 수거함이 목록에서 빠지면 새 목록의 첫 수거함으로 바꾼다', async () => {
    const { user, store } = await openDashboard('/admin/dashboard', mockSuperAdmin);
    await user.selectOptions(binSelect(), 'B002');
    await expect
      .poll(() => binHourlyBodies('admin'))
      .toContainEqual({ period_start: DEFAULT_PERIOD, bin_id: 'B002' });

    const query = sectionByTitle('조회 조건');
    await user.click(
      within(query).getByRole('button', { name: '2026-11-28 00:00 ~ 2026-11-28 12:00' }),
    );
    await user.selectOptions(within(query).getByLabelText('구역'), 'PZ005');
    await user.click(within(query).getByRole('button', { name: '조회' }));

    await waitFor(() => expect(binSelect()).toHaveValue('B033'));
    expect(Array.from(binSelect().options, (option) => option.value)).toEqual(
      mockBins.filter((bin) => bin.zone_id === 'PZ005').map((bin) => bin.bin_id),
    );
    await expect
      .poll(() => binHourlyBodies('admin'))
      .toContainEqual({ period_start: OTHER_PERIOD, bin_id: 'B033' });
    // 빠진 수거함(B002)으로는 새 기간을 부르지 않는다.
    expect(binHourlyBodies('admin')).not.toContainEqual({ period_start: OTHER_PERIOD, bin_id: 'B002' });
    await waitFor(() => expect(store.getState().dashboard.admin?.binId).toBe('B033'));
  });
});
