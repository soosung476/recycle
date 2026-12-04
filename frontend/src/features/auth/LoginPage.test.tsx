import { act, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { AUTH_PATHS } from '../../api/config';
import { FORM_ERROR_SUMMARY, REQUEST_FAILED_MESSAGE } from '../../components/form/formErrors';
import { mockDb } from '../../mocks/db';
import { mockSuperAdmin, mockUser } from '../../mocks/fixtures';
import { apiUrl } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import { App } from '../../app/App';
import { Provider } from 'react-redux';
import { fieldErrorOf, renderApp, submitLogin, waitForPath } from '../../test/renderApp';
import { VALIDATION_MESSAGES } from '../account/validation';
import {
  ADMIN_ONLY_NOTICE,
  ADMIN_TEMPORARY_PASSWORD_NOTICE,
  LOGIN_FAILED_MESSAGE,
  LOGIN_LOCK_NOTICE,
  MENU_LOAD_FAILED_MESSAGE,
} from './LoginPage';
import {
  LOGIN_NOTICE_MESSAGES,
  loginNoticeFromState,
  withoutLoginNotice,
  type LoginNotice,
} from './loginNotice';

const AREAS = [
  { area: 'user', path: '/login', button: '로그인', apiPath: AUTH_PATHS.login, callKey: 'login' },
  {
    area: 'admin',
    path: '/admin/login',
    button: '관리자 로그인',
    apiPath: AUTH_PATHS.adminLogin,
    callKey: 'admin-login',
  },
] as const;

/** 영역에 맞는 목 계정 */
const ACCOUNT_FOR = { user: mockUser, admin: mockSuperAdmin } as const;

describe('로그인 화면 공통 요소', () => {
  it('로그인 화면에도 EDU 로고와 서비스 이름이 있다', async () => {
    renderApp('/login');
    expect(await screen.findByRole('img', { name: 'EDU' })).toBeInTheDocument();
    expect(screen.getByText('재활용 수거함 수거 우선순위')).toBeInTheDocument();
  });

  it('관리자 로그인은 관리자 전용 표시·제목·버튼·안내를 쓴다', async () => {
    renderApp('/admin/login');

    expect(await screen.findByRole('heading', { name: '관리자 로그인' })).toBeInTheDocument();
    expect(screen.getByText('관리자 전용')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '관리자 로그인' })).toBeInTheDocument();
    expect(screen.getByText(ADMIN_ONLY_NOTICE)).toBeInTheDocument();
    expect(screen.getByText(ADMIN_TEMPORARY_PASSWORD_NOTICE)).toBeInTheDocument();
  });

  it('(⑤) 회원 가입 링크(/signup)는 사용자 로그인에만 있다', async () => {
    const userView = renderApp('/login');
    expect(await screen.findByRole('link', { name: '회원 가입' })).toHaveAttribute(
      'href',
      '/signup',
    );
    expect(screen.queryByText('관리자 전용')).not.toBeInTheDocument();
    userView.unmount();

    renderApp('/admin/login');
    await screen.findByRole('heading', { name: '관리자 로그인' });
    expect(screen.queryByRole('link', { name: '회원 가입' })).not.toBeInTheDocument();
    expect(document.querySelector('a[href="/signup"]')).toBeNull();
  });
});

describe.each(AREAS)('$path 로그인 동작(R-4)', ({ area, path, button, apiPath, callKey }) => {
  const account = ACCOUNT_FOR[area];

  it('(①) 빈 아이디·비밀번호는 입력란 오류를 보이고 로그인 API를 부르지 않는다', async () => {
    const { user, store } = renderApp(path);
    await screen.findByLabelText('아이디');

    await user.click(screen.getByRole('button', { name: button }));

    const loginInput = screen.getByLabelText('아이디');
    const passwordInput = screen.getByLabelText('비밀번호');
    expect(loginInput).toHaveAttribute('aria-invalid', 'true');
    expect(fieldErrorOf(loginInput)).toHaveTextContent(VALIDATION_MESSAGES.loginIdRequired);
    expect(passwordInput).toHaveAttribute('aria-invalid', 'true');
    expect(fieldErrorOf(passwordInput)).toHaveTextContent(VALIDATION_MESSAGES.passwordRequired);
    expect(screen.getByRole('alert')).toHaveTextContent(FORM_ERROR_SUMMARY);
    expect(mockDb.callCount('login')).toBe(0);
    expect(mockDb.callCount('admin-login')).toBe(0);
    expect(store.getState().auth.status).toBe('unauthenticated');
  });

  it('(①) 공백만 있는 아이디도 빈 값으로 보고 부르지 않는다', async () => {
    const { user } = renderApp(path);

    await submitLogin(user, '   ', 'some-password', button);

    expect(fieldErrorOf(screen.getByLabelText('아이디'))).toHaveTextContent(
      VALIDATION_MESSAGES.loginIdRequired,
    );
    expect(mockDb.callCount(callKey)).toBe(0);
  });

  it('(②) 401이면 공통 문구를 role="alert"로 보이고 아이디는 유지·비밀번호는 비운다', async () => {
    const { router, user, store } = renderApp(path);
    await screen.findByLabelText('아이디');
    // 앱 시작 복원(me 401 → refresh 401)에서 생긴 호출 수를 기준으로 삼는다.
    const refreshCallsBeforeLogin = mockDb.callCount('refresh');

    await submitLogin(user, account.user.login_id, 'wrong-password', button);

    expect(await screen.findByRole('alert')).toHaveTextContent(LOGIN_FAILED_MESSAGE);
    expect(screen.getByLabelText('비밀번호')).toHaveValue('');
    expect(screen.getByLabelText('아이디')).toHaveValue(account.user.login_id);
    expect(router.state.location.pathname).toBe(path);
    expect(store.getState().auth.status).toBe('unauthenticated');
    expect(mockDb.callCount(callKey)).toBe(1);
    // 로그인 401은 갱신 대상이 아니다.
    expect(mockDb.callCount('refresh')).toBe(refreshCallsBeforeLogin);
  });

  it('(②) 없는 아이디도 같은 공통 문구를 보여 계정 존재를 드러내지 않는다', async () => {
    const { user } = renderApp(path);

    await submitLogin(user, 'no-such-account', 'whatever-password', button);

    expect(await screen.findByRole('alert')).toHaveTextContent(LOGIN_FAILED_MESSAGE);
  });

  it('(②) 서버가 계정 상태를 담은 4xx 문구를 줘도 화면에는 공통 문구만 보인다', async () => {
    server.use(
      http.post(apiUrl(apiPath), () =>
        HttpResponse.json(
          { code: 'ACCOUNT_DISABLED', message: '비활성화된 계정입니다.' },
          { status: 403 },
        ),
      ),
    );
    const { user } = renderApp(path);

    await submitLogin(user, account.user.login_id, account.password, button);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(LOGIN_FAILED_MESSAGE);
    expect(alert).not.toHaveTextContent('비활성화');
    expect(screen.getByLabelText('비밀번호')).toHaveValue('');
  });

  it.each([
    ['500', () => new HttpResponse(null, { status: 500 })],
    ['네트워크 오류', () => HttpResponse.error()],
  ])('(③) %s면 공통 문구가 아닌 재시도 안내를 보인다', async (_label, resolver) => {
    server.use(http.post(apiUrl(apiPath), resolver));
    const { user, store } = renderApp(path);

    await submitLogin(user, account.user.login_id, account.password, button);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(REQUEST_FAILED_MESSAGE);
    expect(alert).not.toHaveTextContent(LOGIN_FAILED_MESSAGE);
    expect(screen.getByLabelText('비밀번호')).toHaveValue('');
    expect(screen.getByLabelText('아이디')).toHaveValue(account.user.login_id);
    expect(store.getState().auth.status).toBe('unauthenticated');
  });

  it('(④) 5회 실패 잠금 안내는 처음부터, 실패 뒤에도 늘 보인다', async () => {
    const { user } = renderApp(path);
    expect(await screen.findByText(LOGIN_LOCK_NOTICE)).toBeInTheDocument();

    await submitLogin(user, account.user.login_id, 'wrong-password', button);
    await screen.findByRole('alert');

    expect(screen.getByText(LOGIN_LOCK_NOTICE)).toBeInTheDocument();
  });

  it('(⑦) 제출 중에는 버튼이 비활성이고 응답 뒤 다시 활성이 된다', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.post(apiUrl(apiPath), async () => {
        mockDb.recordCall(callKey);
        await gate;
        return HttpResponse.json(
          { code: 'INVALID_CREDENTIALS', message: '아이디 또는 비밀번호가 올바르지 않습니다.' },
          { status: 401 },
        );
      }),
    );
    const { user } = renderApp(path);

    await submitLogin(user, account.user.login_id, 'wrong-password', button);

    const submit = screen.getByRole('button', { name: button });
    await expect.poll(() => mockDb.callCount(callKey)).toBe(1);
    expect(submit).toBeDisabled();
    // 제출 중에 다시 눌러도 요청이 더 나가지 않는다.
    await user.click(submit);
    expect(mockDb.callCount(callKey)).toBe(1);

    release();

    expect(await screen.findByRole('alert')).toHaveTextContent(LOGIN_FAILED_MESSAGE);
    expect(submit).toBeEnabled();
  });

  it('성공하면 역할별 첫 화면으로 가고, 비밀번호가 스토어에 남지 않는다', async () => {
    const { router, user, store } = renderApp(path);

    await submitLogin(user, account.user.login_id, account.password, button);

    await waitForPath(router, area === 'admin' ? '/admin/dashboard' : '/');
    const header = await screen.findByRole('banner');
    expect(within(header).getByText(account.user.display_name)).toBeInTheDocument();
    expect(store.getState().auth).toMatchObject({
      status: 'authenticated',
      user: { login_id: account.user.login_id, role: account.user.role },
    });
    expect(store.getState().auth.menus.length).toBeGreaterThan(0);
    expect(JSON.stringify(store.getState())).not.toContain(account.password);
  });

  it('아이디는 앞뒤 공백을 지우고 소문자로 보낸다', async () => {
    const { router, user } = renderApp(path);

    await submitLogin(user, `  ${account.user.login_id.toUpperCase()} `, account.password, button);

    await waitForPath(router, area === 'admin' ? '/admin/dashboard' : '/');
    expect(mockDb.requestBodies(callKey)).toEqual([
      { login_id: account.user.login_id, password: account.password },
    ]);
  });
});

describe('(⑥) 라우터 state로 받은 안내', () => {
  it.each(Object.entries(LOGIN_NOTICE_MESSAGES) as [LoginNotice, string][])(
    '%s 안내를 보인다',
    async (notice, message) => {
      renderApp({ pathname: '/login', state: { notice } });

      expect(await screen.findByText(message)).toHaveAttribute('role', 'status');
    },
  );

  it('관리자 로그인도 같은 방식으로 안내를 보인다', async () => {
    renderApp({ pathname: '/admin/login', state: { notice: 'password-reset' } });

    expect(await screen.findByText(LOGIN_NOTICE_MESSAGES['password-reset'])).toHaveAttribute(
      'role',
      'status',
    );
  });

  it('state가 없거나 모르는 값이면 안내를 보이지 않는다', async () => {
    const plain = renderApp('/login');
    await screen.findByRole('heading', { name: '로그인' });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    plain.unmount();

    renderApp({ pathname: '/login', state: { notice: 'toString' } });
    await screen.findByRole('heading', { name: '로그인' });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});

describe('(⑥) 안내는 한 번만 보인다(history state에서 지움)', () => {
  const expiredMessage = LOGIN_NOTICE_MESSAGES['session-expired'];

  it('세션 만료 안내를 한 번 보인 뒤 현재 history 항목의 state에서 지우고, 뒤로 가기·다시 렌더링해도 다시 보이지 않는다', async () => {
    const { router, store, unmount } = renderApp({
      pathname: '/login',
      state: { notice: 'session-expired' },
    });

    expect(await screen.findByText(expiredMessage)).toHaveAttribute('role', 'status');
    await waitFor(() => expect(loginNoticeFromState(router.state.location.state)).toBeNull());
    expect(router.state.location.pathname).toBe('/login');
    // 지운 뒤에도 이번 화면의 안내는 그대로 보인다.
    expect(screen.getByText(expiredMessage)).toBeInTheDocument();

    // 다른 경로로 갔다가 뒤로 가기로 같은 /login 항목에 돌아온다.
    await act(() => router.navigate('/signup'));
    await screen.findByRole('heading', { name: '회원 가입' });
    await act(() => router.navigate(-1));
    await waitForPath(router, '/login');
    await screen.findByRole('heading', { name: '로그인' });
    expect(screen.queryByText(expiredMessage)).not.toBeInTheDocument();
    expect(loginNoticeFromState(router.state.location.state)).toBeNull();

    // 같은 항목을 다시 렌더링(새로 고침)해도 안내가 없다.
    unmount();
    render(
      <Provider store={store}>
        <App router={router} />
      </Provider>,
    );
    await screen.findByRole('heading', { name: '로그인' });
    expect(router.state.location.pathname).toBe('/login');
    expect(screen.queryByText(expiredMessage)).not.toBeInTheDocument();
  });

  it('안내 외의 state 값은 그대로 두고 안내만 지운다', () => {
    expect(withoutLoginNotice({ notice: 'session-expired' })).toBeNull();
    expect(withoutLoginNotice({ notice: 'session-expired', other: 1 })).toEqual({ other: 1 });
    expect(withoutLoginNotice(null)).toBeNull();
  });
});

describe('권한 조회 실패(R-9, S1 권고 1)', () => {
  it.each([
    [
      '403',
      () =>
        HttpResponse.json({ code: 'FORBIDDEN', message: '권한이 없습니다.' }, { status: 403 }),
    ],
    ['500', () => new HttpResponse(null, { status: 500 })],
    ['네트워크 오류', () => HttpResponse.error()],
  ])(
    '로그인 200 뒤 permissions가 %s이면 공통 실패 문구 대신 메뉴 안내와 다시 시도를 보이고, 다시 시도가 성공하면 첫 화면으로 간다',
    async (_label, resolver) => {
      const { router, user, store } = renderApp('/login');
      await screen.findByLabelText('아이디');
      server.use(http.get(apiUrl(AUTH_PATHS.permissions), resolver, { once: true }));

      await submitLogin(user, mockUser.user.login_id, mockUser.password);

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(MENU_LOAD_FAILED_MESSAGE);
      expect(screen.queryByText(LOGIN_FAILED_MESSAGE)).not.toBeInTheDocument();
      expect(screen.queryByText(REQUEST_FAILED_MESSAGE)).not.toBeInTheDocument();
      expect(router.state.location.pathname).toBe('/login');
      expect(store.getState().auth.status).toBe('unauthenticated');
      const permissionsCallsBeforeRetry = mockDb.callCount('permissions');

      await user.click(within(alert).getByRole('button', { name: '다시 시도' }));

      await waitForPath(router, '/');
      expect(await screen.findByRole('heading', { name: '홈' })).toBeInTheDocument();
      expect(mockDb.callCount('permissions')).toBe(permissionsCallsBeforeRetry + 1);
      // 다시 시도는 로그인 API를 다시 부르지 않는다.
      expect(mockDb.callCount('login')).toBe(1);
      expect(store.getState().auth.status).toBe('authenticated');
    },
  );

  it('관리자 로그인에서도 다시 시도가 성공하면 /admin/dashboard로 간다', async () => {
    const { router, user } = renderApp('/admin/login');
    await screen.findByLabelText('아이디');
    server.use(
      http.get(apiUrl(AUTH_PATHS.permissions), () => new HttpResponse(null, { status: 500 }), {
        once: true,
      }),
    );

    await submitLogin(user, mockSuperAdmin.user.login_id, mockSuperAdmin.password, '관리자 로그인');
    await user.click(await screen.findByRole('button', { name: '다시 시도' }));

    await waitForPath(router, '/admin/dashboard');
  });

  it('다시 시도도 실패하면 안내와 다시 시도 버튼을 그대로 둔다', async () => {
    const { router, user } = renderApp('/login');
    await screen.findByLabelText('아이디');
    server.use(
      http.get(apiUrl(AUTH_PATHS.permissions), () => {
        mockDb.recordCall('permissions');
        return new HttpResponse(null, { status: 500 });
      }),
    );

    await submitLogin(user, mockUser.user.login_id, mockUser.password);
    await user.click(await screen.findByRole('button', { name: '다시 시도' }));

    await expect.poll(() => mockDb.callCount('permissions')).toBe(2);
    expect(await screen.findByRole('alert')).toHaveTextContent(MENU_LOAD_FAILED_MESSAGE);
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeEnabled();
    expect(router.state.location.pathname).toBe('/login');
  });
});
