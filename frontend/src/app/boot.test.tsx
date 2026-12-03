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
});
