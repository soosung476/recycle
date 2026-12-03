import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { AUTH_PATHS } from '../../api/config';
import { mockDb } from '../../mocks/db';
import { mockSuperAdmin, mockUser } from '../../mocks/fixtures';
import { apiUrl } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import { renderApp, waitForPath } from '../../test/renderApp';
import { LOGIN_FAILED_MESSAGE, LOGIN_UNAVAILABLE_MESSAGE } from './LoginPage';

async function fillAndSubmit(
  user: ReturnType<typeof renderApp>['user'],
  loginId: string,
  password: string,
) {
  await user.type(await screen.findByLabelText('아이디'), loginId);
  await user.type(screen.getByLabelText('비밀번호'), password);
  await user.click(screen.getByRole('button', { name: '로그인' }));
}

describe('최소 로그인 화면(R-9)', () => {
  it('로그인 화면에도 EDU 로고와 서비스 이름이 있다', async () => {
    renderApp('/login');
    expect(await screen.findByRole('img', { name: 'EDU' })).toBeInTheDocument();
    expect(screen.getByText('재활용 수거함 수거 우선순위')).toBeInTheDocument();
  });

  it('목 관리자 계정으로 로그인하면 /admin/dashboard로 이동하고 세션·권한이 상태에 들어간다', async () => {
    const { router, user, store } = renderApp('/admin/login');

    await fillAndSubmit(user, mockSuperAdmin.user.login_id, mockSuperAdmin.password);

    await waitForPath(router, '/admin/dashboard');
    const header = await screen.findByRole('banner');
    expect(within(header).getByText(mockSuperAdmin.user.display_name)).toBeInTheDocument();
    expect(store.getState().auth).toMatchObject({
      status: 'authenticated',
      user: { login_id: mockSuperAdmin.user.login_id, role: 'super_admin' },
    });
    expect(store.getState().auth.menus.length).toBeGreaterThan(0);
    // 비밀번호가 스토어(mutation 캐시)에 남지 않는다.
    expect(JSON.stringify(store.getState())).not.toContain(mockSuperAdmin.password);
  });

  it('목 사용자 계정으로 로그인하면 /로 이동한다', async () => {
    const { router, user } = renderApp('/login');

    await fillAndSubmit(user, mockUser.user.login_id, mockUser.password);

    await waitForPath(router, '/');
    expect(await screen.findByRole('heading', { name: '홈' })).toBeInTheDocument();
  });

  it('틀린 비밀번호면 공통 문구를 보이고 비밀번호 칸은 비우며 아이디는 유지한다', async () => {
    const { router, user, store } = renderApp('/login');
    await screen.findByLabelText('아이디');
    // 앱 시작 복원(me 401 → refresh 401)에서 생긴 호출 수를 기준으로 삼는다.
    const refreshCallsBeforeLogin = mockDb.callCount('refresh');

    await fillAndSubmit(user, mockSuperAdmin.user.login_id, 'wrong-password');

    expect(await screen.findByRole('alert')).toHaveTextContent(LOGIN_FAILED_MESSAGE);
    expect(screen.getByLabelText('비밀번호')).toHaveValue('');
    expect(screen.getByLabelText('아이디')).toHaveValue(mockSuperAdmin.user.login_id);
    expect(router.state.location.pathname).toBe('/login');
    expect(store.getState().auth.status).toBe('unauthenticated');
    expect(mockDb.callCount('login')).toBe(1);
    // 로그인 401은 갱신 대상이 아니다.
    expect(mockDb.callCount('refresh')).toBe(refreshCallsBeforeLogin);
  });

  it('없는 아이디도 같은 공통 문구를 보여 계정 존재를 드러내지 않는다', async () => {
    const { user } = renderApp('/login');

    await fillAndSubmit(user, 'no-such-account', 'whatever');

    expect(await screen.findByRole('alert')).toHaveTextContent(LOGIN_FAILED_MESSAGE);
  });

  it('서버가 계정 상태를 담은 문구를 줘도 화면에는 공통 문구만 보인다', async () => {
    server.use(
      http.post(apiUrl(AUTH_PATHS.login), () =>
        HttpResponse.json({ code: 'ACCOUNT_DISABLED', message: '비활성화된 계정입니다.' }, { status: 403 }),
      ),
    );
    const { user } = renderApp('/login');

    await fillAndSubmit(user, mockUser.user.login_id, mockUser.password);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(LOGIN_FAILED_MESSAGE);
    expect(alert).not.toHaveTextContent('비활성화');
    expect(screen.getByLabelText('비밀번호')).toHaveValue('');
  });

  it('서버 오류면 다시 시도 안내를 보이고 비밀번호 칸을 비운다', async () => {
    server.use(http.post(apiUrl(AUTH_PATHS.login), () => new HttpResponse(null, { status: 500 })));
    const { user } = renderApp('/login');

    await fillAndSubmit(user, mockUser.user.login_id, mockUser.password);

    expect(await screen.findByRole('alert')).toHaveTextContent(LOGIN_UNAVAILABLE_MESSAGE);
    expect(screen.getByLabelText('비밀번호')).toHaveValue('');
    expect(screen.getByLabelText('아이디')).toHaveValue(mockUser.user.login_id);
  });
});
