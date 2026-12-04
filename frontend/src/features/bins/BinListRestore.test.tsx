import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockDb } from '../../mocks/db';
import { mockAdmin, mockSuperAdmin, mockUser } from '../../mocks/fixtures';
import {
  binsCalls,
  binTableIds,
  conditionsRegion,
  expectedAllTab,
  expectedConditionRows,
  expectedSorted,
  lastListBody,
  listBodies,
  listRegion,
  openBinList,
  relaxBinsAsyncTimeout,
  settle,
  tab,
  USER01_ZONES,
  waitForListLoaded,
} from '../../test/bins';
import { DEFAULT_PERIOD, FIRST_LOAD_TIMEOUT_MS } from '../../test/dashboard';
import { submitLogin, waitForPath, type RenderedApp } from '../../test/renderApp';

relaxBinsAsyncTimeout();

const LEFT_SCROLL_Y = 640;
const FILL_DESC = { key: 'fill_pct', direction: 'desc' } as const;

let scrollYDescriptor: PropertyDescriptor | undefined;

beforeEach(() => {
  scrollYDescriptor = Object.getOwnPropertyDescriptor(window, 'scrollY');
});

afterEach(() => {
  if (scrollYDescriptor) Object.defineProperty(window, 'scrollY', scrollYDescriptor);
});

function setScrollY(value: number) {
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => value });
}

function sortHeader() {
  return within(listRegion()).getByRole('columnheader', { name: /적재율/ });
}

/**
 * 전체 탭 → (구역) → 적재율 내림차순 → 행 수 10까지 조작한다. 단계마다 응답을 받아 그릴 때까지 기다려
 * 다음 조작(특히 페이지 이동)이 직전 응답의 표·버튼에 닿지 않게 한다.
 */
async function applyAllTabFillDesc(user: RenderedApp['user'], zoneId: string | null) {
  await user.click(tab('전체'));
  await waitFor(() => expect(lastListBody('user')).toMatchObject({ tab: 'all' }));
  await waitForListLoaded();
  if (zoneId) {
    await user.selectOptions(within(conditionsRegion()).getByLabelText('구역'), zoneId);
    await user.click(within(conditionsRegion()).getByRole('button', { name: '조회' }));
    await waitFor(() => expect(lastListBody('user')).toMatchObject({ zone_id: zoneId }));
    await waitForListLoaded();
  }
  await user.click(within(listRegion()).getByRole('button', { name: '적재율(%)' }));
  await waitFor(() => expect(lastListBody('user')).toMatchObject({ sort: { key: 'fill_pct', direction: 'asc' } }));
  await waitForListLoaded();
  await user.click(within(listRegion()).getByRole('button', { name: '적재율(%)' }));
  await waitFor(() => expect(lastListBody('user')).toMatchObject({ sort: FILL_DESC }));
  await waitForListLoaded();
  await user.selectOptions(within(listRegion()).getByLabelText('한 페이지 행 수'), '10');
  await waitFor(() => expect(lastListBody('user')).toMatchObject({ size: 10, page: 1 }));
  await waitForListLoaded();
}

/** 목록 화면에 보이는 조건이 떠나기 전과 같은지 */
function expectShownConditions(zoneId: string, page: number) {
  expect(tab('전체')).toHaveAttribute('aria-selected', 'true');
  expect(within(conditionsRegion()).getByLabelText('시작 날짜')).toHaveValue('2026-11-29');
  expect(within(conditionsRegion()).getByLabelText('구역')).toHaveValue(zoneId);
  expect(sortHeader()).toHaveAttribute('aria-sort', 'descending');
  expect(within(listRegion()).getByLabelText('한 페이지 행 수')).toHaveValue('10');
  const status = within(listRegion()).getByRole('group', { name: '상태' });
  expect(within(status).getByRole('button', { name: '전체' })).toHaveAttribute('aria-pressed', 'true');
  expect(within(listRegion()).getByRole('button', { name: `${page}쪽` })).toHaveAttribute('aria-current', 'page');
}

describe('목록 위치 복원(AC-7)', () => {
  it('(①) 전체 탭·적재율 내림차순·행 수 10·2쪽에서 상세로 갔다가 "목록으로"를 누르면 같은 조건·초점·스크롤로 돌아온다', async () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    const { user, router } = await openBinList('/bins', mockUser);
    await applyAllTabFillDesc(user, null);
    await user.click(within(listRegion()).getByRole('button', { name: '다음' }));
    await waitFor(() => expect(lastListBody('user')).toMatchObject({ page: 2 }));

    const expected = expectedSorted(
      expectedAllTab(expectedConditionRows(DEFAULT_PERIOD, { zoneIds: USER01_ZONES })),
      FILL_DESC,
    ).slice(10, 20);
    await waitFor(() => expect(binTableIds()).toEqual(expected.map((row) => row.bin_id)));
    const bodyBeforeLeaving = lastListBody('user');
    expect(bodyBeforeLeaving).toEqual({
      period_start: DEFAULT_PERIOD,
      zone_id: null,
      bin_type: null,
      tab: 'all',
      status: null,
      keyword: '',
      sort: FILL_DESC,
      page: 2,
      size: 10,
    });
    const target = expected[3];

    setScrollY(LEFT_SCROLL_Y);
    await user.click(within(listRegion()).getByRole('link', { name: new RegExp(target.bin_id) }));
    await waitForPath(router, `/bins/${target.bin_id}`);
    await screen.findByRole(
      'heading',
      { level: 1, name: `${target.bin_name} (${target.bin_id})` },
      { timeout: FIRST_LOAD_TIMEOUT_MS },
    );
    setScrollY(0);
    const listCallsBeforeBack = binsCalls('user').list;
    // 상세로 떠날 때는 되돌리지 않는다.
    expect(scrollTo).not.toHaveBeenCalled();

    await user.click(screen.getByRole('link', { name: '목록으로' }));
    await waitForPath(router, '/bins');

    // 같은 본문으로 다시 부른다.
    await waitFor(() => expect(binsCalls('user').list).toBeGreaterThan(listCallsBeforeBack));
    expect(listBodies('user').slice(listCallsBeforeBack)).toEqual([bodyBeforeLeaving]);
    await waitFor(() => expect(binTableIds()).toEqual(expected.map((row) => row.bin_id)));
    expectShownConditions('', 2);
    expect(within(listRegion()).getByText(/총 \d+개 중 11–20/)).toBeInTheDocument();
    // 방금 본 수거함 링크에 초점, 떠날 때의 스크롤 위치
    await waitFor(() =>
      expect(within(listRegion()).getByRole('link', { name: new RegExp(target.bin_id) })).toHaveFocus(),
    );
    expect(scrollTo).toHaveBeenCalledWith(0, LEFT_SCROLL_Y);
    expect(router.state.location.search).toBe('');
  });

  it('(②) PZ005·전체 탭·적재율 내림차순·행 수 10에서 상세로 갔다가 브라우저 뒤로 가기를 해도 같은 조건으로 돌아온다', async () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    const { user, router } = await openBinList('/bins', mockUser);
    await applyAllTabFillDesc(user, 'PZ005');

    const expected = expectedSorted(
      expectedAllTab(expectedConditionRows(DEFAULT_PERIOD, { zoneIds: ['PZ005'] })),
      FILL_DESC,
    );
    await waitFor(() => expect(binTableIds()).toEqual(expected.slice(0, 10).map((row) => row.bin_id)));
    const bodyBeforeLeaving = lastListBody('user');
    expect(bodyBeforeLeaving).toEqual({
      period_start: DEFAULT_PERIOD,
      zone_id: 'PZ005',
      bin_type: null,
      tab: 'all',
      status: null,
      keyword: '',
      sort: FILL_DESC,
      page: 1,
      size: 10,
    });
    const target = expected[expected.length - 1];

    setScrollY(320);
    await user.click(within(listRegion()).getByRole('link', { name: new RegExp(target.bin_id) }));
    await waitForPath(router, `/bins/${target.bin_id}`);
    await screen.findByRole('link', { name: '목록으로' });
    const listCallsBeforeBack = binsCalls('user').list;

    await act(async () => {
      await router.navigate(-1);
    });
    await waitForPath(router, '/bins');

    await waitFor(() => expect(binsCalls('user').list).toBeGreaterThan(listCallsBeforeBack));
    expect(listBodies('user').slice(listCallsBeforeBack)).toEqual([bodyBeforeLeaving]);
    await waitFor(() => expect(binTableIds()).toEqual(expected.slice(0, 10).map((row) => row.bin_id)));
    expectShownConditions('PZ005', 1);
    await waitFor(() =>
      expect(within(listRegion()).getByRole('link', { name: new RegExp(target.bin_id) })).toHaveFocus(),
    );
    expect(scrollTo).toHaveBeenCalledWith(0, 320);
    expect(router.state.location.search).toBe('');
  });

  it.each([
    ['대시보드를 거쳐 메뉴로', true],
    ['바로 메뉴로', false],
  ])(
    '(R-8) 상세에서 %s 목록을 열면 조건은 유지하되 위치를 되돌리지 않고 복원 정보를 버린다',
    async (_label, viaDashboard) => {
      const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
      const { user, router, store } = await openBinList('/bins', mockUser);
      await user.click(tab('전체'));
      await waitFor(() => expect(lastListBody('user')).toMatchObject({ tab: 'all' }));
      await waitForListLoaded();
      const target = binTableIds()[5];

      setScrollY(480);
      await user.click(within(listRegion()).getByRole('link', { name: new RegExp(target) }));
      await waitForPath(router, `/bins/${target}`);
      await screen.findByRole('link', { name: '목록으로' }, { timeout: FIRST_LOAD_TIMEOUT_MS });
      expect(store.getState().bins.user.restore).toEqual({ binId: target, scrollY: 480 });
      setScrollY(0);

      const menu = () => screen.getByRole('navigation', { name: '주 메뉴' });
      if (viaDashboard) {
        await user.click(within(menu()).getByRole('link', { name: '대시보드' }));
        await waitForPath(router, '/dashboard');
      }
      const listCallsBefore = binsCalls('user').list;
      await user.click(within(menu()).getByRole('link', { name: '수거함' }));
      await waitForPath(router, '/bins');

      // 조건(전체 탭)은 그대로 다시 부른다.
      await waitFor(() => expect(binsCalls('user').list).toBeGreaterThan(listCallsBefore));
      expect(lastListBody('user')).toMatchObject({ tab: 'all', page: 1, size: 20 });
      await waitFor(() => expect(binTableIds()).toContain(target));
      await waitForListLoaded();
      await settle();
      expect(tab('전체')).toHaveAttribute('aria-selected', 'true');
      // 위치는 되돌리지 않는다.
      expect(scrollTo).not.toHaveBeenCalled();
      expect(within(listRegion()).getByRole('link', { name: new RegExp(target) })).not.toHaveFocus();
      expect(store.getState().bins.user.restore).toBeNull();
      expect(router.state.location.search).toBe('');
    },
  );

  it.each([
    ['Ctrl 클릭', { ctrlKey: true }],
    ['Meta(Cmd) 클릭', { metaKey: true }],
    ['Shift 클릭', { shiftKey: true }],
    ['Alt 클릭', { altKey: true }],
    ['가운데 버튼', { button: 1 }],
  ] as const)(
    '(S4 권고) 수거함 링크를 %s으로 새 탭에 열면 목록 복원 정보를 남기지 않고, 이후 뒤로 가기에도 그 수거함 기준 복원이 없다',
    async (_label, init) => {
      const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
      // 새 탭 열기는 브라우저 기본 동작이다. jsdom이 실제로 이동하지 않도록 React 처리 뒤(버블 끝)에서만 막는다.
      const blockDefault = (event: Event) => event.preventDefault();
      window.addEventListener('click', blockDefault);
      try {
        const { router, store } = await openBinList('/bins', mockUser);
        await waitForListLoaded();
        const target = binTableIds()[3];
        const link = within(listRegion()).getByRole('link', { name: new RegExp(target) });

        setScrollY(480);
        fireEvent.click(link, init);

        // 이 탭은 그대로이고 복원 정보도 없다.
        expect(router.state.location.pathname).toBe('/bins');
        expect(store.getState().bins.user.restore).toBeNull();

        // 그 수거함 상세를 이 탭에서 따로 열었다가 뒤로 가기로 목록에 돌아와도 복원(초점·스크롤)이 없다.
        await act(async () => {
          await router.navigate(`/bins/${target}`);
        });
        await screen.findByRole('link', { name: '목록으로' }, { timeout: FIRST_LOAD_TIMEOUT_MS });
        setScrollY(0);
        await act(async () => {
          await router.navigate(-1);
        });
        await waitForPath(router, '/bins');
        await waitFor(() => expect(binTableIds()).toContain(target));
        await waitForListLoaded();
        await settle();
        expect(scrollTo).not.toHaveBeenCalled();
        expect(within(listRegion()).getByRole('link', { name: new RegExp(target) })).not.toHaveFocus();
      } finally {
        window.removeEventListener('click', blockDefault);
      }
    },
  );

  it('(S4 권고) 일반 클릭은 목록 복원 정보를 남긴다(대조)', async () => {
    const { user, router, store } = await openBinList('/bins', mockUser);
    await waitForListLoaded();
    const target = binTableIds()[3];

    setScrollY(480);
    await user.click(within(listRegion()).getByRole('link', { name: new RegExp(target) }));

    await waitForPath(router, `/bins/${target}`);
    expect(store.getState().bins.user.restore).toEqual({ binId: target, scrollY: 480 });
  });

  it('(③) 로그아웃 뒤 다른 계정으로 로그인하면 목록 조건이 기본값이다', async () => {
    const { user, router, store } = await openBinList('/admin/bins', mockSuperAdmin);
    await user.click(tab('미확인'));
    await waitFor(() => expect(lastListBody('admin')).toMatchObject({ tab: 'unknown' }));
    await user.selectOptions(within(conditionsRegion()).getByLabelText('구역'), 'PZ003');
    await user.click(within(conditionsRegion()).getByRole('button', { name: '조회' }));
    await waitFor(() => expect(lastListBody('admin')).toMatchObject({ tab: 'unknown', zone_id: 'PZ003' }));

    await user.click(screen.getByRole('button', { name: '로그아웃' }));
    await waitForPath(router, '/admin/login');
    expect(store.getState().bins.admin).toEqual({ conditions: null, restore: null });

    await submitLogin(user, mockAdmin.user.login_id, mockAdmin.password, '관리자 로그인');
    await waitFor(() => expect(router.state.location.pathname).not.toBe('/admin/login'));
    const listCallsBefore = binsCalls('admin').list;
    await user.click(
      within(await screen.findByRole('navigation', { name: '주 메뉴' })).getByRole('link', { name: '수거함' }),
    );
    await waitForPath(router, '/admin/bins');

    await waitFor(() => expect(binsCalls('admin').list).toBeGreaterThan(listCallsBefore));
    expect(listBodies('admin')[listCallsBefore]).toEqual({
      period_start: DEFAULT_PERIOD,
      zone_id: null,
      bin_type: null,
      tab: 'recommended',
      status: null,
      keyword: '',
      sort: null,
      page: 1,
      size: 20,
    });
    expect(mockDb.currentSession()?.user.login_id).toBe(mockAdmin.user.login_id);
    const conditions = await screen.findByRole('region', { name: '조회 조건' });
    expect(within(conditions).getByLabelText('구역')).toHaveValue('');
    expect(await within(listRegion()).findByRole('tab', { name: /^수거 권장/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });
});
