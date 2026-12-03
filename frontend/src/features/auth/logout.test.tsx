import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { AUTH_PATHS } from '../../api/config';
import { mockDb } from '../../mocks/db';
import { mockSuperAdmin, mockUser } from '../../mocks/fixtures';
import { apiUrl } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import { renderApp, waitForPath } from '../../test/renderApp';
import { AUTH_CHANNEL_NAME } from './authBroadcast';

function expectSignedOut(store: ReturnType<typeof renderApp>['store']) {
  expect(store.getState().auth).toMatchObject({
    status: 'unauthenticated',
    user: null,
    menus: [],
    accessExpiresAt: null,
  });
  expect(store.getState().api.queries).toEqual({});
  expect(store.getState().api.mutations).toEqual({});
}

describe('로그아웃(R-10, A10)', () => {
  it('사용자 영역: /auth/logout 호출 뒤 인증 상태·API 캐시를 비우고 /login으로 이동한다', async () => {
    mockDb.signIn(mockUser);
    const { router, store, user } = renderApp('/dashboard');
    await screen.findByRole('heading', { name: '대시보드' });
    expect(Object.keys(store.getState().api.queries).length).toBeGreaterThan(0);

    await user.click(screen.getByRole('button', { name: '로그아웃' }));

    await waitForPath(router, '/login');
    expect(mockDb.callCount('logout')).toBe(1);
    expectSignedOut(store);
    expect(await screen.findByRole('heading', { name: '로그인' })).toBeInTheDocument();
  });

  it('관리자 영역: 로그아웃하면 /admin/login으로 이동한다', async () => {
    mockDb.signIn(mockSuperAdmin);
    const { router, store, user } = renderApp('/admin/members');
    await screen.findByRole('heading', { name: '회원 관리' });

    await user.click(screen.getByRole('button', { name: '로그아웃' }));

    await waitForPath(router, '/admin/login');
    expect(mockDb.callCount('logout')).toBe(1);
    expectSignedOut(store);
  });

  it('로그아웃 API가 500이어도 로컬 상태를 비우고 로그인 화면으로 이동한다', async () => {
    server.use(
      http.post(apiUrl(AUTH_PATHS.logout), () => {
        mockDb.recordCall('logout');
        return HttpResponse.json(
          { code: 'INTERNAL_ERROR', message: '일시적인 오류입니다.', trace_id: 't-1' },
          { status: 500 },
        );
      }),
    );
    mockDb.signIn(mockSuperAdmin);
    const { router, store, user } = renderApp('/admin/dashboard');
    await screen.findByRole('heading', { name: '대시보드' });

    await user.click(screen.getByRole('button', { name: '로그아웃' }));

    await waitForPath(router, '/admin/login');
    expect(mockDb.callCount('logout')).toBe(1);
    expectSignedOut(store);
  });

  it('로그아웃하면 같은 출처의 다른 탭에 BroadcastChannel로 알린다', async () => {
    const otherTab = new BroadcastChannel(AUTH_CHANNEL_NAME);
    const received: unknown[] = [];
    otherTab.onmessage = (event: MessageEvent) => received.push(event.data);
    try {
      mockDb.signIn(mockUser);
      const { router, user } = renderApp('/');
      await screen.findByRole('heading', { name: '홈' });

      await user.click(screen.getByRole('button', { name: '로그아웃' }));
      await waitForPath(router, '/login');

      await waitFor(() => expect(received).toEqual([{ type: 'logout' }]));
    } finally {
      otherTab.close();
    }
  });

  it('다른 탭의 로그아웃 브로드캐스트를 받으면 상태를 비우고 로그인 화면으로 이동한다', async () => {
    mockDb.signIn(mockSuperAdmin);
    const { router, store } = renderApp('/admin/requests');
    await screen.findByRole('heading', { name: '조치 요청 관리' });

    const otherTab = new BroadcastChannel(AUTH_CHANNEL_NAME);
    otherTab.postMessage({ type: 'logout' });
    otherTab.close();

    await waitForPath(router, '/admin/login');
    expectSignedOut(store);
    // 알림을 받은 탭은 로그아웃 API를 다시 부르지 않는다.
    expect(mockDb.callCount('logout')).toBe(0);
  });

  it('로그아웃과 무관한 메시지는 무시한다', async () => {
    mockDb.signIn(mockUser);
    const { router, store } = renderApp('/bins');
    await screen.findByRole('heading', { name: '수거함' });

    const otherTab = new BroadcastChannel(AUTH_CHANNEL_NAME);
    otherTab.postMessage({ type: 'something-else' });
    otherTab.close();
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(router.state.location.pathname).toBe('/bins');
    expect(store.getState().auth.status).toBe('authenticated');
  });

  it('BroadcastChannel이 없는 환경에서도 조용히 건너뛰고 로그아웃한다', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    mockDb.signIn(mockUser);
    const { router, store, user } = renderApp('/me');
    await screen.findByRole('heading', { name: '내 정보' });

    await user.click(screen.getByRole('button', { name: '로그아웃' }));

    await waitForPath(router, '/login');
    expectSignedOut(store);
  });
});
