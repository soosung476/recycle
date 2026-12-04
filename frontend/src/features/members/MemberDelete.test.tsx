import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { mockDb } from '../../mocks/db';
import { mockAdmin, mockMember, mockMidAdmin, mockSuperAdmin, mockUser } from '../../mocks/fixtures';
import { FIRST_LOAD_TIMEOUT_MS } from '../../test/dashboard';
import {
  card,
  expectedMemberRow,
  expectedMembers,
  lastSearchBody,
  LONG_TEST_TIMEOUT_MS,
  memberCalls,
  memberConditionsRegion,
  memberLink,
  memberListRegion,
  memberTableLoginIds,
  memberTableRows,
  memberTitle,
  openMemberDetail,
  openMemberList,
  relaxMembersAsyncTimeout,
  searchBodies,
  settle,
  waitForMemberListLoaded,
  waitForMemberListShown,
} from '../../test/members';
import { renderApp, waitForPath } from '../../test/renderApp';

relaxMembersAsyncTimeout();

const DELETE_CONFIRM = '삭제한 회원은 되돌릴 수 없고, 같은 아이디·이메일로 다시 가입하거나 등록할 수 없습니다.';
const NOT_FOUND = '회원을 찾을 수 없습니다. 삭제되었을 수 있습니다.';

describe('회원 삭제(AC-9)', () => {
  it(
    '(①②) 확인 단계를 거쳐 삭제하면 DELETE 1회, 목록으로 가서 삭제 안내·다시 조회한 목록에 그 회원이 없고 상세 URL은 찾을 수 없다',
    async () => {
      const target = mockMember(6);
      const { user, router } = await openMemberDetail(mockSuperAdmin, target);
      const trigger = within(card('계정 관리')).getByRole('button', { name: '회원 삭제' });
      await user.click(trigger);
      const confirm = within(card('계정 관리')).getByRole('group', { name: '회원 삭제 확인' });
      expect(confirm).toHaveTextContent(DELETE_CONFIRM);
      expect(within(confirm).getByRole('button', { name: '삭제합니다' })).toHaveFocus();

      // 취소하면 부르지 않고 원래 버튼으로 초점이 돌아온다.
      await user.click(within(confirm).getByRole('button', { name: '취소' }));
      expect(trigger).toHaveFocus();
      await settle();
      expect(memberCalls('delete')).toBe(0);

      await user.click(trigger);
      const searchCallsBefore = memberCalls('search');
      await user.click(within(card('계정 관리')).getByRole('button', { name: '삭제합니다' }));

      await waitForPath(router, '/admin/members');
      expect(memberCalls('delete')).toBe(1);
      expect(await screen.findByText('회원을 삭제했습니다.')).toHaveAttribute('role', 'status');
      await waitFor(() => expect(memberCalls('search')).toBeGreaterThan(searchCallsBefore));
      await waitForMemberListShown();
      const expected = expectedMembers({ deletedIds: [target.user.id] });
      await waitFor(() => expect(memberTableRows()).toEqual(expected.slice(0, 20).map(expectedMemberRow)));
      expect(memberTableLoginIds()).not.toContain(target.user.login_id);
      expect(within(memberListRegion()).getByText(`총 ${expected.length}명 중 1–20`)).toBeInTheDocument();
      expect(mockDb.accountById(target.user.id)?.profile.deleted_at).toBeTruthy();

      // (②) 삭제한 회원 상세 URL을 직접 열면 찾을 수 없다.
      mockDb.signIn(mockSuperAdmin);
      renderApp(`/admin/members/${target.user.id}`);
      expect(await screen.findByText(NOT_FOUND, {}, { timeout: FIRST_LOAD_TIMEOUT_MS })).toBeInTheDocument();
    },
    LONG_TEST_TIMEOUT_MS,
  );

  it.each([
    ['mock-midadmin', mockMidAdmin],
    ['mock-admin01', mockAdmin],
  ])('(③) %s에게는 삭제 버튼이 없다', async (_label, requester) => {
    await openMemberDetail(requester, mockUser);
    await within(card('담당 구역')).findAllByRole('checkbox');
    expect(within(card('계정 관리')).getByRole('button', { name: '임시 비밀번호 발급' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '회원 삭제' })).not.toBeInTheDocument();
  });

  it(
    '(④) 마지막 쪽의 유일한 회원을 삭제하고 돌아오면 그 앞 쪽을 다시 조회해 보인다',
    async () => {
      const { user, router } = await openMemberList(mockSuperAdmin);
      await user.selectOptions(within(memberConditionsRegion()).getByLabelText('역할'), 'user');
      await user.selectOptions(within(memberConditionsRegion()).getByLabelText('상태'), 'active');
      await user.click(within(memberConditionsRegion()).getByRole('button', { name: '조회' }));
      await waitFor(() => expect(lastSearchBody()).toMatchObject({ role: 'user', status: 'active', page: 1 }));
      await waitForMemberListLoaded();
      const activeUsers = expectedMembers({ role: 'user', status: 'active' });
      expect(activeUsers).toHaveLength(21);

      await user.click(within(memberListRegion()).getByRole('button', { name: '2쪽' }));
      await waitFor(() => expect(lastSearchBody()).toMatchObject({ page: 2 }));
      await waitForMemberListLoaded();
      const last = activeUsers[20];
      await waitFor(() => expect(memberTableRows()).toEqual([expectedMemberRow(last)]));
      expect(within(memberListRegion()).getByText('총 21명 중 21–21')).toBeInTheDocument();

      await user.click(memberLink(last.user.login_id));
      await screen.findByRole('heading', { level: 1, name: memberTitle(last) }, { timeout: FIRST_LOAD_TIMEOUT_MS });
      const searchCallsBefore = memberCalls('search');
      await user.click(within(card('계정 관리')).getByRole('button', { name: '회원 삭제' }));
      await user.click(within(card('계정 관리')).getByRole('button', { name: '삭제합니다' }));
      await waitForPath(router, '/admin/members');

      // 2쪽(빈 쪽)을 받은 뒤 마지막 쪽(1쪽)으로 다시 부른다.
      await waitFor(() =>
        expect(searchBodies().slice(searchCallsBefore)).toEqual([
          { keyword: null, role: 'user', status: 'active', page: 2, size: 20 },
          { keyword: null, role: 'user', status: 'active', page: 1, size: 20 },
        ]),
      );
      await waitForMemberListShown();
      await waitFor(() => expect(memberTableRows()).toEqual(activeUsers.slice(0, 20).map(expectedMemberRow)));
      expect(within(memberListRegion()).getByText('총 20명 중 1–20')).toBeInTheDocument();
      expect(within(memberListRegion()).getByRole('button', { name: '1쪽' })).toHaveAttribute('aria-current', 'page');
      expect(screen.getByText('회원을 삭제했습니다.')).toBeInTheDocument();
      expect(screen.queryByText('조건에 맞는 회원이 없습니다.')).not.toBeInTheDocument();
      expect(router.state.location.search).toBe('');
    },
    LONG_TEST_TIMEOUT_MS,
  );
});
