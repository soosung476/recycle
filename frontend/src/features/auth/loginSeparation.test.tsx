import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { AUTH_PATHS } from '../../api/config';
import type { AuthSession } from '../../api/types';
import { mockDb } from '../../mocks/db';
import {
  mockAdmin,
  mockSuperAdmin,
  mockTempUser,
  mockUser,
  type MockAccount,
} from '../../mocks/fixtures';
import { apiUrl } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import { renderApp, submitLogin, waitForPath, type RenderedApp } from '../../test/renderApp';
import { LOGIN_FAILED_MESSAGE } from './LoginPage';

/** 화면 상태와 별개로 목 서버에 세션(쿠키)이 생기지 않았는지 직접 확인한다. */
async function expectServerMeUnauthorized() {
  const response = await fetch(apiUrl(AUTH_PATHS.me), { credentials: 'include' });
  expect(response.status).toBe(401);
  expect(mockDb.currentSession()).toBeNull();
}

async function expectRejected({ router, store }: RenderedApp, path: string) {
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(LOGIN_FAILED_MESSAGE);
  expect(router.state.location.pathname).toBe(path);
  expect(store.getState().auth).toMatchObject({ status: 'unauthenticated', user: null });
  expect(screen.getByLabelText('비밀번호')).toHaveValue('');
  await expectServerMeUnauthorized();
}

describe('로그인 영역 분리(R-1 ①②, R-4)', () => {
  it('/login에서 mock-user01은 /로 이동하고 요청은 /api/v1/auth/login으로 간다', async () => {
    const app = renderApp('/login');

    await submitLogin(app.user, mockUser.user.login_id, mockUser.password);

    await waitForPath(app.router, '/');
    expect(await screen.findByRole('heading', { name: '홈' })).toBeInTheDocument();
    expect(mockDb.callCount('login')).toBe(1);
    expect(mockDb.callCount('admin-login')).toBe(0);
    expect(app.store.getState().auth).toMatchObject({
      status: 'authenticated',
      user: { role: 'user' },
    });
  });

  it.each([
    ['mock-superadmin', mockSuperAdmin],
    ['mock-admin01', mockAdmin],
  ] as [string, MockAccount][])(
    '/login에서 관리자 계정 %s는 비밀번호가 맞아도 공통 실패 문구이고 미인증이며 /auth/me도 401이다',
    async (_label, account) => {
      const app = renderApp('/login');

      await submitLogin(app.user, account.user.login_id, account.password);

      await expectRejected(app, '/login');
      expect(mockDb.callCount('login')).toBe(1);
      expect(mockDb.callCount('admin-login')).toBe(0);
      expect(mockDb.callCount('permissions')).toBe(0);
      // 서버가 처음부터 세션을 만들지 않았으므로 화면의 영역 확인(로그아웃 호출)이 필요 없었다.
      expect(mockDb.callCount('logout')).toBe(0);
    },
  );

  it.each([
    ['mock-superadmin', mockSuperAdmin],
    ['mock-admin01', mockAdmin],
  ] as [string, MockAccount][])(
    '/admin/login에서 %s는 /admin/dashboard로 이동하고 요청은 /api/v1/admin/auth/login으로 간다',
    async (_label, account) => {
      const app = renderApp('/admin/login');

      await submitLogin(app.user, account.user.login_id, account.password, '관리자 로그인');

      await waitForPath(app.router, '/admin/dashboard');
      expect(mockDb.callCount('admin-login')).toBe(1);
      expect(mockDb.callCount('login')).toBe(0);
      expect(app.store.getState().auth).toMatchObject({
        status: 'authenticated',
        user: { login_id: account.user.login_id, role: account.user.role },
      });
    },
  );

  it('/admin/login에서 mock-user01은 공통 실패 문구가 보이고 미인증 상태로 남는다', async () => {
    const app = renderApp('/admin/login');

    await submitLogin(app.user, mockUser.user.login_id, mockUser.password, '관리자 로그인');

    await expectRejected(app, '/admin/login');
    expect(mockDb.callCount('admin-login')).toBe(1);
    expect(mockDb.callCount('login')).toBe(0);
    expect(mockDb.callCount('permissions')).toBe(0);
    // 서버가 처음부터 세션을 만들지 않았으므로 화면의 영역 확인(로그아웃 호출)이 필요 없었다.
    expect(mockDb.callCount('logout')).toBe(0);
  });

  it('서버가 잘못해 관리자 로그인에 user 세션을 줘도 화면은 로그인시키지 않고 서버 세션을 끝낸다', async () => {
    server.use(
      http.post(apiUrl(AUTH_PATHS.adminLogin), (): Response => {
        mockDb.recordCall('admin-login');
        const session: AuthSession = mockDb.signIn(mockUser);
        return HttpResponse.json(session);
      }),
    );
    const app = renderApp('/admin/login');

    await submitLogin(app.user, mockUser.user.login_id, mockUser.password, '관리자 로그인');

    await expectRejected(app, '/admin/login');
    expect(mockDb.callCount('logout')).toBe(1);
    expect(mockDb.callCount('permissions')).toBe(0);
  });

  it('서버가 잘못해 사용자 로그인에 관리자 세션을 줘도 화면은 로그인시키지 않는다', async () => {
    server.use(
      http.post(apiUrl(AUTH_PATHS.login), (): Response => {
        mockDb.recordCall('login');
        return HttpResponse.json(mockDb.signIn(mockSuperAdmin));
      }),
    );
    const app = renderApp('/login');

    await submitLogin(app.user, mockSuperAdmin.user.login_id, mockSuperAdmin.password);

    await expectRejected(app, '/login');
    expect(mockDb.callCount('logout')).toBe(1);
  });
});

/** 화면을 거치지 않고 목 로그인 API를 직접 부른다. */
async function postLogin(path: string, account: MockAccount) {
  const response = await fetch(apiUrl(path), {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ login_id: account.user.login_id, password: account.password }),
  });
  return { status: response.status, body: (await response.json()) as unknown };
}

describe('목 로그인 API 계약: 다른 영역 계정은 서버가 거부한다(R-1 ①②)', () => {
  it.each([
    ['사용자 로그인', 'mock-superadmin', AUTH_PATHS.login, mockSuperAdmin, AUTH_PATHS.adminLogin],
    ['사용자 로그인', 'mock-admin01', AUTH_PATHS.login, mockAdmin, AUTH_PATHS.adminLogin],
    ['관리자 로그인', 'mock-user01', AUTH_PATHS.adminLogin, mockUser, AUTH_PATHS.login],
    ['관리자 로그인', 'mock-temp01', AUTH_PATHS.adminLogin, mockTempUser, AUTH_PATHS.login],
  ] as [string, string, string, MockAccount, string][])(
    '%s API에 %s는 비밀번호가 맞아도 401 INVALID_CREDENTIALS이고 목 세션을 만들지 않는다',
    async (_area, _label, wrongPath, account, rightPath) => {
      const rejected = await postLogin(wrongPath, account);

      expect(rejected.status).toBe(401);
      expect(rejected.body).toEqual({
        code: 'INVALID_CREDENTIALS',
        message: LOGIN_FAILED_MESSAGE,
      });
      expect(mockDb.currentSession()).toBeNull();
      await expectServerMeUnauthorized();

      // 같은 아이디·비밀번호가 맞는 영역에서는 로그인된다(위 401이 비밀번호 때문이 아님을 확인).
      const accepted = await postLogin(rightPath, account);
      expect(accepted.status).toBe(200);
      expect(accepted.body).toMatchObject({
        user: { login_id: account.user.login_id, role: account.user.role },
      });
      expect(mockDb.currentSession()?.user.login_id).toBe(account.user.login_id);
    },
  );
});
