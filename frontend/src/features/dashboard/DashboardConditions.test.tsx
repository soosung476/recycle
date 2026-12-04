import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { DASHBOARD_PATHS } from '../../api/config';
import { mockDb } from '../../mocks/db';
import { mockAdmin, mockSuperAdmin } from '../../mocks/fixtures';
import { apiUrl, dashboardCallKey } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import {
  chartTableRows,
  commas,
  dashboardCalls,
  DEFAULT_PERIOD,
  expectedTotals,
  expectKpis,
  FIRST_LOAD_TIMEOUT_MS,
  metaValue,
  openDashboard,
  OTHER_PERIOD,
  sectionByTitle,
  summaryBodies,
  zoneDetailRows,
} from '../../test/dashboard';
import { fieldErrorOf, submitLogin, waitForPath, type RenderedApp } from '../../test/renderApp';

function queryCard() {
  return sectionByTitle('조회 조건');
}

function dateInput() {
  return within(queryCard()).getByLabelText('시작 날짜') as HTMLInputElement;
}

function hourSelect() {
  return within(queryCard()).getByLabelText('시작 시각') as HTMLSelectElement;
}

function zoneSelect() {
  return within(queryCard()).getByLabelText('구역') as HTMLSelectElement;
}

/** 반영된 기간 빠른 선택(11-28)과 구역(PZ005)을 골라 '조회'한다. */
async function applyOtherPeriodPz005(user: RenderedApp['user']) {
  await user.click(
    within(queryCard()).getByRole('button', { name: '2026-11-28 00:00 ~ 2026-11-28 12:00' }),
  );
  await user.selectOptions(zoneSelect(), 'PZ005');
  await user.click(within(queryCard()).getByRole('button', { name: '조회' }));
}

/** 적용된 조건이 PZ005·11-28이고 KPI·표·차트가 그 조건을 반영할 때까지 기다린다. */
async function expectAppliedOtherPeriodPz005() {
  await waitFor(() =>
    expect(metaValue('기준 기간')).toBe(
      '2026-11-28 00:00:00 ~ 2026-11-28 12:00:00 (KST, 종료 시각 제외)',
    ),
  );
  await waitFor(() => expect(zoneDetailRows()).toHaveLength(1));
  expectKpis(expectedTotals(OTHER_PERIOD, ['PZ005']));
}

describe('조회 조건(AC-5)', () => {
  it('(①④) 빠른 선택(11-28)과 구역(PZ005)을 고르고 조회하면 본문으로 보내고 KPI·구역 표·차트 1 표·비교에 모두 적용한다', async () => {
    const { user, router } = await openDashboard('/admin/dashboard', mockSuperAdmin);
    expect(router.state.location.search).toBe('');
    expect(dateInput()).toHaveValue('2026-11-29');
    expect(hourSelect()).toHaveValue('00');
    expect(zoneSelect()).toHaveValue('');
    const before = summaryBodies('admin').length;

    await user.click(
      within(queryCard()).getByRole('button', { name: '2026-11-28 00:00 ~ 2026-11-28 12:00' }),
    );
    // 빠른 선택은 입력란만 채운다(조회 전에는 부르지 않는다).
    expect(dateInput()).toHaveValue('2026-11-28');
    expect(hourSelect()).toHaveValue('00');
    expect(within(queryCard()).getByText('2026-11-28 12:00:00')).toBeInTheDocument();
    await user.selectOptions(zoneSelect(), 'PZ005');
    expect(summaryBodies('admin')).toHaveLength(before);

    await user.click(within(queryCard()).getByRole('button', { name: '조회' }));
    // 조회 중에도 URL 쿼리는 비어 있다(F3).
    expect(router.state.location.search).toBe('');

    await expect
      .poll(() => summaryBodies('admin').slice(before))
      .toContainEqual({ period_start: OTHER_PERIOD, zone_id: 'PZ005' });
    await expectAppliedOtherPeriodPz005();

    // 구역 표·차트 1 표는 PZ005 한 행만
    const pz005 = expectedTotals(OTHER_PERIOD, ['PZ005']);
    expect(zoneDetailRows()[0][0]).toBe('운정1동 행정복지센터 · PZ005');
    expect(chartTableRows('구역별 기준 초과 건수')).toEqual([
      ['운정1동 행정복지센터 · PZ005', commas(pz005.overCount)],
    ]);
    // 비교 summary도 같은 구역으로 간다(비교 기간은 선택 기간이 아닌 가장 최근 기간 11-29).
    await expect
      .poll(() => summaryBodies('admin').slice(before))
      .toContainEqual({ period_start: DEFAULT_PERIOD, zone_id: 'PZ005' });
    for (const body of summaryBodies('admin').slice(before)) {
      expect(body).toMatchObject({ zone_id: 'PZ005' });
    }
    expect(router.state.location.search).toBe('');
    expect(router.state.location.pathname).toBe('/admin/dashboard');
    expect(window.location.search).toBe('');
  });

  it('(②) 날짜를 비우고 조회하면 입력란 오류를 보이고 summary를 더 부르지 않는다', async () => {
    const { user } = await openDashboard('/admin/dashboard', mockSuperAdmin);
    const before = dashboardCalls('admin').summary;

    fireEvent.change(dateInput(), { target: { value: '' } });
    expect(within(queryCard()).getByText('—')).toBeInTheDocument();
    await user.click(within(queryCard()).getByRole('button', { name: '조회' }));

    expect(dateInput()).toHaveAttribute('aria-invalid', 'true');
    expect(fieldErrorOf(dateInput())).toHaveTextContent('시작 날짜를 입력해 주세요.');
    expect(within(queryCard()).getByRole('alert')).toHaveTextContent('입력값을 확인해 주세요.');
    expect(dateInput()).toHaveFocus();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(dashboardCalls('admin').summary).toBe(before);
    // 기존 결과와 적용된 조건은 그대로다.
    expect(metaValue('기준 기간')).toContain(DEFAULT_PERIOD);

    // 날짜를 다시 고르면 오류를 지우고 조회할 수 있다.
    await user.click(
      within(queryCard()).getByRole('button', { name: '2026-11-28 00:00 ~ 2026-11-28 12:00' }),
    );
    expect(dateInput()).not.toHaveAttribute('aria-invalid');
  });

  it('(③) 서버 400 INVALID_DATETIME(field period_start)은 기간 입력란에 서버 문구로 보인다', async () => {
    server.use(
      http.post(apiUrl(DASHBOARD_PATHS.admin.summary), async ({ request }) => {
        const body = (await request.clone().json()) as { period_start: string; zone_id: unknown };
        if (body.period_start !== '2026-11-28 07:00:00') return undefined;
        mockDb.recordCall(dashboardCallKey('admin', 'summary'), body);
        return HttpResponse.json(
          {
            code: 'INVALID_DATETIME',
            message: '서버가 거부한 기간 시작입니다.',
            field: 'period_start',
          },
          { status: 400 },
        );
      }),
    );
    const { user } = await openDashboard('/admin/dashboard', mockSuperAdmin);

    fireEvent.change(dateInput(), { target: { value: '2026-11-28' } });
    await user.selectOptions(hourSelect(), '07');
    expect(within(queryCard()).getByText('2026-11-28 19:00:00')).toBeInTheDocument();
    await user.click(within(queryCard()).getByRole('button', { name: '조회' }));

    await waitFor(() =>
      expect(fieldErrorOf(dateInput())).toHaveTextContent('서버가 거부한 기간 시작입니다.'),
    );
    expect(dateInput()).toHaveAttribute('aria-invalid', 'true');
    expect(zoneSelect()).not.toHaveAttribute('aria-invalid');
    expect(screen.getByText('조회 조건을 확인한 뒤 다시 조회해 주세요.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '현재 기준 초과 수거함' })).not.toBeInTheDocument();
  });

  it('(③) 서버 400 VALIDATION_ERROR(field zone_id)는 구역 입력란에 서버 문구로 보인다', async () => {
    server.use(
      http.post(apiUrl(DASHBOARD_PATHS.admin.summary), async ({ request }) => {
        const body = (await request.clone().json()) as { zone_id: unknown };
        if (body.zone_id !== 'PZ007') return undefined;
        return HttpResponse.json(
          { code: 'VALIDATION_ERROR', message: '조회할 수 없는 구역입니다.', field: 'zone_id' },
          { status: 400 },
        );
      }),
    );
    const { user } = await openDashboard('/admin/dashboard', mockSuperAdmin);

    await user.selectOptions(zoneSelect(), 'PZ007');
    await user.click(within(queryCard()).getByRole('button', { name: '조회' }));

    await waitFor(() =>
      expect(fieldErrorOf(zoneSelect())).toHaveTextContent('조회할 수 없는 구역입니다.'),
    );
    expect(zoneSelect()).toHaveAttribute('aria-invalid', 'true');
    expect(dateInput()).not.toHaveAttribute('aria-invalid');
    // 입력값 오류는 '불러오지 못했습니다'(다시 시도)로 보이지 않는다.
    expect(screen.queryByText(/데이터를 불러오지 못했습니다/)).not.toBeInTheDocument();
  });
});

describe('조건 보존·초기화(AC-11)', () => {
  it('(①) 조건을 적용하고 내 정보에 갔다 돌아오면 같은 조건으로 보인다', async () => {
    const { user, router } = await openDashboard('/admin/dashboard', mockSuperAdmin);
    await applyOtherPeriodPz005(user);
    await expectAppliedOtherPeriodPz005();

    const nav = screen.getByRole('navigation', { name: '주 메뉴' });
    await user.click(within(nav).getByRole('link', { name: '내 정보' }));
    await waitForPath(router, '/admin/me');
    await screen.findByRole('heading', { name: '내 정보' });
    const before = summaryBodies('admin').length;

    await user.click(within(nav).getByRole('link', { name: '대시보드' }));
    await waitForPath(router, '/admin/dashboard');
    await screen.findByRole('region', { name: '현재 기준 초과 수거함' });

    expect(metaValue('기준 기간')).toBe(
      '2026-11-28 00:00:00 ~ 2026-11-28 12:00:00 (KST, 종료 시각 제외)',
    );
    expect(zoneSelect()).toHaveValue('PZ005');
    expect(dateInput()).toHaveValue('2026-11-28');
    expectKpis(expectedTotals(OTHER_PERIOD, ['PZ005']));
    // 돌아오면 같은 조건으로 다시 불러온다.
    await expect
      .poll(() => summaryBodies('admin').slice(before))
      .toContainEqual({ period_start: OTHER_PERIOD, zone_id: 'PZ005' });
    expect(router.state.location.search).toBe('');
  });

  it('(②) 로그아웃 뒤 다른 계정으로 로그인하면 기본 조건(가장 최근 기간, 전체 구역)으로 보인다', async () => {
    const { user, router, store } = await openDashboard('/admin/dashboard', mockSuperAdmin);
    await applyOtherPeriodPz005(user);
    await expectAppliedOtherPeriodPz005();
    expect(store.getState().dashboard.admin).toMatchObject({
      periodStart: OTHER_PERIOD,
      zoneId: 'PZ005',
    });

    await user.click(screen.getByRole('button', { name: '로그아웃' }));
    await waitForPath(router, '/admin/login');
    expect(store.getState().dashboard).toEqual({ user: null, admin: null });
    const before = summaryBodies('admin').length;

    await submitLogin(user, mockAdmin.user.login_id, mockAdmin.password, '관리자 로그인');
    await waitForPath(router, '/admin/dashboard');
    await screen.findByRole(
      'region',
      { name: '현재 기준 초과 수거함' },
      { timeout: FIRST_LOAD_TIMEOUT_MS },
    );

    expect(metaValue('기준 기간')).toBe(
      '2026-11-29 00:00:00 ~ 2026-11-29 12:00:00 (KST, 종료 시각 제외)',
    );
    expect(zoneSelect()).toHaveValue('');
    expect(summaryBodies('admin').slice(before)[0]).toEqual({
      period_start: DEFAULT_PERIOD,
      zone_id: null,
    });
    expectKpis(expectedTotals(DEFAULT_PERIOD));
  });
});
