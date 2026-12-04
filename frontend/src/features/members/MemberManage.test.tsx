import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { ADMIN_MEMBER_PATHS, AUTH_PATHS } from '../../api/config';
import { REQUEST_FAILED_MESSAGE } from '../../components/form/formErrors';
import { mockDb } from '../../mocks/db';
import { mockMember, mockMidAdmin, mockSuperAdmin, mockUser, MOCK_MEMBER_PASSWORD } from '../../mocks/fixtures';
import { apiUrl, membersCallKey } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import { visibleText } from '../../test/bins';
import {
  basicInfoEntries,
  card,
  historyRows,
  LONG_TEST_TIMEOUT_MS,
  memberBodies,
  memberCalls,
  memberTitle,
  openMemberDetail,
  relaxMembersAsyncTimeout,
  settle,
  waitForHistoryLoaded,
  zoneDisplayName,
} from '../../test/members';
import { fieldErrorOf } from '../../test/renderApp';
import { membersApi } from './membersApi';

relaxMembersAsyncTimeout();

function editField(label: '표시 이름 (필수)' | '이메일 (필수)' | '휴대전화 (선택)'): HTMLInputElement {
  return within(card('정보 수정')).getByLabelText(label);
}

function infoValue(term: string): string | undefined {
  return basicInfoEntries().find(([name]) => name === term)?.[1];
}

function badgeTexts(): string[] {
  const list = screen.getByRole('list', { name: '회원 상태' });
  return within(list)
    .getAllByRole('listitem')
    .map((item) => visibleText(item).trim());
}

function accountCard() {
  return card('계정 관리');
}

async function login(loginId: string, password: string) {
  const response = await fetch(apiUrl(AUTH_PATHS.login), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ login_id: loginId, password }),
  });
  return response.status;
}

describe('정보 수정(AC-7 ①②)', () => {
  it('표시 이름·이메일을 바꿔 저장하면 정규화 본문으로 PATCH하고 새 값과 저장 안내가 보인다. 휴대전화를 비우면 null', async () => {
    const { user } = await openMemberDetail(mockSuperAdmin, mockUser);
    await user.clear(editField('표시 이름 (필수)'));
    await user.type(editField('표시 이름 (필수)'), '  바뀐 사용자 ');
    await user.clear(editField('이메일 (필수)'));
    await user.type(editField('이메일 (필수)'), ' Changed.User@Example.COM ');
    await user.click(within(card('정보 수정')).getByRole('button', { name: '저장' }));

    expect(await within(card('정보 수정')).findByText('회원 정보를 저장했습니다.')).toHaveAttribute('role', 'status');
    expect(memberBodies('update')).toEqual([
      { display_name: '바뀐 사용자', email: 'changed.user@example.com', phone: mockUser.profile.phone },
    ]);
    await waitFor(() => expect(infoValue('표시 이름')).toBe('바뀐 사용자'));
    expect(infoValue('이메일')).toBe('changed.user@example.com');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('바뀐 사용자 (mock-user01)');
    expect(editField('이메일 (필수)')).toHaveValue('changed.user@example.com');

    await user.clear(editField('휴대전화 (선택)'));
    await user.click(within(card('정보 수정')).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(memberBodies('update')).toHaveLength(2));
    expect(memberBodies('update')[1]).toMatchObject({ phone: null });
    await waitFor(() => expect(infoValue('휴대전화')).toBe('—'));
  });

  it('(S5 권고) 관리자 본인 값이 자동 완성되지 않도록 표시 이름·이메일·휴대전화는 autocomplete=off다', async () => {
    await openMemberDetail(mockSuperAdmin, mockUser);

    expect(editField('표시 이름 (필수)')).toHaveAttribute('autocomplete', 'off');
    expect(editField('이메일 (필수)')).toHaveAttribute('autocomplete', 'off');
    expect(editField('휴대전화 (선택)')).toHaveAttribute('autocomplete', 'off');
  });

  it('다른 회원의 이메일은 409 입력란 오류이다', async () => {
    const { user } = await openMemberDetail(mockSuperAdmin, mockUser);
    await user.clear(editField('이메일 (필수)'));
    await user.type(editField('이메일 (필수)'), mockMember(1).profile.email.toUpperCase());
    await user.click(within(card('정보 수정')).getByRole('button', { name: '저장' }));

    await expect.poll(() => fieldErrorOf(editField('이메일 (필수)'))?.textContent).toBe('이미 사용 중인 이메일입니다.');
    expect(editField('이메일 (필수)')).toHaveAttribute('aria-invalid', 'true');
    expect(infoValue('이메일')).toBe(mockUser.profile.email);
    expect(within(card('정보 수정')).queryByText('회원 정보를 저장했습니다.')).not.toBeInTheDocument();
  });

  it('편집 중 상세가 백그라운드로 다시 조회되어도 입력 중 값은 유지된다', async () => {
    const { user, store } = await openMemberDetail(mockSuperAdmin, mockUser);
    await user.clear(editField('표시 이름 (필수)'));
    await user.type(editField('표시 이름 (필수)'), '입력 중인 이름');
    // 다른 관리자가 그사이 이름을 바꿨다.
    mockDb.applyProfileChanges(mockUser.user.id, { display_name: '서버에서 바뀐 이름' });
    const callsBefore = memberCalls('detail');

    act(() => {
      store.dispatch(membersApi.util.invalidateTags([{ type: 'MemberDetail', id: mockUser.user.id }]));
    });
    await waitFor(() => expect(memberCalls('detail')).toBeGreaterThan(callsBefore));
    await waitFor(() => expect(infoValue('표시 이름')).toBe('서버에서 바뀐 이름'));
    expect(editField('표시 이름 (필수)')).toHaveValue('입력 중인 이름');
  });
});

describe('상태 변경(AC-7 ③)', () => {
  it(
    '비활성화는 확인 단계를 거쳐 inactive를 보내고 그 회원은 로그인할 수 없다. 활성화는 바로 보내고 다시 로그인된다',
    async () => {
      const target = mockMember(1);
      const { user } = await openMemberDetail(mockSuperAdmin, target);
      expect(await login(target.user.login_id, MOCK_MEMBER_PASSWORD)).toBe(200);
      mockDb.signIn(mockSuperAdmin);

      const trigger = within(accountCard()).getByRole('button', { name: '비활성화' });
      await user.click(trigger);
      const confirm = within(accountCard()).getByRole('group', { name: '회원 비활성화 확인' });
      expect(confirm).toHaveTextContent('비활성화하면 이 회원의 모든 로그인이 끝나고 다시 로그인할 수 없습니다.');
      expect(within(confirm).getByRole('button', { name: '비활성화합니다' })).toHaveFocus();
      expect(memberCalls('status')).toBe(0);
      await user.click(within(confirm).getByRole('button', { name: '비활성화합니다' }));

      await waitFor(() => expect(badgeTexts()).toEqual(['사용자', '비활성']));
      expect(memberBodies('status')).toEqual([{ status: 'inactive' }]);
      expect(infoValue('상태')).toBe('비활성');
      expect(within(accountCard()).queryByRole('group')).not.toBeInTheDocument();
      expect(await login(target.user.login_id, MOCK_MEMBER_PASSWORD)).toBe(401);

      await user.click(within(accountCard()).getByRole('button', { name: '활성화' }));
      await waitFor(() => expect(badgeTexts()).toEqual(['사용자', '활성']));
      expect(memberBodies('status')).toEqual([{ status: 'inactive' }, { status: 'active' }]);
      expect(await login(target.user.login_id, MOCK_MEMBER_PASSWORD)).toBe(200);
      mockDb.signIn(mockSuperAdmin);
      // 이력에 비활성화·활성화가 남는다.
      await waitForHistoryLoaded();
      await waitFor(() => expect(historyRows().slice(0, 2).map((row) => row[1])).toEqual(['활성화', '비활성화']));
    },
    LONG_TEST_TIMEOUT_MS,
  );

  it('확인 단계에서 취소하면 API를 부르지 않고 원래 버튼으로 초점이 돌아온다', async () => {
    const { user } = await openMemberDetail(mockSuperAdmin, mockUser);
    const trigger = within(accountCard()).getByRole('button', { name: '비활성화' });
    await user.click(trigger);
    await user.click(within(accountCard()).getByRole('button', { name: '취소' }));
    expect(within(accountCard()).queryByRole('group', { name: '회원 비활성화 확인' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    await settle();
    expect(memberCalls('status')).toBe(0);
  });
});

describe('역할 변경(AC-7 ④⑤⑥)', () => {
  function roleOptions(): string[] {
    const select = within(accountCard()).getByLabelText('새 역할') as HTMLSelectElement;
    return Array.from(select.options, (option) => option.textContent ?? '');
  }

  it('(④) 역할 선택지는 요청자보다 낮고 최고관리자·현재 역할이 아닌 것이다', async () => {
    await openMemberDetail(mockSuperAdmin, mockUser);
    expect(roleOptions()).toEqual(['중간관리자', '일반 관리자']);
  });

  it('(④) mid_admin 요청자에게 사용자 대상 선택지는 일반 관리자뿐이다', async () => {
    await openMemberDetail(mockMidAdmin, mockUser);
    expect(roleOptions()).toEqual(['일반 관리자']);
  });

  it(
    '(⑤) mock-user01을 일반 관리자로 바꾸면 구역 해제 안내 뒤 역할이 바뀌고 담당 구역 카드 대신 안내, 이력에 역할 변경·구역 해제가 보인다',
    async () => {
      const { user } = await openMemberDetail(mockSuperAdmin, mockUser);
      await within(card('담당 구역')).findAllByRole('checkbox');
      await user.selectOptions(within(accountCard()).getByLabelText('새 역할'), 'admin');
      const trigger = within(accountCard()).getByRole('button', { name: '역할 변경' });
      await user.click(trigger);
      const confirm = within(accountCard()).getByRole('group', { name: '역할 변경 확인' });
      expect(confirm).toHaveTextContent('역할을 ‘사용자’에서 ‘일반 관리자’(으)로 바꿉니다.');
      expect(confirm).toHaveTextContent('담당 구역이 모두 해제됩니다.');
      expect(within(confirm).getByRole('button', { name: '역할을 바꿉니다' })).toHaveFocus();
      await user.click(within(confirm).getByRole('button', { name: '역할을 바꿉니다' }));

      await waitFor(() => expect(badgeTexts()).toEqual(['일반 관리자', '활성']));
      expect(memberBodies('role')).toEqual([{ role: 'admin' }]);
      expect(infoValue('역할')).toBe('일반 관리자');
      expect(screen.getByText('관리자 역할은 모든 구역을 조회합니다.')).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: '담당 구역' })).not.toBeInTheDocument();
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
      // 고를 역할이 바뀌었다(현재 역할 일반 관리자 제외).
      expect(roleOptions()).toEqual(['중간관리자', '사용자']);

      await waitForHistoryLoaded();
      const removed = ['PZ001', 'PZ002', 'PZ005'].map(zoneDisplayName).join(', ');
      await waitFor(() =>
        expect(historyRows().slice(0, 2)).toEqual([
          [expect.any(String), '담당 구역 배정', `해제: ${removed}`, '목업 최고관리자(mock-superadmin)'],
          [expect.any(String), '역할 변경', '역할: 사용자 → 일반 관리자', '목업 최고관리자(mock-superadmin)'],
        ]),
      );
    },
    LONG_TEST_TIMEOUT_MS,
  );

  it.each([
    [
      '409 LAST_SUPER_ADMIN',
      409,
      { code: 'LAST_SUPER_ADMIN', message: '마지막 활성 최고관리자는 비활성화·삭제하거나 역할을 바꿀 수 없습니다.' },
    ],
    [
      '400 ROLE_NOT_ASSIGNABLE',
      400,
      { code: 'ROLE_NOT_ASSIGNABLE', message: '최고관리자 역할은 줄 수 없습니다.', field: 'role' },
    ],
  ])('(⑥) %s은 서버 문구를 role=alert로 보이고 상세를 다시 불러온다', async (_label, status, body) => {
    server.use(
      http.put(apiUrl(ADMIN_MEMBER_PATHS.role(mockUser.user.id)), async ({ request }) => {
        mockDb.recordCall(membersCallKey('role'), await request.clone().json());
        return HttpResponse.json(body, { status });
      }),
    );
    const { user } = await openMemberDetail(mockSuperAdmin, mockUser);
    await user.click(within(accountCard()).getByRole('button', { name: '역할 변경' }));
    const detailCallsBefore = memberCalls('detail');
    await user.click(within(accountCard()).getByRole('button', { name: '역할을 바꿉니다' }));

    const alert = await within(accountCard()).findByRole('alert');
    expect(alert).toHaveTextContent(body.message);
    await waitFor(() => expect(memberCalls('detail')).toBeGreaterThan(detailCallsBefore));
    expect(within(accountCard()).queryByRole('group', { name: '역할 변경 확인' })).not.toBeInTheDocument();
    expect(badgeTexts()).toEqual(['사용자', '활성']);
  });

  it('(⑥) 500은 재시도 안내를 보이고 확인 단계를 남겨 다시 시도할 수 있다', async () => {
    let failing = true;
    server.use(
      http.put(apiUrl(ADMIN_MEMBER_PATHS.role(mockUser.user.id)), async ({ request }) => {
        if (!failing) return undefined;
        mockDb.recordCall(membersCallKey('role'), await request.clone().json());
        return HttpResponse.json({ code: 'INTERNAL_ERROR', message: '내부 오류' }, { status: 500 });
      }),
    );
    const { user } = await openMemberDetail(mockSuperAdmin, mockUser);
    await user.click(within(accountCard()).getByRole('button', { name: '역할 변경' }));
    await user.click(within(accountCard()).getByRole('button', { name: '역할을 바꿉니다' }));
    const alert = await within(accountCard()).findByRole('alert');
    expect(alert).toHaveTextContent(REQUEST_FAILED_MESSAGE);
    expect(alert).not.toHaveTextContent('내부 오류');

    failing = false;
    await user.click(within(accountCard()).getByRole('button', { name: '역할을 바꿉니다' }));
    await waitFor(() => expect(badgeTexts()[0]).toBe('중간관리자'));
    expect(screen.getByRole('heading', { level: 1, name: memberTitle(mockUser) })).toBeInTheDocument();
  });
});
