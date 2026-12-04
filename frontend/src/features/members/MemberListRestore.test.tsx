import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockDb } from '../../mocks/db';
import { mockAdmin, mockSuperAdmin } from '../../mocks/fixtures';
import { FIRST_LOAD_TIMEOUT_MS } from '../../test/dashboard';
import {
  expectedMemberRow,
  expectedMembers,
  lastSearchBody,
  LONG_TEST_TIMEOUT_MS,
  memberCalls,
  memberConditionsRegion,
  memberLink,
  memberListRegion,
  memberTableRows,
  memberTitle,
  openMemberList,
  relaxMembersAsyncTimeout,
  searchBodies,
  waitForMemberListLoaded,
  waitForMemberListShown,
} from '../../test/members';
import { renderApp, submitLogin, waitForPath, type RenderedApp } from '../../test/renderApp';

relaxMembersAsyncTimeout();

const LEFT_SCROLL_Y = 480;
const PAGE2_BODY = { keyword: null, role: null, status: null, page: 2, size: 10 };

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

/** 행 수 10 → 2쪽. 단계마다 응답이 화면에 반영된 뒤 다음 조작을 한다. */
async function goToPage2(user: RenderedApp['user']) {
  await user.selectOptions(within(memberListRegion()).getByLabelText('한 페이지 행 수'), '10');
  await waitFor(() => expect(lastSearchBody()).toMatchObject({ page: 1, size: 10 }));
  await waitForMemberListLoaded();
  await waitFor(() => expect(memberTableRows()).toHaveLength(10));
  await user.click(within(memberListRegion()).getByRole('button', { name: '다음' }));
  await waitFor(() => expect(lastSearchBody()).toEqual(PAGE2_BODY));
  await waitForMemberListLoaded();
  const expected = expectedMembers().slice(10, 20);
  await waitFor(() => expect(memberTableRows()).toEqual(expected.map(expectedMemberRow)));
  return expected;
}

/**
 * 새 탭으로 여는 클릭(수식키·가운데 버튼)을 보낸다. 화면(React 루트)이 이벤트를 처리한 뒤 document에서
 * 기본 동작만 막아 jsdom이 페이지 이동을 시도하지 않게 한다(화면 처리에는 영향이 없다).
 */
function clickLeavingDefaultToBrowser(link: HTMLElement, init: MouseEventInit) {
  const stopNavigation = (event: Event) => event.preventDefault();
  document.addEventListener('click', stopNavigation);
  try {
    fireEvent.click(link, init);
  } finally {
    document.removeEventListener('click', stopNavigation);
  }
}

function mainMenu() {
  return screen.getByRole('navigation', { name: '주 메뉴' });
}

describe('회원 목록 위치 복원(AC-4 ⑥⑦⑧⑨)', () => {
  it.each([
    ['"회원 목록으로" 링크', 'link'],
    ['브라우저 뒤로 가기', 'back'],
  ] as const)(
    '(⑥) 2쪽(행 수 10)에서 상세로 갔다가 %s로 돌아오면 같은 본문으로 다시 조회하고 초점·스크롤을 되돌린다',
    async (_label, way) => {
      const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
      const { user, router, store } = await openMemberList(mockSuperAdmin);
      const expected = await goToPage2(user);
      const target = expected[4];

      setScrollY(LEFT_SCROLL_Y);
      await user.click(memberLink(target.user.login_id));
      await waitForPath(router, `/admin/members/${target.user.id}`);
      await screen.findByRole('heading', { level: 1, name: memberTitle(target) }, { timeout: FIRST_LOAD_TIMEOUT_MS });
      expect(store.getState().members.restore).toEqual({ memberId: target.user.id, scrollY: LEFT_SCROLL_Y });
      expect(scrollTo).not.toHaveBeenCalled();
      setScrollY(0);
      const callsBeforeBack = memberCalls('search');

      if (way === 'link') {
        await user.click(screen.getByRole('link', { name: '회원 목록으로' }));
      } else {
        await act(async () => {
          await router.navigate(-1);
        });
      }
      await waitForPath(router, '/admin/members');

      await waitFor(() => expect(memberCalls('search')).toBeGreaterThan(callsBeforeBack));
      expect(searchBodies().slice(callsBeforeBack)).toEqual([PAGE2_BODY]);
      await waitForMemberListShown();
      expect(memberTableRows()).toEqual(expected.map(expectedMemberRow));
      expect(within(memberListRegion()).getByText(`총 ${expectedMembers().length}명 중 11–20`)).toBeInTheDocument();
      expect(within(memberListRegion()).getByLabelText('한 페이지 행 수')).toHaveValue('10');
      await waitFor(() => expect(memberLink(target.user.login_id)).toHaveFocus());
      expect(scrollTo).toHaveBeenCalledWith(0, LEFT_SCROLL_Y);
      expect(store.getState().members.restore).toBeNull();
      expect(router.state.location.search).toBe('');
    },
    LONG_TEST_TIMEOUT_MS,
  );

  it('(⑦) Ctrl·Cmd·Shift 클릭은 복원 정보를 남기지 않고, 메뉴로 목록을 다시 열면 초점·스크롤을 되돌리지 않는다', async () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    const { user, router, store } = await openMemberList(mockSuperAdmin);
    const target = expectedMembers()[3];
    setScrollY(LEFT_SCROLL_Y);

    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
      clickLeavingDefaultToBrowser(memberLink(target.user.login_id), init);
      expect(store.getState().members.restore).toBeNull();
    }
    expect(router.state.location.pathname).toBe('/admin/members');

    await user.click(within(mainMenu()).getByRole('link', { name: '대시보드' }));
    await waitForPath(router, '/admin/dashboard');
    await user.click(within(mainMenu()).getByRole('link', { name: '회원 관리' }));
    await waitForPath(router, '/admin/members');
    await waitForMemberListShown();
    expect(memberLink(target.user.login_id)).not.toHaveFocus();
    expect(scrollTo).not.toHaveBeenCalled();
    expect(router.state.location.search).toBe('');
  });

  it('(S5 권고) 완료 안내가 보인 뒤 회원 상세로 갔다가 뒤로 가기로 목록에 돌아오면 안내가 없고 목록 위치는 되돌린다', async () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    mockDb.signIn(mockSuperAdmin);
    // 회원을 삭제한 뒤 목록으로 온 것과 같은 진입(라우터 state의 완료 안내)
    const { user, router, store } = renderApp({ pathname: '/admin/members', state: { memberNotice: 'deleted' } });
    expect(await screen.findByText('회원을 삭제했습니다.', {}, { timeout: FIRST_LOAD_TIMEOUT_MS })).toHaveAttribute(
      'role',
      'status',
    );
    await waitForMemberListShown(FIRST_LOAD_TIMEOUT_MS);
    // 안내를 꺼낸 뒤 history state에서 지웠다.
    await waitFor(() => expect(router.state.location.state).toBeNull());
    expect(screen.getByText('회원을 삭제했습니다.')).toBeInTheDocument();
    const target = expectedMembers()[2];

    setScrollY(LEFT_SCROLL_Y);
    await user.click(memberLink(target.user.login_id));
    await waitForPath(router, `/admin/members/${target.user.id}`);
    await screen.findByRole('heading', { level: 1, name: memberTitle(target) }, { timeout: FIRST_LOAD_TIMEOUT_MS });
    expect(store.getState().members.restore).toEqual({ memberId: target.user.id, scrollY: LEFT_SCROLL_Y });
    setScrollY(0);

    await act(async () => {
      await router.navigate(-1);
    });
    await waitForPath(router, '/admin/members');
    await waitForMemberListShown();

    expect(screen.queryByText('회원을 삭제했습니다.')).not.toBeInTheDocument();
    await waitFor(() => expect(memberLink(target.user.login_id)).toHaveFocus());
    expect(scrollTo).toHaveBeenCalledWith(0, LEFT_SCROLL_Y);

    // 앞으로 갔다가 다시 뒤로 와도 안내는 없다.
    await act(async () => {
      await router.navigate(1);
    });
    await waitForPath(router, `/admin/members/${target.user.id}`);
    await act(async () => {
      await router.navigate(-1);
    });
    await waitForPath(router, '/admin/members');
    await waitForMemberListShown();
    expect(screen.queryByText('회원을 삭제했습니다.')).not.toBeInTheDocument();
  });

  it('(S5 권고) 등록 완료 안내도 상세에서 한 번만 보이고, 다른 화면에 갔다가 뒤로 가기로 돌아오면 없다', async () => {
    const target = expectedMembers()[0];
    mockDb.signIn(mockSuperAdmin);
    const { user, router } = renderApp({
      pathname: `/admin/members/${target.user.id}`,
      state: { memberNotice: 'created' },
    });
    await screen.findByRole('heading', { level: 1, name: memberTitle(target) }, { timeout: FIRST_LOAD_TIMEOUT_MS });
    expect(screen.getByText('회원을 등록했습니다.')).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.state).toBeNull());

    await user.click(within(mainMenu()).getByRole('link', { name: '대시보드' }));
    await waitForPath(router, '/admin/dashboard');
    await act(async () => {
      await router.navigate(-1);
    });
    await waitForPath(router, `/admin/members/${target.user.id}`);
    await screen.findByRole('heading', { level: 1, name: memberTitle(target) }, { timeout: FIRST_LOAD_TIMEOUT_MS });
    expect(screen.queryByText('회원을 등록했습니다.')).not.toBeInTheDocument();
  });

  it('(R-4) 일반 클릭으로 상세에 갔다가 메뉴로 목록을 열면 위치를 되돌리지 않고 복원 정보를 버린다', async () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    const { user, router, store } = await openMemberList(mockSuperAdmin);
    const target = expectedMembers()[2];
    setScrollY(LEFT_SCROLL_Y);
    await user.click(memberLink(target.user.login_id));
    await screen.findByRole('heading', { level: 1, name: memberTitle(target) }, { timeout: FIRST_LOAD_TIMEOUT_MS });
    expect(store.getState().members.restore).not.toBeNull();

    await user.click(within(mainMenu()).getByRole('link', { name: '회원 관리' }));
    await waitForPath(router, '/admin/members');
    await waitForMemberListShown();
    await waitFor(() => expect(store.getState().members.restore).toBeNull());
    expect(memberLink(target.user.login_id)).not.toHaveFocus();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it(
    '(⑨) 로그아웃 뒤 다시 로그인하면 목록 조건이 기본값이다',
    async () => {
      const { user, router, store } = await openMemberList(mockSuperAdmin);
      await user.type(within(memberConditionsRegion()).getByLabelText('검색어'), 'member');
      await user.selectOptions(within(memberConditionsRegion()).getByLabelText('상태'), 'active');
      await user.click(within(memberConditionsRegion()).getByRole('button', { name: '조회' }));
      await waitFor(() => expect(lastSearchBody()).toMatchObject({ keyword: 'member', status: 'active' }));
      await waitForMemberListLoaded();
      await user.selectOptions(within(memberListRegion()).getByLabelText('한 페이지 행 수'), '50');
      await waitFor(() => expect(lastSearchBody()).toMatchObject({ size: 50 }));
      await waitForMemberListLoaded();

      await user.click(screen.getByRole('button', { name: '로그아웃' }));
      await waitForPath(router, '/admin/login');
      expect(store.getState().members).toEqual({
        conditions: { keyword: '', role: null, status: null, page: 1, pageSize: 20 },
        restore: null,
      });

      await submitLogin(user, mockAdmin.user.login_id, mockAdmin.password, '관리자 로그인');
      await waitFor(() => expect(router.state.location.pathname).not.toBe('/admin/login'));
      const callsBefore = memberCalls('search');
      await user.click(within(await screen.findByRole('navigation', { name: '주 메뉴' })).getByRole('link', { name: '회원 관리' }));
      await waitForPath(router, '/admin/members');
      await waitFor(() => expect(memberCalls('search')).toBeGreaterThan(callsBefore));
      expect(searchBodies()[callsBefore]).toEqual({ keyword: null, role: null, status: null, page: 1, size: 20 });
      expect(mockDb.currentSession()?.user.login_id).toBe(mockAdmin.user.login_id);
      await waitForMemberListShown();
      expect(within(memberConditionsRegion()).getByLabelText('검색어')).toHaveValue('');
      expect(within(memberConditionsRegion()).getByLabelText('상태')).toHaveValue('');
      expect(within(memberListRegion()).getByLabelText('한 페이지 행 수')).toHaveValue('20');
    },
    LONG_TEST_TIMEOUT_MS,
  );
});
