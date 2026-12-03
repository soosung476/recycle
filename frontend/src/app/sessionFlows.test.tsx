import { screen, waitFor, within } from '@testing-library/react';
import { act } from 'react';
import { describe, expect, it } from 'vitest';
import { api } from '../api/api';
import { mockDb } from '../mocks/db';
import { adminMenus, mockSuperAdmin, mockUser } from '../mocks/fixtures';
import { server } from '../mocks/server';
import { forbiddenProbeHandler, probeApi } from '../test/probeApi';
import { renderApp, waitForPath } from '../test/renderApp';

describe('갱신 실패 시 로그인 화면 이동(R-5)', () => {
  it('사용자 영역에서 refresh가 401이면 인증 상태를 비우고 /login으로 이동한다', async () => {
    mockDb.signIn(mockUser);
    const { router, store } = renderApp('/dashboard');
    await screen.findByRole('heading', { name: '대시보드' });
    mockDb.expireAccessToken();
    mockDb.expireRefreshToken();

    await act(async () => {
      await store.dispatch(api.endpoints.me.initiate(undefined, { forceRefetch: true, subscribe: false }));
    });

    await waitForPath(router, '/login');
    expect(mockDb.callCount('refresh')).toBe(1);
    expect(store.getState().auth).toMatchObject({ status: 'unauthenticated', user: null });
    expect(store.getState().api.queries).toEqual({});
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

    await user.type(await screen.findByLabelText('아이디'), mockSuperAdmin.user.login_id);
    await user.type(screen.getByLabelText('비밀번호'), mockSuperAdmin.password);
    await user.click(screen.getByRole('button', { name: '로그인' }));

    await waitForPath(router, '/admin/dashboard');
  });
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
      .filter((menu) => menu.key !== 'admin-system')
      .map((menu) =>
        menu.key === 'admin-analysis'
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
      adminMenus.filter((menu) => menu.key !== 'admin-system'),
    );

    await act(async () => {
      await store.dispatch(probeApi.endpoints.probe.initiate('members'));
    });

    expect(await screen.findByRole('heading', { name: '권한 없음' })).toBeInTheDocument();
  });
});
