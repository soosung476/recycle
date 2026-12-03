import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { DASHBOARD_PATHS } from '../../api/config';
import type { DashboardFilters } from '../../api/types';
import { mockZones } from '../../mocks/dashboardData';
import { mockSuperAdmin } from '../../mocks/fixtures';
import { apiUrl } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import {
  commas,
  dashboardCalls,
  DEFAULT_PERIOD,
  expectedTotals,
  openDashboard,
  OTHER_PERIOD,
  sectionByTitle,
  summaryBodies,
} from '../../test/dashboard';
import { fieldErrorOf } from '../../test/renderApp';

const CARD = '기간 비교 · 기간 내 초과 관측 건수';

function card() {
  return sectionByTitle(CARD);
}

function cell(name: '선택 기간' | '비교 기간' | '차이(선택 − 비교)') {
  return within(card()).getByRole('region', { name });
}

function compareDateInput() {
  return within(card()).getByLabelText('비교 시작 날짜') as HTMLInputElement;
}

function compareHourSelect() {
  return within(card()).getByLabelText('비교 시작 시각') as HTMLSelectElement;
}

function signed(value: number): string {
  if (value === 0) return '0';
  return value > 0 ? `+${commas(value)}` : `-${commas(-value)}`;
}

describe('KPI 기간 비교(AC-9)', () => {
  it('(①②) 기본 비교 기간은 11-28이고, 두 값과 차이(선택 − 비교)를 부호와 건으로 보인다', async () => {
    await openDashboard('/admin/dashboard', mockSuperAdmin);

    expect(compareDateInput()).toHaveValue('2026-11-28');
    expect(compareHourSelect()).toHaveValue('00');
    const selected = expectedTotals(DEFAULT_PERIOD).overCount;
    const compare = expectedTotals(OTHER_PERIOD).overCount;
    expect(selected).not.toBe(compare);

    await waitFor(() => expect(cell('비교 기간')).toHaveTextContent(`${commas(compare)}건`));
    expect(cell('선택 기간')).toHaveTextContent('2026-11-29 00:00:00 ~ 2026-11-29 12:00:00');
    expect(cell('선택 기간')).toHaveTextContent(`${commas(selected)}건`);
    expect(cell('비교 기간')).toHaveTextContent('2026-11-28 00:00:00 ~ 2026-11-28 12:00:00');
    expect(cell('차이(선택 − 비교)').querySelector('.comparison__value')?.textContent).toBe(
      `${signed(selected - compare)}건`,
    );

    // ② 비교 summary 본문의 zone_id는 선택 조건과 같다(전체 구역 null).
    expect(summaryBodies('admin')).toContainEqual({ period_start: OTHER_PERIOD, zone_id: null });
  });

  it('(②) 구역을 적용하면 비교 summary도 같은 zone_id로 부르고 그 구역 값을 비교한다', async () => {
    const { user } = await openDashboard('/admin/dashboard', mockSuperAdmin);
    const query = sectionByTitle('조회 조건');
    await user.selectOptions(within(query).getByLabelText('구역'), 'PZ002');
    await user.click(within(query).getByRole('button', { name: '조회' }));

    const selected = expectedTotals(DEFAULT_PERIOD, ['PZ002']).overCount;
    const compare = expectedTotals(OTHER_PERIOD, ['PZ002']).overCount;
    await waitFor(() => expect(cell('비교 기간')).toHaveTextContent(`${commas(compare)}건`));
    expect(cell('선택 기간')).toHaveTextContent(`${commas(selected)}건`);
    expect(cell('차이(선택 − 비교)')).toHaveTextContent(`${signed(selected - compare)}건`);
    expect(summaryBodies('admin')).toContainEqual({ period_start: OTHER_PERIOD, zone_id: 'PZ002' });
    expect(summaryBodies('admin')).toContainEqual({ period_start: DEFAULT_PERIOD, zone_id: 'PZ002' });
  });

  it('(③) 비교 기간을 선택 기간과 같게 하면 입력란 오류를 보이고 더 부르지 않는다', async () => {
    const { user } = await openDashboard('/admin/dashboard', mockSuperAdmin);
    await waitFor(() => expect(cell('비교 기간')).toHaveTextContent('건'));
    const before = dashboardCalls('admin').summary;

    fireEvent.change(compareDateInput(), { target: { value: '2026-11-29' } });
    await user.click(within(card()).getByRole('button', { name: '비교' }));

    expect(compareDateInput()).toHaveAttribute('aria-invalid', 'true');
    expect(fieldErrorOf(compareDateInput())).toHaveTextContent('선택 기간과 다른 기간을 고르세요.');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(dashboardCalls('admin').summary).toBe(before);
    // 이전 비교 값은 그대로다.
    expect(cell('비교 기간')).toHaveTextContent('2026-11-28 00:00:00 ~ 2026-11-28 12:00:00');
  });

  it('(④) 결과가 없는 비교 기간(11-20)은 그쪽에 안내를, 차이에 —를 보인다', async () => {
    const { user } = await openDashboard('/admin/dashboard', mockSuperAdmin);

    fireEvent.change(compareDateInput(), { target: { value: '2026-11-20' } });
    await user.click(within(card()).getByRole('button', { name: '비교' }));

    await expect
      .poll(() => summaryBodies('admin'))
      .toContainEqual({ period_start: '2026-11-20 00:00:00', zone_id: null });
    await waitFor(() =>
      expect(cell('비교 기간')).toHaveTextContent('조건에 맞는 데이터가 없습니다'),
    );
    expect(cell('비교 기간')).toHaveTextContent('2026-11-20 00:00:00 ~ 2026-11-20 12:00:00');
    expect(cell('비교 기간')).not.toHaveTextContent('0건');
    expect(cell('차이(선택 − 비교)').querySelector('.comparison__value')?.textContent).toBe('—');
    // 선택 기간 값은 그대로다.
    expect(cell('선택 기간')).toHaveTextContent(
      `${commas(expectedTotals(DEFAULT_PERIOD).overCount)}건`,
    );
    expect(screen.queryByText('데이터를 불러오지 못했습니다')).not.toBeInTheDocument();
  });

  it('반영된 기간이 하나뿐이면 비교 기간을 비워 두고 고르도록 안내하며 비교 summary를 부르지 않는다', async () => {
    server.use(
      http.get(apiUrl(DASHBOARD_PATHS.admin.filters), () =>
        HttpResponse.json({
          scope: 'all',
          zones: [...mockZones],
          periods: [
            {
              period_start: DEFAULT_PERIOD,
              period_end: '2026-11-29 12:00:00',
              uploaded_at: '2026-11-30 09:30:00',
            },
          ],
          default_period_start: DEFAULT_PERIOD,
        } satisfies DashboardFilters),
      ),
    );
    const { user } = await openDashboard('/admin/dashboard', mockSuperAdmin);

    expect(cell('비교 기간')).toHaveTextContent('비교할 기간 시작 시각을 고르세요.');
    expect(compareDateInput()).toHaveValue('');
    expect(cell('차이(선택 − 비교)')).toHaveTextContent('—');
    expect(summaryBodies('admin')).toEqual([{ period_start: DEFAULT_PERIOD, zone_id: null }]);

    // 비워 둔 채 '비교'를 누르면 같은 안내를 입력란 오류로 보인다.
    await user.click(within(card()).getByRole('button', { name: '비교' }));
    expect(fieldErrorOf(compareDateInput())).toHaveTextContent('비교할 기간 시작 시각을 고르세요.');
    expect(summaryBodies('admin')).toHaveLength(1);
  });
});
