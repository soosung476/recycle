import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { act } from 'react';
import { describe, expect, it } from 'vitest';
import { api } from '../api/api';
import { AUTH_PATHS } from '../api/config';
import { LOGIN_NOTICE_MESSAGES } from '../features/auth/loginNotice';
import { mockDb } from '../mocks/db';
import { adminMenus, mockSuperAdmin, mockUser } from '../mocks/fixtures';
import { apiUrl } from '../mocks/handlers';
import { server } from '../mocks/server';
import { dashboardCalls, FIRST_LOAD_TIMEOUT_MS } from '../test/dashboard';
import { forbiddenProbeHandler, probeApi } from '../test/probeApi';
import { renderApp, waitForPath, type RenderedApp } from '../test/renderApp';

/**
 * 사용자 대시보드의 첫 조회(filters → summary → bin-hourly)가 모두 끝날 때까지 기다린다. 토큰을 만료시킨 뒤에도
 * 대시보드 조회가 진행 중이면 그 조회도 401을 받아 refresh를 한 번 더 부르므로, 만료 전에 조용해진 것을 확인한다.
 */
async function waitForDashboardIdle(store: RenderedApp['store']) {
  await waitFor(() => expect(dashboardCalls('user').binHourly).toBeGreaterThanOrEqual(1), {
    timeout: FIRST_LOAD_TIMEOUT_MS,
  });
  await waitFor(() =>
    expect(
      Object.values(store.getState().api.queries).filter((query) => query?.status === 'pending'),
    ).toEqual([]),
  );
}

describe('갱신 실패 시 로그인 화면 이동(R-5)', () => {
  it('사용자 영역에서 refresh가 401이면 인증 상태를 비우고 /login으로 이동한다', async () => {
    mockDb.signIn(mockUser);
    const { router, store } = renderApp('/dashboard');
    await screen.findByRole('heading', { name: '대시보드' });
    await waitForDashboardIdle(store);
    mockDb.expireAccessToken();
    mockDb.expireRefreshToken();

    await act(async () => {
      await store.dispatch(api.endpoints.me.initiate(undefined, { forceRefetch: true, subscribe: false }));
    });

    await waitForPath(router, '/login');
    expect(mockDb.callCount('refresh')).toBe(1);
    expect(store.getState().auth).toMatchObject({ status: 'unauthenticated', user: null });
    expect(store.getState().api.queries).toEqual({});
    // 로그인 화면은 세션 만료 안내를 보인다(R-4 ⑥).
    expect(await screen.findByText(LOGIN_NOTICE_MESSAGES['session-expired'])).toHaveAttribute(
      'role',
      'status',
    );
  });

  it('관리자 영역에서 refresh가 401이면 /admin/login으로 이동하고, 다시 로그인하면 원래 경로가 아닌 첫 화면으로 간다', async () => {
    mockDb.signIn(mockSuperAdmin);
    const { router, store, user } = renderApp('/admin/members');
    await screen.findByRole('heading', { name: '회원 관리' });
    mockDb.expireAccessToken();
    mockDb.expireRefreshToken();

    await act(async () => {
      await store.dispatch(api.endpoints.me.initiate(undefined, { forceRefetch: true, subscribe: false }));
    });

    await waitForPath(router, '/admin/login');
    expect(store.getState().auth.status).toBe('unauthenticated');
    expect(await screen.findByText(LOGIN_NOTICE_MESSAGES['session-expired'])).toBeInTheDocument();

    await user.type(await screen.findByLabelText('아이디'), mockSuperAdmin.user.login_id);
    await user.type(screen.getByLabelText('비밀번호'), mockSuperAdmin.password);
    await user.click(screen.getByRole('button', { name: '관리자 로그인' }));

    await waitForPath(router, '/admin/dashboard');
  });

  it('(S2 권고) 만료 안내는 만료 직후 첫 이동에만 보이고, 다시 보호 경로를 열어 로그인 화면으로 돌아오면 보이지 않는다', async () => {
    mockDb.signIn(mockUser);
    const { router, store } = renderApp('/dashboard');
    await screen.findByRole('heading', { name: '대시보드' });
    await waitForDashboardIdle(store);
    mockDb.expireAccessToken();
    mockDb.expireRefreshToken();

    await act(async () => {
      await store.dispatch(api.endpoints.me.initiate(undefined, { forceRefetch: true, subscribe: false }));
    });

    await waitForPath(router, '/login');
    expect(await screen.findByText(LOGIN_NOTICE_MESSAGES['session-expired'])).toBeInTheDocument();
    await waitFor(() => expect(store.getState().auth.sessionEnd).toBeNull());

    for (const path of ['/dashboard', '/me']) {
      await act(async () => {
        await router.navigate(path);
      });
      await waitForPath(router, '/login');
      await screen.findByRole('heading', { name: '로그인' });
      expect(screen.queryByText(LOGIN_NOTICE_MESSAGES['session-expired'])).not.toBeInTheDocument();
    }
  });

  it('직접 로그아웃하면 세션 만료 안내를 보이지 않는다', async () => {
    mockDb.signIn(mockUser);
    const { router, user } = renderApp('/dashboard');
    await screen.findByRole('heading', { name: '대시보드' });

    await user.click(screen.getByRole('button', { name: '로그아웃' }));

    await waitForPath(router, '/login');
    await screen.findByRole('heading', { name: '로그인' });
    expect(screen.queryByText(LOGIN_NOTICE_MESSAGES['session-expired'])).not.toBeInTheDocument();
  });
});

describe('갱신 일시 오류 시 세션 유지(R-10)', () => {
  it.each([
    ['네트워크 오류', 'NETWORK_ERROR', () => HttpResponse.error()],
    ['500', 'SERVER_ERROR', () => new HttpResponse(null, { status: 500 })],
  ])(
    '보호 API 401 뒤 refresh가 %s이면 로그인 화면으로 가지 않고 원래 요청만 %s로 실패한다',
    async (_label, code, resolver) => {
      mockDb.signIn(mockUser);
      const { router, store } = renderApp('/dashboard');
      await screen.findByRole('heading', { name: '대시보드' });
      await waitForDashboardIdle(store);
      mockDb.expireAccessToken();
      server.use(
        http.post(apiUrl(AUTH_PATHS.refresh), () => {
          mockDb.recordCall('refresh');
          return resolver();
        }),
      );

      let error: unknown;
      await act(async () => {
        const result = await store.dispatch(
          api.endpoints.me.initiate(undefined, { forceRefetch: true, subscribe: false }),
        );
        error = result.error;
      });

      expect(error).toMatchObject({ code });
      expect(mockDb.callCount('refresh')).toBe(1);
      // 로그인 화면 이동이 일어나지 않을 시간을 준 뒤 확인한다.
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(router.state.location.pathname).toBe('/dashboard');
      expect(screen.getByRole('heading', { name: '대시보드' })).toBeInTheDocument();
      expect(store.getState().auth).toMatchObject({
        status: 'authenticated',
        user: { login_id: mockUser.user.login_id },
      });
      expect(screen.getByRole('navigation', { name: '주 메뉴' })).toBeInTheDocument();
    },
  );
});

describe('403 시 권한·메뉴 재조회(R-6)', () => {
  it('일반 보호 API가 403이면 /auth/permissions를 1회 다시 받아 사이드바를 새 응답으로 바꾼다', async () => {
    server.use(forbiddenProbeHandler);
    mockDb.signIn(mockSuperAdmin);
    const { store } = renderApp('/admin/dashboard');
    const nav = await screen.findByRole('navigation', { name: '주 메뉴' });
    expect(within(nav).getByRole('link', { name: '회원 관리' })).toBeInTheDocument();
    expect(mockDb.callCount('permissions')).toBe(1);

    const renamed = adminMenus
      .filter((menu) => menu.key !== 'admin_system')
      .map((menu) =>
        menu.key === 'admin_analysis'
          ? { ...menu, children: menu.children.map((child) => ({ ...child, name: `${child.name}(새)` })) }
          : menu,
      );
    mockDb.setMenus('super_admin', renamed);

    await act(async () => {
      await store.dispatch(probeApi.endpoints.probe.initiate('members'));
    });

    expect(mockDb.callCount('permissions')).toBe(2);
    await waitFor(() =>
      expect(within(nav).queryByRole('link', { name: '회원 관리' })).not.toBeInTheDocument(),
    );
    expect(within(nav).getByRole('link', { name: '대시보드(새)' })).toBeInTheDocument();
    expect(within(nav).queryByText('시스템')).not.toBeInTheDocument();
  });

  it('권한 재조회로 현재 화면의 메뉴가 회수되면 라우트 접근 판정도 403으로 바뀐다', async () => {
    server.use(forbiddenProbeHandler);
    mockDb.signIn(mockSuperAdmin);
    const { store } = renderApp('/admin/members');
    await screen.findByRole('heading', { name: '회원 관리' });
    mockDb.setMenus(
      'super_admin',
      adminMenus.filter((menu) => menu.key !== 'admin_system'),
    );

    await act(async () => {
      await store.dispatch(probeApi.endpoints.probe.initiate('members'));
    });

    expect(await screen.findByRole('heading', { name: '권한 없음' })).toBeInTheDocument();
  });
});
