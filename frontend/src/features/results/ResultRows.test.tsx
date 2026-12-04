/**
 * 반영된 결과 행 조회(S7 AC-8). 기대값은 목 원본(dashboardData)에서 테스트가 따로 고른다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_RESULT_PATHS } from '../../api/config';
import { mockResultSets } from '../../mocks/dashboardData';
import { mockAdmin, mockSuperAdmin } from '../../mocks/fixtures';
import { apiUrl } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import { fieldErrorOf } from '../../test/renderApp';
import {
  bodyRows,
  openResults,
  region,
  relaxResultsAsyncTimeout,
  resultBodies,
  resultCalls,
  waitForIdle,
} from '../../test/results';

beforeAll(() => {
  relaxResultsAsyncTimeout();
});

const DEFAULT_PERIOD = '2026-11-29 00:00:00';
const OTHER_PERIOD = '2026-11-28 00:00:00';

function rowsArea(): HTMLElement {
  return region('반영된 결과 행');
}

async function list(name: '최신 상태 행' | '시간대 집계 행'): Promise<HTMLElement> {
  const container = await within(rowsArea()).findByRole('region', { name });
  await waitForIdle(container);
  await within(container).findByRole('table');
  return container;
}

describe('반영된 결과 행(AC-8)', () => {
  it("기본은 가장 최근 기간, 구역 ID ' PZ001 '로 검색하면 본문에 period_start·zone_id 'PZ001'·page 1·size가 실린다", async () => {
    const { user } = await openResults(mockAdmin);
    await list('최신 상태 행');
    expect(resultBodies('bin-latest')[0]).toEqual({ period_start: DEFAULT_PERIOD, zone_id: null, bin_id: null, page: 1, size: 20 });
    expect(within(rowsArea()).getByLabelText('기준 기간')).toHaveValue(DEFAULT_PERIOD);

    await user.type(within(rowsArea()).getByLabelText('구역 ID'), ' PZ001 ');
    await user.click(within(rowsArea()).getByRole('button', { name: '검색' }));
    await waitFor(() =>
      expect(resultBodies('bin-latest').at(-1)).toEqual({
        period_start: DEFAULT_PERIOD,
        zone_id: 'PZ001',
        bin_id: null,
        page: 1,
        size: 20,
      }),
    );
    expect(resultBodies('bin-hourly').at(-1)).toMatchObject({ period_start: DEFAULT_PERIOD, zone_id: 'PZ001', page: 1 });

    const latest = await list('최신 상태 행');
    await waitFor(() => expect(bodyRows(within(latest).getByRole('table'))).toHaveLength(8));
    const rows = bodyRows(within(latest).getByRole('table'));
    const expected = mockResultSets.find((set) => set.period_start === DEFAULT_PERIOD)?.latest.filter((row) => row.zone_id === 'PZ001') ?? [];
    expect(rows.map((row) => row[1])).toEqual(expected.map((row) => `${row.bin_name} (${row.bin_id})`));

    // 미확인(B003: fill_pct·is_over_threshold·measured_at null)은 '미확인'이고 0이 아니다.
    const unknown = rows.find((row) => row[1].includes('(B003)'));
    expect(unknown?.[3]).toBe('미확인');
    expect(unknown?.[5]).toBe('미확인');
    expect(unknown?.[7]).toBe('미확인');
    expect(unknown?.join('|')).not.toMatch(/(^|\|)0(\.0)?%?(\||$)/);
    const unknownBadge = within(latest).getAllByText('미확인').find((element) => element.getAttribute('data-tone') === 'unknown');
    expect(unknownBadge).toBeDefined();
    // 초과·정상은 색+텍스트
    const overRow = expected.find((row) => row.is_over_threshold === 1);
    if (overRow) {
      const row = rows.find((cells) => cells[1].includes(`(${overRow.bin_id})`));
      expect(row?.[7]).toBe('초과');
    }
    const normal = within(latest).getAllByText('정상')[0];
    expect(normal).toHaveAttribute('data-tone', 'normal');
  });

  it('기준 기간을 바꾸고 수거함 ID로 검색하며, 시간대 집계 목록은 페이지를 옮길 수 있다', async () => {
    const { user } = await openResults(mockSuperAdmin);
    const hourly = await list('시간대 집계 행');
    const total = mockResultSets.find((set) => set.period_start === DEFAULT_PERIOD)?.hourly.length ?? 0;
    expect(within(hourly).getByText(new RegExp(`총 ${total.toLocaleString('en-US')}행 중 1–20`))).toBeInTheDocument();

    await user.click(within(hourly).getByRole('button', { name: '2쪽' }));
    await waitFor(() => expect(resultBodies('bin-hourly').at(-1)).toMatchObject({ page: 2, size: 20, period_start: DEFAULT_PERIOD }));
    await waitFor(() => expect(within(hourly).getByText(/중 21–40/)).toBeInTheDocument());
    // 최신 상태 목록의 쪽은 그대로
    expect(resultBodies('bin-latest').at(-1)).toMatchObject({ page: 1 });

    await user.selectOptions(within(rowsArea()).getByLabelText('기준 기간'), OTHER_PERIOD);
    await user.type(within(rowsArea()).getByLabelText('수거함 ID'), 'B004');
    await user.click(within(rowsArea()).getByRole('button', { name: '검색' }));
    await waitFor(() =>
      expect(resultBodies('bin-hourly').at(-1)).toEqual({ period_start: OTHER_PERIOD, zone_id: null, bin_id: 'B004', page: 1, size: 20 }),
    );
    const expected = mockResultSets.find((set) => set.period_start === OTHER_PERIOD)?.hourly.filter((row) => row.bin_id === 'B004') ?? [];
    await waitFor(() => expect(bodyRows(within(hourly).getByRole('table'))).toHaveLength(expected.length));
    expect(bodyRows(within(hourly).getByRole('table')).map((row) => row[2])).toEqual(expected.map((row) => row.hour_start));
  });

  it('현재 결과가 없으면 행 검색 요청 없이 빈 안내', async () => {
    server.use(http.get(apiUrl(ADMIN_RESULT_PATHS.active), () => HttpResponse.json({ periods: [] })));
    await openResults(mockSuperAdmin);
    expect(await within(rowsArea()).findByText('반영된 현재 결과가 없어 조회할 행이 없습니다.')).toBeInTheDocument();
    expect(within(region('현재 결과')).getByText('반영된 현재 결과가 없습니다.')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(resultCalls('bin-latest')).toBe(0);
    expect(resultCalls('bin-hourly')).toBe(0);
  });

  it('400 field 오류는 그 입력란에 붙는다', async () => {
    const { user } = await openResults(mockSuperAdmin);
    await list('최신 상태 행');
    server.use(
      http.post(apiUrl(ADMIN_RESULT_PATHS.binLatestSearch), () =>
        HttpResponse.json({ code: 'VALIDATION_ERROR', message: '50자 이하로 입력하세요.', field: 'zone_id' }, { status: 400 }),
      ),
    );
    await user.type(within(rowsArea()).getByLabelText('구역 ID'), 'Z'.repeat(51));
    await user.click(within(rowsArea()).getByRole('button', { name: '검색' }));
    const zone = within(rowsArea()).getByLabelText('구역 ID');
    await waitFor(() => expect(fieldErrorOf(zone)).toHaveTextContent('50자 이하로 입력하세요.'));
    expect(screen.getAllByText('조회 조건을 확인해 주세요.').length).toBeGreaterThan(0);
  });

  it('현재 결과 조회가 실패하면 다시 시도 안내를 보인다', async () => {
    server.use(
      http.get(apiUrl(ADMIN_RESULT_PATHS.active), () =>
        HttpResponse.json({ code: 'INTERNAL_ERROR', message: '서버 오류' }, { status: 500 }),
      ),
    );
    await openResults(mockSuperAdmin);
    const alert = await within(region('현재 결과')).findByRole('alert');
    expect(alert).toHaveTextContent('데이터를 불러오지 못했습니다');
    expect(within(alert).getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
  });
});
