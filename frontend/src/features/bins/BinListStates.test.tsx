import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { BIN_PATHS } from '../../api/config';
import type { BinFilters, BinListResponse } from '../../api/types';
import { mockZones } from '../../mocks/dashboardData';
import { mockDb } from '../../mocks/db';
import { mockSuperAdmin, mockUser, mockUserWithoutZones } from '../../mocks/fixtures';
import { apiUrl, binsCallKey } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import {
  binsCalls,
  binTableIds,
  conditionsRegion,
  expectedConditionRows,
  expectedCounts,
  expectedRecommended,
  lastListBody,
  listBodies,
  listRegion,
  relaxBinsAsyncTimeout,
  settle,
  tab,
  USER01_ZONES,
} from '../../test/bins';
import {
  DEFAULT_PERIOD,
  FIRST_LOAD_TIMEOUT_MS,
  metaValue,
  openDashboard,
  OTHER_PERIOD,
  showsZeroCount,
} from '../../test/dashboard';
import { renderApp, waitForPath } from '../../test/renderApp';

relaxBinsAsyncTimeout();

const LOAD_ERROR = '데이터를 불러오지 못했습니다';
const NO_DATA = '조건에 맞는 데이터가 없습니다';

async function openListShell(path: '/bins' | '/admin/bins', account = mockUser) {
  mockDb.signIn(account);
  const app = renderApp(path);
  await screen.findByRole('heading', { level: 1, name: '수거함' }, { timeout: FIRST_LOAD_TIMEOUT_MS });
  return app;
}

/**
 * 화면에 0 값(0개·0건·0.0%·0.0%p·홀로 쓴 숫자 0)이 보이는지. 시각(00:00:00)·ID(PZ001)·행 수(10개) 속 0은 세지 않는다.
 * `withoutTabCounts`이면 탭 이름의 건수는 뺀다. 탭 건수는 조회 결과에서 집계된 실제 0이므로 0으로 보인다
 * (명세 4절 '빈 조회 결과'). 그 밖의 값은 결과가 없을 때 0으로 쓰지 않는다.
 */
function showsZeroValue({ withoutTabCounts = false } = {}): boolean {
  const body = document.body.cloneNode(true) as HTMLElement;
  if (withoutTabCounts) body.querySelectorAll('[role="tab"] .tab__count').forEach((node) => node.remove());
  const text = body.textContent ?? '';
  return (
    showsZeroCount(body) || /(^|[^\d.])0\.0%/.test(text) || /(^|[^\w.,:-])0(?![\w.,:])/.test(text)
  );
}

describe('수거함 목록 상태별 표시(AC-5)', () => {
  it('(①) 담당 구역이 없는 mock-user02는 "담당 구역이 없습니다"만 보이고 list를 부르지 않는다', async () => {
    await openListShell('/bins', mockUserWithoutZones);

    expect(await screen.findByText('담당 구역이 없습니다')).toBeInTheDocument();
    await settle();
    expect(binsCalls('user').filters).toBeGreaterThanOrEqual(1);
    expect(binsCalls('user').list).toBe(0);
    expect(screen.queryByRole('region', { name: '조회 조건' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '수거함 목록' })).not.toBeInTheDocument();
    expect(screen.queryByText('반영된 결과가 없습니다')).not.toBeInTheDocument();
  });

  it('(②) 반영된 기간이 없으면 "반영된 결과가 없습니다"만 보이고 list를 부르지 않는다', async () => {
    server.use(
      http.get(apiUrl(BIN_PATHS.admin.filters), () =>
        HttpResponse.json({
          scope: 'all',
          zones: [...mockZones],
          periods: [],
          default_period_start: null,
          bin_types: ['종이팩', '투명페트병'],
        } satisfies BinFilters),
      ),
    );
    await openListShell('/admin/bins', mockSuperAdmin);

    expect(await screen.findByText('반영된 결과가 없습니다')).toBeInTheDocument();
    await settle();
    expect(binsCalls('admin').list).toBe(0);
    expect(screen.queryByRole('region', { name: '조회 조건' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '수거함 목록' })).not.toBeInTheDocument();
    expect(screen.queryByText('담당 구역이 없습니다')).not.toBeInTheDocument();
  });

  it('(③) result가 null이면 조회 조건은 남기고 "조건에 맞는 데이터가 없습니다"를 보이며 0 값을 보이지 않는다', async () => {
    server.use(
      http.post(apiUrl(BIN_PATHS.admin.list), async ({ request }) => {
        const body = (await request.clone().json()) as { period_start: string };
        mockDb.recordCall(binsCallKey('admin', 'list'), body);
        return HttpResponse.json({
          period_start: body.period_start,
          period_end: '2026-11-29 12:00:00',
          result: null,
        } satisfies BinListResponse);
      }),
    );
    await openListShell('/admin/bins', mockSuperAdmin);

    expect(await within(await screen.findByRole('region', { name: '수거함 목록' })).findByText(NO_DATA)).toBeInTheDocument();
    expect(conditionsRegion()).toBeInTheDocument();
    expect(within(listRegion()).queryByRole('table')).not.toBeInTheDocument();
    // 탭 이름에 건수를 붙이지 않는다(모르는 값을 0으로 쓰지 않는다).
    expect(within(listRegion()).getByRole('tab', { name: '수거 권장' })).toBeInTheDocument();
    expect(screen.queryByText(/총 \d+개 중/)).not.toBeInTheDocument();
    expect(showsZeroValue()).toBe(false);
    expect(screen.queryByText(LOAD_ERROR)).not.toBeInTheDocument();
  });

  it('(③) total 0(검색어에 맞는 행 없음)이면 "조건에 맞는 데이터가 없습니다"를 보이고 표·0 값을 보이지 않는다', async () => {
    mockDb.signIn(mockUser);
    const { user } = renderApp('/bins');
    const conditions = await screen.findByRole('region', { name: '조회 조건' }, { timeout: FIRST_LOAD_TIMEOUT_MS });
    await user.type(within(conditions).getByLabelText('검색어'), '없는수거함');
    await user.click(within(conditions).getByRole('button', { name: '조회' }));

    await waitFor(() => expect(lastListBody('user')).toMatchObject({ keyword: '없는수거함', page: 1 }));
    expect(await within(listRegion()).findByText(NO_DATA)).toBeInTheDocument();
    expect(within(listRegion()).queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByText(/총 \d+개 중/)).not.toBeInTheDocument();
    expect(within(listRegion()).queryByRole('navigation', { name: '페이지 이동' })).not.toBeInTheDocument();
    // 탭 건수는 조회 결과에서 집계된 실제 값(여기서는 모두 0)이다. 원본 행에서 다시 계산한 값과 같다.
    const counts = expectedCounts(
      expectedConditionRows(DEFAULT_PERIOD, { zoneIds: USER01_ZONES, keyword: '없는수거함' }),
    );
    expect(counts).toEqual({ recommended: 0, all: 0, unknown: 0 });
    expect(tab('수거 권장')).toHaveAccessibleName(`수거 권장 ${counts.recommended}`);
    expect(tab('전체')).toHaveAccessibleName(`전체 ${counts.all}`);
    expect(tab('미확인')).toHaveAccessibleName(`미확인 ${counts.unknown}`);
    // 탭 건수 말고는 0 값을 보이지 않는다(탭 건수를 빼지 않으면 0이 보인다는 것도 확인해 검사가 0을 잡는지 본다).
    expect(showsZeroValue()).toBe(true);
    expect(showsZeroValue({ withoutTabCounts: true })).toBe(false);
  });

  it.each([
    ['500', () => HttpResponse.json({ code: 'INTERNAL_ERROR', message: '내부 오류', trace_id: 't-1' }, { status: 500 })],
    ['네트워크 오류', () => HttpResponse.error()],
  ])(
    '(④) list가 %s이면 불러오지 못했다는 안내와 다시 시도를 보이고, 다시 시도가 성공하면 행을 보인다',
    async (_label, failure) => {
      let failing = true;
      server.use(
        http.post(apiUrl(BIN_PATHS.user.list), async ({ request }) => {
          if (!failing) return undefined;
          mockDb.recordCall(binsCallKey('user', 'list'), await request.clone().json());
          return failure();
        }),
      );
      const { user } = await openListShell('/bins');

      const alert = await within(await screen.findByRole('region', { name: '수거함 목록' })).findByRole('alert');
      expect(alert).toHaveTextContent(LOAD_ERROR);
      expect(within(listRegion()).queryByRole('table')).not.toBeInTheDocument();
      expect(screen.queryByText(NO_DATA)).not.toBeInTheDocument();
      expect(showsZeroValue()).toBe(false);
      // 조회 조건은 남아 있다.
      expect(conditionsRegion()).toBeInTheDocument();
      const callsBeforeRetry = binsCalls('user').list;

      failing = false;
      await user.click(within(alert).getByRole('button', { name: '다시 시도' }));

      const expected = expectedRecommended(expectedConditionRows(DEFAULT_PERIOD, { zoneIds: USER01_ZONES }));
      await waitFor(() => expect(binTableIds()).toEqual(expected.map((row) => row.bin_id)));
      expect(binsCalls('user').list).toBeGreaterThan(callsBeforeRetry);
      expect(screen.queryByText(LOAD_ERROR)).not.toBeInTheDocument();
    },
  );

  it('(⑤) 대시보드에서 11-28·PZ005를 적용한 뒤 메뉴로 목록을 처음 열면 그 기간·구역으로 조회한다', async () => {
    const { user, router } = await openDashboard('/dashboard', mockUser);
    const dashboardConditions = screen.getByRole('region', { name: '조회 조건' });
    await user.click(
      within(dashboardConditions).getByRole('button', { name: '2026-11-28 00:00 ~ 2026-11-28 12:00' }),
    );
    await user.selectOptions(within(dashboardConditions).getByLabelText('구역'), 'PZ005');
    await user.click(within(dashboardConditions).getByRole('button', { name: '조회' }));
    await waitFor(() => expect(metaValue('기준 기간')).toContain('2026-11-28 00:00:00 ~ 2026-11-28 12:00:00'));
    expect(binsCalls('user').list).toBe(0);

    await user.click(within(screen.getByRole('navigation', { name: '주 메뉴' })).getByRole('link', { name: '수거함' }));
    await waitForPath(router, '/bins');

    await waitFor(() => expect(listBodies('user').length).toBeGreaterThanOrEqual(1));
    expect(listBodies('user')[0]).toEqual({
      period_start: OTHER_PERIOD,
      zone_id: 'PZ005',
      bin_type: null,
      tab: 'recommended',
      status: null,
      keyword: '',
      sort: null,
      page: 1,
      page_size: 20,
    });
    const conditions = await screen.findByRole('region', { name: '조회 조건' });
    expect(within(conditions).getByLabelText('시작 날짜')).toHaveValue('2026-11-28');
    expect(within(conditions).getByLabelText('구역')).toHaveValue('PZ005');
    const expected = expectedRecommended(expectedConditionRows(OTHER_PERIOD, { zoneIds: ['PZ005'] }));
    await waitFor(() => expect(binTableIds()).toEqual(expected.map((row) => row.bin_id)));
    expect(router.state.location.search).toBe('');
  });
});
