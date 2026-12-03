import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { mockDb } from '../../mocks/db';
import { mockUser, mockUserWithoutZones } from '../../mocks/fixtures';
import {
  binHourlyBodies,
  dashboardCalls,
  DEFAULT_PERIOD,
  expectedTotals,
  expectKpis,
  FIRST_LOAD_TIMEOUT_MS,
  openDashboard,
  sectionByTitle,
  summaryBodies,
  zoneDetailRows,
} from '../../test/dashboard';
import { renderApp } from '../../test/renderApp';

const USER01_ZONES = ['PZ001', 'PZ002', 'PZ005'] as const;
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

describe('사용자 대시보드(AC-7)', () => {
  it('(①) mock-user01은 사용자 API만 부르고, 담당 구역(PZ001·PZ002·PZ005)만 고를 수 있으며 KPI는 세 구역 행으로 계산된다', async () => {
    await openDashboard('/dashboard', mockUser);

    const zoneSelect = within(sectionByTitle('조회 조건')).getByLabelText('구역') as HTMLSelectElement;
    expect(Array.from(zoneSelect.options, (option) => [option.value, option.textContent])).toEqual([
      ['', '전체 구역'],
      ['PZ001', '금촌2동 행정복지센터'],
      ['PZ002', '운정1동 행정복지센터 · PZ002'],
      ['PZ005', '운정1동 행정복지센터 · PZ005'],
    ]);

    const expected = expectedTotals(DEFAULT_PERIOD, USER01_ZONES);
    expect(expected.binCount).toBe(24);
    expectKpis(expected);
    expect(zoneDetailRows().map((row) => row[0])).toEqual([
      '금촌2동 행정복지센터',
      '운정1동 행정복지센터 · PZ002',
      '운정1동 행정복지센터 · PZ005',
    ]);

    // 차트 2 수거함 목록도 담당 구역의 수거함만, 구역 표시명으로 묶인다.
    const binSelect = within(sectionByTitle('선택 수거함의 시간대별 평균 적재율')).getByLabelText(
      '수거함',
    ) as HTMLSelectElement;
    expect(Array.from(binSelect.querySelectorAll('optgroup'), (group) => group.label)).toEqual([
      '금촌2동 행정복지센터',
      '운정1동 행정복지센터 · PZ002',
      '운정1동 행정복지센터 · PZ005',
    ]);
    expect(binSelect.options).toHaveLength(24);

    await expect.poll(() => binHourlyBodies('user').length).toBeGreaterThanOrEqual(1);
    expect(summaryBodies('user')[0]).toEqual({ period_start: DEFAULT_PERIOD, zone_id: null });
    const userCalls = dashboardCalls('user');
    expect(userCalls.filters).toBeGreaterThanOrEqual(1);
    expect(userCalls.summary).toBeGreaterThanOrEqual(1);
    expect(dashboardCalls('admin')).toEqual({ filters: 0, summary: 0, binHourly: 0 });
  });

  it('(②) 담당 구역이 없는 mock-user02는 "담당 구역이 없습니다"만 보이고 summary를 부르지 않는다', async () => {
    mockDb.signIn(mockUserWithoutZones);
    renderApp('/dashboard');

    expect(
      await screen.findByText('담당 구역이 없습니다', {}, { timeout: FIRST_LOAD_TIMEOUT_MS }),
    ).toBeInTheDocument();
    await settle();
    expect(dashboardCalls('user').filters).toBeGreaterThanOrEqual(1);
    expect(dashboardCalls('user').summary).toBe(0);
    expect(dashboardCalls('user').binHourly).toBe(0);
    expect(screen.queryByRole('region', { name: '조회 조건' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '현재 기준 초과 수거함' })).not.toBeInTheDocument();
    expect(screen.queryByText('반영된 결과가 없습니다')).not.toBeInTheDocument();
  });

  it('(③) 사용자 홈 /에는 KPI가 없고 대시보드 API도 부르지 않는다', async () => {
    mockDb.signIn(mockUser);
    renderApp('/');

    expect(await screen.findByRole('heading', { name: '홈' })).toBeInTheDocument();
    await settle();
    expect(screen.queryByText('현재 기준 초과 수거함')).not.toBeInTheDocument();
    expect(screen.queryByText('기간 내 초과 관측')).not.toBeInTheDocument();
    expect(dashboardCalls('user')).toEqual({ filters: 0, summary: 0, binHourly: 0 });
  });

  it('(④) 사용자가 /admin/dashboard를 열면 403 화면이고 관리자 대시보드 API를 부르지 않는다', async () => {
    mockDb.signIn(mockUser);
    renderApp('/admin/dashboard');

    expect(await screen.findByRole('heading', { name: '권한 없음' })).toBeInTheDocument();
    await settle();
    expect(dashboardCalls('admin')).toEqual({ filters: 0, summary: 0, binHourly: 0 });
    expect(dashboardCalls('user')).toEqual({ filters: 0, summary: 0, binHourly: 0 });
  });
});
