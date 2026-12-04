import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { act } from 'react';
import { describe, expect, it } from 'vitest';
import { ACCOUNT_PATHS, AUTH_PATHS } from '../../api/config';
import { FORM_ERROR_SUMMARY } from '../../components/form/formErrors';
import { mockDb } from '../../mocks/db';
import { mockAdmin, mockSuperAdmin, mockTempUser, mockUser } from '../../mocks/fixtures';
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
import { TEMPORARY_PASSWORD_WARNING } from './TemporaryPasswordPage';
import { VALIDATION_MESSAGES } from './validation';

const CHANGE_REQUIRED = '/password/change-required';
const NEW_PASSWORD = 'brand-new-password';
const NEW_LABEL = '새 비밀번호 (필수)';
const CONFIRM_LABEL = '새 비밀번호 확인 (필수)';

async function loginAsTempUser(): Promise<RenderedApp> {
  const app = renderApp('/login');
  await submitLogin(app.user, mockTempUser.user.login_id, mockTempUser.password);
  await waitForPath(app.router, CHANGE_REQUIRED);
  await screen.findByRole('heading', { name: '새 비밀번호 설정' });
  return app;
}

async function submitNewPassword(user: RenderedApp['user'], password: string, confirm = password) {
  if (password) await user.type(screen.getByLabelText(NEW_LABEL), password);
  if (confirm) await user.type(screen.getByLabelText(CONFIRM_LABEL), confirm);
  await user.click(screen.getByRole('button', { name: '저장하고 다시 로그인' }));
}

function expectNoSidebar() {
  expect(screen.queryByRole('navigation', { name: '주 메뉴' })).not.toBeInTheDocument();
  expect(document.querySelector('.sidebar')).toBeNull();
}

describe('임시 비밀번호 강제 변경(R-8, A15)', () => {
  it('(①) mock-temp01로 로그인하면 /password/change-required로 가고 헤더만 있는 화면을 보인다', async () => {
    await loginAsTempUser();

    expect(screen.getByText(TEMPORARY_PASSWORD_WARNING)).toBeInTheDocument();
    const header = screen.getByRole('banner');
    expect(within(header).getByRole('img', { name: 'EDU' })).toBeInTheDocument();
    expect(within(header).getByText('재활용 수거함 수거 우선순위')).toBeInTheDocument();
    expect(within(header).getByText('가상 데이터')).toBeInTheDocument();
    expect(within(header).getByText(mockTempUser.user.display_name)).toBeInTheDocument();
    expect(within(header).getByRole('button', { name: '로그아웃' })).toBeInTheDocument();
    expectNoSidebar();
  });

  it('(②) 그 상태로 /, /me, /bins, /admin/dashboard를 열면 모두 이 화면으로 돌아오고 사이드바가 없다', async () => {
    const { router } = await loginAsTempUser();

    for (const path of ['/', '/me', '/bins', '/admin/dashboard', '/admin/me', '/login', '/signup']) {
      await act(async () => {
        await router.navigate(path);
      });
      await waitForPath(router, CHANGE_REQUIRED);
      expect(screen.getByRole('heading', { name: '새 비밀번호 설정' })).toBeInTheDocument();
      expectNoSidebar();
      expect(screen.queryByRole('heading', { name: '권한 없음' })).not.toBeInTheDocument();
    }
    expect(mockDb.callCount('profile')).toBe(0);
  });

  it('(②) 새로 고침(앱 복원)으로 보호 경로를 열어도 이 화면으로 온다', async () => {
    mockDb.signIn(mockTempUser);
    const { router } = renderApp('/bins');

    await waitForPath(router, CHANGE_REQUIRED);
    expect(await screen.findByRole('heading', { name: '새 비밀번호 설정' })).toBeInTheDocument();
    expectNoSidebar();
  });

  it('클라이언트 검증 오류면 API를 부르지 않고 두 칸을 비운다', async () => {
    const { user } = await loginAsTempUser();

    await submitNewPassword(user, 'short-pass', 'short-pass');

    expect(fieldErrorOf(screen.getByLabelText(NEW_LABEL))).toHaveTextContent(
      VALIDATION_MESSAGES.passwordLength,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(FORM_ERROR_SUMMARY);
    expect(mockDb.callCount('password:temporary')).toBe(0);
    expect(screen.getByLabelText(NEW_LABEL)).toHaveValue('');
    expect(screen.getByLabelText(CONFIRM_LABEL)).toHaveValue('');

    await submitNewPassword(user, NEW_PASSWORD, `${NEW_PASSWORD}x`);
    expect(fieldErrorOf(screen.getByLabelText(CONFIRM_LABEL))).toHaveTextContent(
      VALIDATION_MESSAGES.passwordConfirmMismatch,
    );
    expect(mockDb.callCount('password:temporary')).toBe(0);
  });

  it('(③·④) 저장하면 PUT 뒤 인증 상태·API 캐시를 비우고 /login에서 안내를 보이며, 새 비밀번호로 다시 로그인하면 /로 간다', async () => {
    const { router, user, store } = await loginAsTempUser();
    expect(Object.keys(store.getState().api.queries).length).toBeGreaterThan(0);

    await submitNewPassword(user, NEW_PASSWORD);

    await waitForPath(router, '/login');
    expect(await screen.findByText(LOGIN_NOTICE_MESSAGES['password-reset'])).toHaveAttribute(
      'role',
      'status',
    );
    expect(mockDb.requestBodies('password:temporary')).toEqual([
      { new_password: NEW_PASSWORD, new_password_confirm: NEW_PASSWORD },
    ]);
    // 로그아웃 API도 부른다(서버가 이미 세션을 끝냈어도 204).
    expect(mockDb.callCount('logout')).toBe(1);
    expect(store.getState().auth).toMatchObject({
      status: 'unauthenticated',
      user: null,
      menus: [],
      accessExpiresAt: null,
    });
    expect(store.getState().api.queries).toEqual({});
    expect(store.getState().api.mutations).toEqual({});
    expect(mockDb.findAccountByLoginId('mock-temp01')).toMatchObject({
      password: NEW_PASSWORD,
      user: { must_change_password: false },
    });

    // 예전 임시 비밀번호로는 로그인할 수 없다.
    await submitLogin(user, mockTempUser.user.login_id, mockTempUser.password);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '아이디 또는 비밀번호가 올바르지 않습니다.',
    );
    await user.clear(screen.getByLabelText('아이디'));

    await submitLogin(user, mockTempUser.user.login_id, NEW_PASSWORD);

    await waitForPath(router, '/');
    expect(await screen.findByRole('heading', { name: '홈' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: '주 메뉴' })).toBeInTheDocument();
  });

  it("(S2 권고) '새 비밀번호로 다시 로그인' 안내는 변경 직후 첫 이동에만 보이고, 보호 경로를 다시 열어 돌아오면 보이지 않는다", async () => {
    const { router, user } = await loginAsTempUser();

    await submitNewPassword(user, NEW_PASSWORD);

    await waitForPath(router, '/login');
    expect(await screen.findByText(LOGIN_NOTICE_MESSAGES['password-reset'])).toBeInTheDocument();

    for (const path of ['/me', CHANGE_REQUIRED]) {
      await act(async () => {
        await router.navigate(path);
      });
      await waitForPath(router, '/login');
      await screen.findByRole('heading', { name: '로그인' });
      expect(screen.queryByText(LOGIN_NOTICE_MESSAGES['password-reset'])).not.toBeInTheDocument();
    }
  });

  it('(③) 로그아웃 API가 실패해도 무시하고 상태를 비운 뒤 로그인 화면으로 간다', async () => {
    server.use(
      http.post(apiUrl(AUTH_PATHS.logout), () => {
        mockDb.recordCall('logout');
        return HttpResponse.error();
      }),
    );
    const { router, user, store } = await loginAsTempUser();

    await submitNewPassword(user, NEW_PASSWORD);

    await waitForPath(router, '/login');
    expect(await screen.findByText(LOGIN_NOTICE_MESSAGES['password-reset'])).toBeInTheDocument();
    expect(mockDb.callCount('logout')).toBe(1);
    expect(store.getState().auth.status).toBe('unauthenticated');
  });

  it('관리자 역할이 임시 비밀번호를 바꾸면 /admin/login으로 가서 안내를 보인다', async () => {
    mockDb.findAccountByLoginId(mockAdmin.user.login_id)!.user.must_change_password = true;
    const { router, user } = renderApp('/admin/login');
    await submitLogin(user, mockAdmin.user.login_id, mockAdmin.password, '관리자 로그인');
    await waitForPath(router, CHANGE_REQUIRED);
    // 경로가 바뀐 뒤 화면이 그려질 때까지 기다린다(loginAsTempUser와 같다).
    await screen.findByRole('heading', { name: '새 비밀번호 설정' });

    await submitNewPassword(user, NEW_PASSWORD);

    await waitForPath(router, '/admin/login');
    expect(await screen.findByText(LOGIN_NOTICE_MESSAGES['password-reset'])).toBeInTheDocument();
  });

  it('서버가 400 field를 주면 그 입력란에 표시하고 세션을 유지한다', async () => {
    server.use(
      http.put(apiUrl(ACCOUNT_PATHS.temporaryPassword), () =>
        HttpResponse.json(
          { code: 'VALIDATION_ERROR', message: '이전 비밀번호와 같을 수 없습니다.', field: 'new_password' },
          { status: 400 },
        ),
      ),
    );
    const { router, user, store } = await loginAsTempUser();

    await submitNewPassword(user, NEW_PASSWORD);

    await waitFor(() =>
      expect(fieldErrorOf(screen.getByLabelText(NEW_LABEL))).toHaveTextContent(
        '이전 비밀번호와 같을 수 없습니다.',
      ),
    );
    expect(router.state.location.pathname).toBe(CHANGE_REQUIRED);
    expect(store.getState().auth.status).toBe('authenticated');
    expect(mockDb.callCount('logout')).toBe(0);
  });

  it.each([
    ['user', mockUser, '/'],
    ['super_admin', mockSuperAdmin, '/admin/dashboard'],
  ] as const)(
    '(⑤) must_change_password가 false인 %s가 이 경로를 열면 첫 화면으로 간다',
    async (_role, account, home) => {
      mockDb.signIn(account);
      const { router } = renderApp(CHANGE_REQUIRED);

      await waitForPath(router, home);
      expect(screen.queryByRole('heading', { name: '새 비밀번호 설정' })).not.toBeInTheDocument();
    },
  );

  it('(⑤) 미인증 사용자가 이 경로를 열면 /login으로 간다', async () => {
    const { router } = renderApp(CHANGE_REQUIRED);

    await waitForPath(router, '/login');
    expect(await screen.findByRole('heading', { name: '로그인' })).toBeInTheDocument();
    expect(screen.queryByText(LOGIN_NOTICE_MESSAGES['password-reset'])).not.toBeInTheDocument();
  });

  it('(⑤) 관리자가 직접 로그아웃해 미인증이 된 뒤 이 경로를 열어도 /admin/login이 아닌 /login으로 간다', async () => {
    mockDb.signIn(mockSuperAdmin);
    const { router, user } = renderApp('/admin/dashboard');
    await screen.findByRole('heading', { name: '대시보드' });

    await user.click(within(screen.getByRole('banner')).getByRole('button', { name: '로그아웃' }));
    await waitForPath(router, '/admin/login');

    await act(async () => {
      await router.navigate(CHANGE_REQUIRED);
    });

    await waitForPath(router, '/login');
    expect(await screen.findByRole('heading', { name: '로그인' })).toBeInTheDocument();
    expect(screen.queryByText(LOGIN_NOTICE_MESSAGES['password-reset'])).not.toBeInTheDocument();
  });

  it('이 화면의 헤더에서 로그아웃하면 로그인 화면으로 간다', async () => {
    const { router, user, store } = await loginAsTempUser();

    await user.click(within(screen.getByRole('banner')).getByRole('button', { name: '로그아웃' }));

    await waitForPath(router, '/login');
    expect(store.getState().auth.status).toBe('unauthenticated');
    expect(screen.queryByText(LOGIN_NOTICE_MESSAGES['password-reset'])).not.toBeInTheDocument();
  });
});
