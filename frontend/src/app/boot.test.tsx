import { screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { AUTH_PATHS } from '../api/config';
import { mockDb } from '../mocks/db';
import { mockSuperAdmin } from '../mocks/fixtures';
import { apiUrl, handlers } from '../mocks/handlers';
import { server } from '../mocks/server';
import { renderApp } from '../test/renderApp';

const meHandler = handlers.find((handler) => handler.info.path === apiUrl(AUTH_PATHS.me));

describe('앱 시작 시 인증 상태 복원(R-7)', () => {
  it('/auth/me 응답 전에는 role="status" 스피너를 보이고, 응답 뒤 사용자 이름과 메뉴를 복원한다', async () => {
    let releaseMe: () => void = () => {};
    const meGate = new Promise<void>((resolve) => {
      releaseMe = resolve;
    });
    server.use(
      http.get(apiUrl(AUTH_PATHS.me), async () => {
        await meGate;
        mockDb.recordCall('me');
        const session = mockDb.currentSession();
        return session
          ? HttpResponse.json(session)
          : HttpResponse.json({ code: 'UNAUTHORIZED', message: '로그인이 필요합니다.' }, { status: 401 });
      }),
    );
    mockDb.signIn(mockSuperAdmin);
    const { store } = renderApp('/admin/dashboard');

    const spinner = screen.getByRole('status');
    expect(spinner).toHaveTextContent('로그인 상태를 확인하는 중입니다');
    expect(screen.queryByRole('banner')).not.toBeInTheDocument();
    await delay(20);
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(store.getState().auth.status).toBe('checking');

    releaseMe();

    const header = await screen.findByRole('banner');
    expect(within(header).getByText(mockSuperAdmin.user.display_name)).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: '주 메뉴' });
    expect(within(nav).getByRole('link', { name: '대시보드' })).toHaveAttribute('href', '/admin/dashboard');
    expect(within(nav).getByRole('link', { name: '회원 관리' })).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(mockDb.callCount('me')).toBe(1);
    expect(mockDb.callCount('permissions')).toBe(1);
  });

  it('액세스 토큰만 만료됐으면 refresh 뒤 복원한다', async () => {
    mockDb.signIn(mockSuperAdmin);
    mockDb.expireAccessToken();
    const { store } = renderApp('/admin/dashboard');

    expect(await screen.findByRole('banner')).toBeInTheDocument();
    expect(mockDb.callCount('refresh')).toBe(1);
    expect(mockDb.callCount('me')).toBe(2);
    expect(store.getState().auth.status).toBe('authenticated');
  });

  it('세션이 없으면 미인증 상태가 되고 로그인 화면을 보여 준다', async () => {
    const { store } = renderApp('/');

    expect(await screen.findByRole('heading', { name: '로그인' })).toBeInTheDocument();
    expect(store.getState().auth.status).toBe('unauthenticated');
  });

  it('복원 중 네트워크 오류면 미인증으로 바꾸지 않고 오류 안내와 다시 시도를 보여 준다', async () => {
    server.use(http.get(apiUrl(AUTH_PATHS.me), () => HttpResponse.error()));
    mockDb.signIn(mockSuperAdmin);
    const { store, user } = renderApp('/admin/dashboard');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('데이터를 불러오지 못했습니다');
    expect(store.getState().auth).toMatchObject({
      status: 'error',
      bootError: { code: 'NETWORK_ERROR' },
    });

    if (!meHandler) throw new Error('me 핸들러가 없습니다.');
    server.use(meHandler);
    await user.click(screen.getByRole('button', { name: '다시 시도' }));

    expect(await screen.findByRole('banner')).toBeInTheDocument();
    await waitFor(() => expect(store.getState().auth.status).toBe('authenticated'));
  });
  it('(S3 권고) 시작 실패 안내의 다시 시도 버튼은 재시도 요청 중에는 잠기고, 다시 실패하면 다시 누를 수 있다', async () => {
    let meCalls = 0;
    let releaseRetry: () => void = () => {};
    const retryGate = new Promise<void>((resolve) => {
      releaseRetry = resolve;
    });
    server.use(
      http.get(apiUrl(AUTH_PATHS.me), async () => {
        meCalls += 1;
        // 첫 요청은 바로, 다시 시도 요청은 붙잡아 두었다가 모두 네트워크 오류로 실패시킨다.
        if (meCalls > 1) await retryGate;
        return HttpResponse.error();
      }),
    );
    mockDb.signIn(mockSuperAdmin);
    const { store, user } = renderApp('/admin/dashboard');

    const button = await screen.findByRole('button', { name: '다시 시도' });
    expect(button).toBeEnabled();

    await user.click(button);

    await waitFor(() => expect(meCalls).toBe(2));
    expect(store.getState().auth.status).toBe('checking');
    // 전체 화면 스피너로 바뀌지 않고 같은 안내에서 버튼만 잠긴다.
    expect(screen.getByRole('alert')).toHaveTextContent('데이터를 불러오지 못했습니다');
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(meCalls).toBe(2);

    releaseRetry();

    await waitFor(() => expect(screen.getByRole('button', { name: '다시 시도' })).toBeEnabled());
    expect(store.getState().auth.status).toBe('error');

    // 다시 누르면 다시 요청한다.
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(meCalls).toBe(3));
    await waitFor(() => expect(store.getState().auth.status).toBe('error'));
  });

  it.each([
    ['네트워크 오류', () => HttpResponse.error()],
    ['500', () => new HttpResponse(null, { status: 500 })],
  ])(
    '(R-10) 부팅 중 me 401 뒤 refresh가 %s이면 로그인 화면이 아니라 부팅 오류와 다시 시도를 보인다',
    async (_label, resolver) => {
      server.use(
        http.post(apiUrl(AUTH_PATHS.refresh), () => {
          mockDb.recordCall('refresh');
          return resolver();
        }),
      );
      // 액세스 토큰만 만료된 세션: me 401 → refresh 일시 오류
      mockDb.signIn(mockSuperAdmin);
      mockDb.expireAccessToken();
      const { store, user, router } = renderApp('/admin/dashboard');

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('데이터를 불러오지 못했습니다');
      expect(within(alert).getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: /로그인/ })).not.toBeInTheDocument();
      expect(store.getState().auth.status).toBe('error');
      expect(store.getState().auth.bootError?.code).toMatch(/^(NETWORK_ERROR|SERVER_ERROR)$/);
      expect(mockDb.callCount('me')).toBe(1);
      expect(mockDb.callCount('refresh')).toBe(1);

      // 서버가 회복되면 다시 시도로 세션을 복원한다(로그아웃되지 않았다).
      server.resetHandlers();
      await user.click(within(alert).getByRole('button', { name: '다시 시도' }));

      expect(await screen.findByRole('banner')).toBeInTheDocument();
      await waitFor(() => expect(store.getState().auth.status).toBe('authenticated'));
      expect(router.state.location.pathname).toBe('/admin/dashboard');
    },
  );

  it('(R-10) 부팅 중 refresh가 401이면 기존처럼 미인증으로 로그인 화면을 보인다(만료 안내 없음)', async () => {
    mockDb.signIn(mockSuperAdmin);
    mockDb.expireAccessToken();
    mockDb.expireRefreshToken();
    const { store, router } = renderApp('/admin/dashboard');

    expect(await screen.findByRole('heading', { name: '관리자 로그인' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/admin/login');
    expect(store.getState().auth.status).toBe('unauthenticated');
    // 이 탭에서 로그인한 적이 없으므로 '로그인 시간이 지나' 안내는 보이지 않는다.
    expect(screen.queryByText(/로그인 시간이 지나/)).not.toBeInTheDocument();
  });
});
