import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { mockDb } from '../../mocks/db';
import { mockMember, mockSuperAdmin, MOCK_LOCKED_MEMBER_NUMBER } from '../../mocks/fixtures';
import { visibleText } from '../../test/bins';
import { FIRST_LOAD_TIMEOUT_MS } from '../../test/dashboard';
import {
  card,
  historyRows,
  LONG_TEST_TIMEOUT_MS,
  memberCalls,
  memberTitle,
  openMemberDetail,
  relaxMembersAsyncTimeout,
  settle,
  waitForHistoryLoaded,
} from '../../test/members';
import { submitLogin, waitForPath, type RenderedApp } from '../../test/renderApp';

relaxMembersAsyncTimeout();

const NOTICE = '이 화면을 벗어나면 다시 볼 수 없습니다. 회원에게 직접 전달하세요.';
const CONFIRM_TEXT = '발급하면 지금 비밀번호는 쓸 수 없고, 이 회원은 다음 로그인 때 새 비밀번호를 설정해야 합니다.';
const ALLOWED = /^[A-HJ-NP-Za-km-z2-9]{16}$/;

function badgeTexts(): string[] {
  const list = screen.getByRole('list', { name: '회원 상태' });
  return within(list)
    .getAllByRole('listitem')
    .map((item) => visibleText(item).trim());
}

function resultRegion(): HTMLElement | null {
  return screen.queryByRole('region', { name: '발급한 임시 비밀번호' });
}

/** 확인 단계를 거쳐 발급하고 보이는 임시 비밀번호를 돌려준다. */
async function issue(user: RenderedApp['user']): Promise<string> {
  const account = card('계정 관리');
  await user.click(within(account).getByRole('button', { name: '임시 비밀번호 발급' }));
  const confirm = within(account).getByRole('group', { name: '임시 비밀번호 발급 확인' });
  expect(confirm).toHaveTextContent(CONFIRM_TEXT);
  expect(within(confirm).getByRole('button', { name: '발급합니다' })).toHaveFocus();
  await user.click(within(confirm).getByRole('button', { name: '발급합니다' }));
  const region = await screen.findByRole('region', { name: '발급한 임시 비밀번호' });
  const value = region.querySelector('code')?.textContent ?? '';
  return value;
}

describe('임시 비밀번호 발급(AC-8)', () => {
  it(
    '(①②③) 확인 뒤 16자 임시 비밀번호를 한 번 보이고, 잠금 배지가 변경 필요 배지로 바뀌며 스토어·주소에 남지 않는다',
    async () => {
      const target = mockMember(MOCK_LOCKED_MEMBER_NUMBER);
      const { user, store, router } = await openMemberDetail(mockSuperAdmin, target);
      expect(badgeTexts()).toEqual(['사용자', '활성', '로그인 잠금']);

      const password = await issue(user);
      expect(password).toMatch(ALLOWED);
      expect(memberCalls('temporary-password')).toBe(1);
      const region = resultRegion() as HTMLElement;
      expect(region).toHaveTextContent(NOTICE);
      expect(region.querySelector('code')).toHaveClass('temporary-password__value');
      expect(within(region).getByRole('button', { name: '닫기' })).toBeInTheDocument();
      // 발급 뒤 상세를 다시 불러와 배지를 바꾼다.
      await waitFor(() => expect(badgeTexts()).toEqual(['사용자', '활성', '임시 비밀번호 변경 필요']));
      await waitForHistoryLoaded();
      await waitFor(() => expect(historyRows()[0]?.slice(1)).toEqual(['임시 비밀번호 발급', '비밀번호', '목업 최고관리자(mock-superadmin)']));
      expect(visibleText(card('변경 이력'))).not.toContain(password);

      // (②) 스토어(RTK Query 변이 결과 포함)·주소에 없다.
      expect(JSON.stringify(store.getState())).not.toContain(password);
      const location = router.state.location;
      expect(`${location.pathname}${location.search}${location.hash}${JSON.stringify(location.state ?? null)}`).not.toContain(
        password,
      );

      // (③) 닫으면 다시 보이지 않고 발급 버튼으로 초점이 돌아간다.
      await user.click(within(region).getByRole('button', { name: '닫기' }));
      expect(resultRegion()).not.toBeInTheDocument();
      expect(screen.queryByText(password)).not.toBeInTheDocument();
      expect(within(card('계정 관리')).getByRole('button', { name: '임시 비밀번호 발급' })).toHaveFocus();
    },
    LONG_TEST_TIMEOUT_MS,
  );

  it('(③) 다른 화면에 갔다가 돌아오면 임시 비밀번호가 보이지 않는다', async () => {
    const target = mockMember(1);
    const { user, router } = await openMemberDetail(mockSuperAdmin, target);
    const password = await issue(user);
    expect(screen.getByText(password)).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: '회원 목록으로' }));
    await waitForPath(router, '/admin/members');
    await screen.findByRole('heading', { level: 1, name: '회원 관리' });
    await act(async () => {
      await router.navigate(-1);
    });
    await waitForPath(router, `/admin/members/${target.user.id}`);
    await screen.findByRole('heading', { level: 1, name: memberTitle(target) }, { timeout: FIRST_LOAD_TIMEOUT_MS });
    await settle();
    expect(resultRegion()).not.toBeInTheDocument();
    expect(screen.queryByText(password)).not.toBeInTheDocument();
  });

  it('복사를 누르면 클립보드에 넣고, 클립보드 API가 없으면 복사 버튼을 숨긴다', async () => {
    const target = mockMember(1);
    const { user } = await openMemberDetail(mockSuperAdmin, target);
    const password = await issue(user);
    const region = resultRegion() as HTMLElement;
    await user.click(within(region).getByRole('button', { name: '복사' }));
    expect(await within(region).findByText('복사했습니다.')).toBeInTheDocument();
    await expect(navigator.clipboard.readText()).resolves.toBe(password);
    await user.click(within(region).getByRole('button', { name: '닫기' }));

    const descriptor = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard');
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: undefined });
    try {
      await issue(user);
      expect(within(resultRegion() as HTMLElement).queryByRole('button', { name: '복사' })).not.toBeInTheDocument();
    } finally {
      if (descriptor) Object.defineProperty(window.navigator, 'clipboard', descriptor);
    }
  });

  it(
    '(④) 로그아웃한 뒤 대상 사용자가 그 임시 비밀번호로 로그인하면 강제 변경 화면으로 간다',
    async () => {
      const target = mockMember(1);
      const { user, router } = await openMemberDetail(mockSuperAdmin, target);
      const password = await issue(user);
      await user.click(screen.getByRole('button', { name: '로그아웃' }));
      await waitForPath(router, '/admin/login');
      await act(async () => {
        await router.navigate('/login');
      });
      await waitForPath(router, '/login');
      await submitLogin(user, target.user.login_id, password);
      await waitForPath(router, '/password/change-required');
      expect(mockDb.currentSession()?.user).toMatchObject({
        login_id: target.user.login_id,
        must_change_password: true,
      });
    },
    LONG_TEST_TIMEOUT_MS,
  );
});
