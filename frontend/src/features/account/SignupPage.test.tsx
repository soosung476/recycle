import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { AUTH_PATHS } from '../../api/config';
import { FORM_ERROR_SUMMARY, REQUEST_FAILED_MESSAGE } from '../../components/form/formErrors';
import { mockDb } from '../../mocks/db';
import { mockSuperAdmin, mockUser } from '../../mocks/fixtures';
import { apiUrl } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import {
  fieldErrorOf,
  renderApp,
  submitLogin,
  waitForPath,
  type RenderedApp,
} from '../../test/renderApp';
import { LOGIN_NOTICE_MESSAGES } from '../auth/loginNotice';
import { VALIDATION_MESSAGES } from './validation';

const LABELS = {
  login_id: '아이디 (필수)',
  display_name: '표시 이름 (필수)',
  email: '이메일 (필수)',
  phone: '휴대전화 (선택)',
  password: '비밀번호 (필수)',
  password_confirm: '비밀번호 확인 (필수)',
} as const;

type Field = keyof typeof LABELS;

const VALID_INPUT: Record<Field, string> = {
  login_id: '  New_User-1 ',
  display_name: '  새 사용자  ',
  email: '  New.User@Example.com ',
  phone: '010-1234 5678',
  password: ' pass word 1234 ',
  password_confirm: ' pass word 1234 ',
};

function input(field: Field): HTMLInputElement {
  return screen.getByLabelText(LABELS[field]);
}

async function fill(user: RenderedApp['user'], values: Partial<Record<Field, string>>) {
  await screen.findByLabelText(LABELS.login_id);
  for (const [field, value] of Object.entries(values) as [Field, string][]) {
    await user.clear(input(field));
    if (value) await user.type(input(field), value);
  }
}

async function submit(user: RenderedApp['user']) {
  await user.click(screen.getByRole('button', { name: '가입하기' }));
}

function expectSecretsCleared() {
  expect(input('password')).toHaveValue('');
  expect(input('password_confirm')).toHaveValue('');
}

describe('회원 가입 화면(R-5)', () => {
  it('입력 항목에 (필수)·(선택)과 안내 문구가 있고 로그인 링크가 있다', async () => {
    renderApp('/signup');

    expect(await screen.findByRole('heading', { name: '회원 가입' })).toBeInTheDocument();
    for (const field of Object.keys(LABELS) as Field[]) {
      expect(input(field)).toHaveAccessibleDescription(/.+/);
    }
    expect(screen.getByText('(선택)')).toBeInTheDocument();
    expect(screen.getAllByText('(필수)')).toHaveLength(5);
    expect(screen.getByText(/이미 계정이 있으신가요\?/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '로그인' })).toHaveAttribute('href', '/login');
  });

  it('(S5 권고 대조) 회원 가입은 본인 계정용 autocomplete를 그대로 쓴다', async () => {
    renderApp('/signup');
    await screen.findByLabelText(LABELS.login_id);

    expect(input('login_id')).toHaveAttribute('autocomplete', 'username');
    expect(input('display_name')).toHaveAttribute('autocomplete', 'nickname');
    expect(input('email')).toHaveAttribute('autocomplete', 'email');
    expect(input('phone')).toHaveAttribute('autocomplete', 'tel');
    expect(input('password')).toHaveAttribute('autocomplete', 'new-password');
    expect(input('password_confirm')).toHaveAttribute('autocomplete', 'new-password');
  });

  it('(①) 클라이언트 오류는 각 입력란 아래에 보이고 aria-invalid·aria-describedby로 연결되며 API를 부르지 않는다', async () => {
    const { user } = renderApp('/signup');
    await fill(user, {
      login_id: 'ab',
      display_name: '   ',
      email: 'bad-email',
      phone: '123',
      password: 'short',
      password_confirm: 'different',
    });

    await submit(user);

    const expected: Record<Field, string> = {
      login_id: VALIDATION_MESSAGES.loginIdFormat,
      display_name: VALIDATION_MESSAGES.displayNameRequired,
      email: VALIDATION_MESSAGES.emailFormat,
      phone: VALIDATION_MESSAGES.phoneFormat,
      password: VALIDATION_MESSAGES.passwordLength,
      password_confirm: VALIDATION_MESSAGES.passwordConfirmMismatch,
    };
    for (const [field, message] of Object.entries(expected) as [Field, string][]) {
      const element = input(field);
      expect(element).toHaveAttribute('aria-invalid', 'true');
      const error = fieldErrorOf(element);
      expect(error).toHaveTextContent(message);
      expect(element.getAttribute('aria-describedby')?.split(' ')).toContain(error?.id);
      // 오류 문구는 입력란 바로 아래(같은 입력란 묶음 안, 입력 뒤)에 있다.
      expect(element.closest('.form-field')).toContainElement(error);
      expect(element.compareDocumentPosition(error!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(screen.getByRole('alert')).toHaveTextContent(FORM_ERROR_SUMMARY);
    expect(mockDb.callCount('signup')).toBe(0);
    // (④) 클라이언트 실패에서도 일반 입력값은 유지하고 비밀번호류는 비운다.
    expect(input('login_id')).toHaveValue('ab');
    expect(input('email')).toHaveValue('bad-email');
    expect(input('phone')).toHaveValue('123');
    expectSecretsCleared();
  });

  it('빈 값으로 제출하면 필수 항목만 오류이고 휴대전화(선택)는 오류가 아니다', async () => {
    const { user } = renderApp('/signup');
    await screen.findByLabelText(LABELS.login_id);

    await submit(user);

    expect(fieldErrorOf(input('login_id'))).toHaveTextContent(VALIDATION_MESSAGES.loginIdRequired);
    expect(fieldErrorOf(input('email'))).toHaveTextContent(VALIDATION_MESSAGES.emailRequired);
    expect(fieldErrorOf(input('password'))).toHaveTextContent(VALIDATION_MESSAGES.passwordRequired);
    expect(input('phone')).not.toHaveAttribute('aria-invalid');
    expect(fieldErrorOf(input('phone'))).toBeNull();
    expect(mockDb.callCount('signup')).toBe(0);
  });

  it('(②·⑤) 정규화한 본문을 보내고, 성공하면 /login으로 가서 가입 완료 안내를 보인다', async () => {
    const { router, user, store } = renderApp('/signup');
    await fill(user, VALID_INPUT);

    await submit(user);

    await waitForPath(router, '/login');
    expect(await screen.findByText(LOGIN_NOTICE_MESSAGES['signup-complete'])).toHaveAttribute(
      'role',
      'status',
    );
    expect(mockDb.requestBodies('signup')).toEqual([
      {
        login_id: 'new_user-1',
        display_name: '새 사용자',
        // 이메일은 서버와 같게 소문자로 정규화해 보낸다(S3 R-3 ①).
        email: 'new.user@example.com',
        phone: '01012345678',
        password: ' pass word 1234 ',
        password_confirm: ' pass word 1234 ',
      },
    ]);
    // 가입은 로그인시키지 않는다. 비밀번호도 스토어에 남지 않는다.
    expect(store.getState().auth.status).toBe('unauthenticated');
    expect(JSON.stringify(store.getState())).not.toContain('pass word 1234');

    // 가입한 계정으로 로그인할 수 있다.
    await submitLogin(user, 'new_user-1', ' pass word 1234 ');
    await waitForPath(router, '/');
  });

  it('(②) 휴대전화를 비우면 phone: null을 보낸다', async () => {
    const { router, user } = renderApp('/signup');
    await fill(user, { ...VALID_INPUT, phone: '' });

    await submit(user);

    await waitForPath(router, '/login');
    expect(mockDb.requestBodies('signup')).toEqual([expect.objectContaining({ phone: null })]);
  });

  it.each([
    ['login_id', { login_id: mockUser.user.login_id.toUpperCase() }, '이미 사용 중인 아이디입니다.'],
    ['email', { email: mockUser.profile.email.toUpperCase() }, '이미 사용 중인 이메일입니다.'],
  ] as const)(
    '(③·④) 409 field: %s는 그 입력란에 서버 문구를 보이고 일반 입력값은 유지·비밀번호류는 비운다',
    async (field, override, message) => {
      const { router, user } = renderApp('/signup');
      await fill(user, { ...VALID_INPUT, ...override });

      await submit(user);

      const element = input(field);
      await expect.poll(() => fieldErrorOf(element)?.textContent).toBe(message);
      expect(element).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByRole('alert')).toHaveTextContent(FORM_ERROR_SUMMARY);
      expect(router.state.location.pathname).toBe('/signup');
      expect(input('display_name')).toHaveValue(VALID_INPUT.display_name);
      expect(input('phone')).toHaveValue(VALID_INPUT.phone);
      expect(element).toHaveValue({ ...VALID_INPUT, ...override }[field]);
      expectSecretsCleared();
    },
  );

  it('(③) 서버 400의 field도 그 입력란에, field가 없는 오류는 폼 위 안내로 보인다', async () => {
    server.use(
      http.post(
        apiUrl(AUTH_PATHS.signup),
        () =>
          HttpResponse.json(
            { code: 'VALIDATION_ERROR', message: '서버가 거부한 이메일입니다.', field: 'email' },
            { status: 400 },
          ),
        { once: true },
      ),
      http.post(
        apiUrl(AUTH_PATHS.signup),
        () =>
          HttpResponse.json({ code: 'SIGNUP_CLOSED', message: '지금은 가입할 수 없습니다.' }, { status: 403 }),
        { once: true },
      ),
    );
    const { user } = renderApp('/signup');
    await fill(user, VALID_INPUT);

    await submit(user);
    await expect.poll(() => fieldErrorOf(input('email'))?.textContent).toBe(
      '서버가 거부한 이메일입니다.',
    );
    expectSecretsCleared();

    await fill(user, { password: VALID_INPUT.password, password_confirm: VALID_INPUT.password });
    await submit(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('지금은 가입할 수 없습니다.');
    expect(input('email')).not.toHaveAttribute('aria-invalid');
    expectSecretsCleared();
  });

  it.each([
    ['500', () => new HttpResponse(null, { status: 500 })],
    ['네트워크 오류', () => HttpResponse.error()],
  ])('(④) %s는 입력란 오류가 아닌 재시도 안내를 보이고 비밀번호류만 비운다', async (_label, resolver) => {
    server.use(http.post(apiUrl(AUTH_PATHS.signup), resolver));
    const { user } = renderApp('/signup');
    await fill(user, VALID_INPUT);

    await submit(user);

    expect(await screen.findByRole('alert')).toHaveTextContent(REQUEST_FAILED_MESSAGE);
    for (const field of ['login_id', 'display_name', 'email', 'phone'] as const) {
      expect(input(field)).toHaveValue(VALID_INPUT[field]);
      expect(input(field)).not.toHaveAttribute('aria-invalid');
    }
    expectSecretsCleared();
  });

  it('제출 중에는 가입 버튼이 비활성이다', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.post(apiUrl(AUTH_PATHS.signup), async () => {
        mockDb.recordCall('signup');
        await gate;
        return new HttpResponse(null, { status: 201 });
      }),
    );
    const { router, user } = renderApp('/signup');
    await fill(user, VALID_INPUT);

    await submit(user);

    await expect.poll(() => mockDb.callCount('signup')).toBe(1);
    expect(screen.getByRole('button', { name: '가입하기' })).toBeDisabled();
    release();
    await waitForPath(router, '/login');
  });

  it.each([
    ['user', mockUser, '/'],
    ['super_admin', mockSuperAdmin, '/admin/dashboard'],
  ] as const)('(⑥) 로그인한 %s가 /signup을 열면 역할별 첫 화면으로 간다', async (_role, account, home) => {
    mockDb.signIn(account);
    const { router } = renderApp('/signup');

    await waitForPath(router, home);
    expect(screen.queryByRole('heading', { name: '회원 가입' })).not.toBeInTheDocument();
  });

  it('사용자 로그인 화면의 회원 가입 링크로 들어올 수 있다', async () => {
    const { router, user } = renderApp('/login');

    await user.click(await screen.findByRole('link', { name: '회원 가입' }));

    await waitForPath(router, '/signup');
    expect(await screen.findByRole('heading', { name: '회원 가입' })).toBeInTheDocument();
  });
});
