import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { ADMIN_MEMBER_PATHS } from '../../api/config';
import { FORM_ERROR_SUMMARY, REQUEST_FAILED_MESSAGE } from '../../components/form/formErrors';
import { mockDb } from '../../mocks/db';
import { mockSuperAdmin, mockUser } from '../../mocks/fixtures';
import { apiUrl, membersCallKey } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import { FIRST_LOAD_TIMEOUT_MS } from '../../test/dashboard';
import {
  basicInfoEntries,
  LONG_TEST_TIMEOUT_MS,
  memberBodies,
  memberCalls,
  memberTableRows,
  relaxMembersAsyncTimeout,
  waitForMemberListShown,
} from '../../test/members';
import { fieldErrorOf, renderApp, submitLogin, waitForPath, type RenderedApp } from '../../test/renderApp';
import { VALIDATION_MESSAGES } from '../account/validation';

relaxMembersAsyncTimeout();

const LABELS = {
  login_id: '아이디 (필수)',
  display_name: '표시 이름 (필수)',
  email: '이메일 (필수)',
  phone: '휴대전화 (선택)',
  password: '초기 비밀번호 (필수)',
  password_confirm: '비밀번호 확인 (필수)',
} as const;

type Field = keyof typeof LABELS;

const VALID_INPUT: Record<Field, string> = {
  login_id: '  New_Member-1 ',
  display_name: '  새 회원  ',
  email: '  New.Member@Example.COM ',
  phone: '010-2345-6789',
  password: ' first pass 123 ',
  password_confirm: ' first pass 123 ',
};

const GUIDE =
  '등록한 회원은 사용자 역할·활성 상태로 만들어지고 사용자 로그인 화면을 씁니다. 담당 구역은 등록한 뒤 상세에서 배정합니다.';

function input(field: Field): HTMLInputElement {
  return screen.getByLabelText(LABELS[field]);
}

async function openCreate() {
  mockDb.signIn(mockSuperAdmin);
  const app = renderApp('/admin/members/new');
  await screen.findByRole('heading', { level: 1, name: '회원 등록' }, { timeout: FIRST_LOAD_TIMEOUT_MS });
  await screen.findByLabelText(LABELS.login_id);
  return app;
}

async function fill(user: RenderedApp['user'], values: Partial<Record<Field, string>>) {
  for (const [field, value] of Object.entries(values) as [Field, string][]) {
    await user.clear(input(field));
    if (value) await user.type(input(field), value);
  }
}

async function submit(user: RenderedApp['user']) {
  await user.click(screen.getByRole('button', { name: '등록' }));
}

describe('회원 등록(AC-6)', () => {
  it('입력 항목·초기 비밀번호 레이블·안내 한 줄·등록·취소가 있고 취소는 목록으로 간다', async () => {
    const { user, router } = await openCreate();
    for (const field of Object.keys(LABELS) as Field[]) {
      expect(input(field)).toHaveAccessibleDescription(/.+/);
    }
    expect(screen.getByText(GUIDE)).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: '취소' }));
    await waitForPath(router, '/admin/members');
    expect(await screen.findByRole('heading', { level: 1, name: '회원 관리' })).toBeInTheDocument();
  });

  it('(S5 권고) 관리자 본인 값이 자동 완성되지 않도록 아이디·표시 이름·이메일·휴대전화는 autocomplete=off, 비밀번호·확인은 new-password다', async () => {
    await openCreate();

    for (const field of ['login_id', 'display_name', 'email', 'phone'] as const) {
      expect(input(field)).toHaveAttribute('autocomplete', 'off');
    }
    expect(input('password')).toHaveAttribute('autocomplete', 'new-password');
    expect(input('password_confirm')).toHaveAttribute('autocomplete', 'new-password');
  });

  it('(①) 빈 값·형식 오류·비밀번호 불일치는 입력란 오류이고 등록 API를 부르지 않는다', async () => {
    const { user } = await openCreate();
    await submit(user);
    expect(fieldErrorOf(input('login_id'))).toHaveTextContent(VALIDATION_MESSAGES.loginIdRequired);
    expect(fieldErrorOf(input('display_name'))).toHaveTextContent(VALIDATION_MESSAGES.displayNameRequired);
    expect(fieldErrorOf(input('email'))).toHaveTextContent(VALIDATION_MESSAGES.emailRequired);
    expect(fieldErrorOf(input('password'))).toHaveTextContent(VALIDATION_MESSAGES.passwordRequired);
    expect(input('phone')).not.toHaveAttribute('aria-invalid');

    await fill(user, {
      login_id: 'ab',
      display_name: '회원',
      email: 'bad-email',
      phone: '123',
      password: 'abcdefghijkl',
      password_confirm: 'abcdefghijkx',
    });
    await submit(user);
    expect(fieldErrorOf(input('login_id'))).toHaveTextContent(VALIDATION_MESSAGES.loginIdFormat);
    expect(fieldErrorOf(input('email'))).toHaveTextContent(VALIDATION_MESSAGES.emailFormat);
    expect(fieldErrorOf(input('phone'))).toHaveTextContent(VALIDATION_MESSAGES.phoneFormat);
    expect(fieldErrorOf(input('password_confirm'))).toHaveTextContent(VALIDATION_MESSAGES.passwordConfirmMismatch);
    expect(screen.getByRole('alert')).toHaveTextContent(FORM_ERROR_SUMMARY);
    expect(input('login_id')).toHaveValue('ab');
    expect(input('password')).toHaveValue('');
    expect(input('password_confirm')).toHaveValue('');
    expect(memberCalls('create')).toBe(0);
  });

  it(
    '(②④) 정상 입력은 가입과 같은 정규화 본문으로 등록하고 새 회원 상세·목록 맨 위·사용자 로그인으로 이어진다',
    async () => {
      const { user, router, store } = await openCreate();
      await fill(user, VALID_INPUT);
      await submit(user);

      await waitFor(() => expect(memberCalls('create')).toBe(1));
      expect(memberBodies('create')).toEqual([
        {
          login_id: 'new_member-1',
          display_name: '새 회원',
          email: 'new.member@example.com',
          phone: '01023456789',
          password: ' first pass 123 ',
          password_confirm: ' first pass 123 ',
        },
      ]);
      const created = mockDb.findAccountByLoginId('new_member-1');
      expect(created).not.toBeNull();
      await waitForPath(router, `/admin/members/${created?.user.id}`);
      expect(
        await screen.findByRole('heading', { level: 1, name: '새 회원 (new_member-1)' }, { timeout: FIRST_LOAD_TIMEOUT_MS }),
      ).toBeInTheDocument();
      expect(screen.getByText('회원을 등록했습니다.')).toHaveAttribute('role', 'status');
      const info = Object.fromEntries(basicInfoEntries());
      expect(info).toMatchObject({
        아이디: 'new_member-1',
        이메일: 'new.member@example.com',
        휴대전화: '01023456789',
        역할: '사용자',
        상태: '활성',
        '등록 경로': '관리자 등록',
      });
      // 비밀번호는 스토어·주소에 남지 않는다.
      expect(JSON.stringify(store.getState())).not.toContain('first pass 123');
      expect(router.state.location.search).toBe('');

      await user.click(screen.getByRole('link', { name: '회원 목록으로' }));
      await waitForPath(router, '/admin/members');
      await waitForMemberListShown();
      await waitFor(() => expect(memberTableRows()[0]?.[0]).toBe('new_member-1'));
      expect(memberTableRows()[0].slice(4, 7)).toEqual(['사용자', '활성', '관리자 등록']);

      await user.click(screen.getByRole('button', { name: '로그아웃' }));
      await waitForPath(router, '/admin/login');
      await act(async () => {
        await router.navigate('/login');
      });
      await waitForPath(router, '/login');
      await submitLogin(user, 'new_member-1', ' first pass 123 ');
      await waitForPath(router, '/');
      expect(mockDb.currentSession()?.user.login_id).toBe('new_member-1');
    },
    LONG_TEST_TIMEOUT_MS,
  );

  it.each([
    ['login_id', { login_id: mockUser.user.login_id.toUpperCase() }, '이미 사용 중인 아이디입니다.'],
    ['email', { email: mockUser.profile.email.toUpperCase() }, '이미 사용 중인 이메일입니다.'],
  ] as const)(
    '(③) 409 field: %s는 그 입력란 오류이고 비밀번호·확인 칸은 비우며 나머지 값은 유지한다',
    async (field, override, message) => {
      const { user, router } = await openCreate();
      const values = { ...VALID_INPUT, ...override };
      await fill(user, values);
      await submit(user);

      const element = input(field);
      await expect.poll(() => fieldErrorOf(element)?.textContent).toBe(message);
      expect(element).toHaveAttribute('aria-invalid', 'true');
      expect(router.state.location.pathname).toBe('/admin/members/new');
      expect(input('display_name')).toHaveValue(values.display_name);
      expect(input('phone')).toHaveValue(values.phone);
      expect(element).toHaveValue(values[field]);
      expect(input('password')).toHaveValue('');
      expect(input('password_confirm')).toHaveValue('');
    },
  );

  it('(R-12 ④) 500이면 재시도 안내를 보이고 입력값을 유지하며 등록 중에는 버튼을 잠근다', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.post(apiUrl(ADMIN_MEMBER_PATHS.create), async ({ request }) => {
        mockDb.recordCall(membersCallKey('create'), await request.clone().json());
        await gate;
        return HttpResponse.json({ code: 'INTERNAL_ERROR', message: '내부 오류' }, { status: 500 });
      }),
    );
    const { user } = await openCreate();
    await fill(user, VALID_INPUT);
    await submit(user);
    await waitFor(() => expect(screen.getByRole('button', { name: '등록' })).toBeDisabled());
    release();

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(REQUEST_FAILED_MESSAGE));
    expect(screen.getByRole('button', { name: '등록' })).toBeEnabled();
    expect(input('login_id')).toHaveValue(VALID_INPUT.login_id);
    expect(input('email')).toHaveValue(VALID_INPUT.email);
    expect(within(screen.getByRole('alert')).queryByText('내부 오류')).not.toBeInTheDocument();
  });
});
