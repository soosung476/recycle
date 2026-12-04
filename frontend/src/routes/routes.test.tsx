import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { MenuNode } from '../api/types';
import { mockDb } from '../mocks/db';
import { adminMenus, mockSuperAdmin, mockUser } from '../mocks/fixtures';
import { renderApp, waitForPath } from '../test/renderApp';

describe('라우팅과 접근 제어', () => {
  describe('(a) 미인증 사용자', () => {
    it('/는 /login으로 이동한다', async () => {
      const { router } = renderApp('/');
      await waitForPath(router, '/login');
      expect(await screen.findByRole('heading', { name: '로그인' })).toBeInTheDocument();
    });

    it('/admin/members는 /admin/login으로 이동한다', async () => {
      const { router } = renderApp('/admin/members');
      await waitForPath(router, '/admin/login');
      expect(await screen.findByRole('heading', { name: '관리자 로그인' })).toBeInTheDocument();
    });

    it('사용자 메뉴 경로(/dashboard)는 /login, 관리자 인덱스(/admin)는 /admin/login으로 이동한다', async () => {
      const user = renderApp('/dashboard');
      await waitForPath(user.router, '/login');
      user.unmount();

      const admin = renderApp('/admin');
      await waitForPath(admin.router, '/admin/login');
    });
  });

  it('(b) user 역할이 /admin/dashboard를 열면 권한 없음 화면을 보여 준다', async () => {
    mockDb.signIn(mockUser);
    const { router } = renderApp('/admin/dashboard');

    expect(await screen.findByRole('heading', { name: '권한 없음' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/admin/dashboard');
  });

  it('(c) super_admin이 /를 열면 /admin/dashboard로 이동한다', async () => {
    mockDb.signIn(mockSuperAdmin);
    const { router } = renderApp('/');

    await waitForPath(router, '/admin/dashboard');
    expect(await screen.findByRole('heading', { name: '대시보드' })).toBeInTheDocument();
  });

  it('관리자 역할이 사용자 메뉴 경로(/me)를 열어도 /admin/dashboard로 이동한다', async () => {
    mockDb.signIn(mockSuperAdmin);
    const { router } = renderApp('/me');
    await waitForPath(router, '/admin/dashboard');
  });

  it('/admin 인덱스는 /admin/dashboard로 이동한다', async () => {
    mockDb.signIn(mockSuperAdmin);
    const { router } = renderApp('/admin');
    await waitForPath(router, '/admin/dashboard');
  });

  it('(d) 권한 응답에서 뺀 메뉴 경로를 직접 열면 권한 없음 화면이고 사이드바에도 링크가 없다', async () => {
    const withoutPermissions = adminMenus.map((menu) => ({
      ...menu,
      children: menu.children.filter((child) => child.path !== '/admin/permissions'),
    }));
    mockDb.setMenus('super_admin', withoutPermissions);
    mockDb.signIn(mockSuperAdmin);
    const { router } = renderApp('/admin/permissions');

    expect(await screen.findByRole('heading', { name: '권한 없음' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/admin/permissions');
    const nav = screen.getByRole('navigation', { name: '주 메뉴' });
    expect(within(nav).queryByRole('link', { name: '권한·메뉴 관리' })).not.toBeInTheDocument();
    expect(nav.querySelector('a[href="/admin/permissions"]')).toBeNull();
    // 남은 메뉴는 그대로 보인다.
    expect(within(nav).getByRole('link', { name: '회원 관리' })).toBeInTheDocument();
  });

  it('권한 메뉴에 있는 경로는 그 화면을 보여 준다(S9부터 조치 요청 관리도 준비 중 화면이 아니다)', async () => {
    mockDb.signIn(mockSuperAdmin);
    renderApp('/admin/requests');

    // 지연 로딩 화면이므로 h1이 아니라 화면 고유 요소(조회 조건)를 기다린다.
    expect(await screen.findByRole('region', { name: '조회 조건' }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: '조치 요청 관리' })).toBeInTheDocument();
    expect(screen.queryByText('준비 중인 화면입니다.')).not.toBeInTheDocument();
  });

  describe('화면이 아직 없는 메뉴 경로(백엔드 시드에 새로 생긴 메뉴)', () => {
    const REPORTS_PATH = '/admin/reports';
    const withReports: MenuNode[] = adminMenus.map((menu) =>
      menu.key === 'admin_operations'
        ? {
            ...menu,
            children: [
              ...menu.children,
              { key: 'admin_reports', name: '보고서 관리', path: REPORTS_PATH, children: [], actions: ['read'] },
            ],
          }
        : menu,
    );

    it('권한 메뉴에 있으면 메뉴 이름의 준비 중 화면을 보여 준다', async () => {
      mockDb.setMenus('super_admin', withReports);
      mockDb.signIn(mockSuperAdmin);
      const { router } = renderApp(REPORTS_PATH);

      expect(await screen.findByText('준비 중인 화면입니다.')).toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 1, name: '보고서 관리' })).toBeInTheDocument();
      expect(router.state.location.pathname).toBe(REPORTS_PATH);
      const nav = screen.getByRole('navigation', { name: '주 메뉴' });
      expect(within(nav).getByRole('link', { name: '보고서 관리' })).toHaveAttribute('href', REPORTS_PATH);
      expect(screen.queryByRole('heading', { name: '페이지를 찾을 수 없습니다' })).not.toBeInTheDocument();
    });

    it('권한 메뉴에 없으면 404 화면이다', async () => {
      mockDb.signIn(mockSuperAdmin);
      renderApp(REPORTS_PATH);

      expect(await screen.findByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeInTheDocument();
      expect(screen.queryByText('준비 중인 화면입니다.')).not.toBeInTheDocument();
    });

    it('user 역할이 열면 권한 없음(403) 화면이다', async () => {
      mockDb.signIn(mockUser);
      renderApp(REPORTS_PATH);

      expect(await screen.findByRole('heading', { name: '권한 없음' })).toBeInTheDocument();
      expect(screen.queryByText('준비 중인 화면입니다.')).not.toBeInTheDocument();
    });
  });

  describe('(e) 정의되지 않은 경로는 404 화면을 보여 준다', () => {
    it('미인증 상태의 /no-such-page', async () => {
      renderApp('/no-such-page');
      expect(await screen.findByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeInTheDocument();
    });

    it('로그인한 사용자의 /no-such-page', async () => {
      mockDb.signIn(mockUser);
      const { router } = renderApp('/no-such-page');
      expect(await screen.findByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeInTheDocument();
      expect(router.state.location.pathname).toBe('/no-such-page');
    });

    it('관리자의 /admin/no-such-page', async () => {
      mockDb.signIn(mockSuperAdmin);
      renderApp('/admin/no-such-page');
      expect(await screen.findByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeInTheDocument();
    });
  });

  describe('(f) 로그인 상태로 로그인 화면을 열면 역할별 첫 화면으로 이동한다', () => {
    it('user가 /login을 열면 /', async () => {
      mockDb.signIn(mockUser);
      const { router } = renderApp('/login');
      await waitForPath(router, '/');
      expect(await screen.findByRole('heading', { name: '홈' })).toBeInTheDocument();
    });

    it('super_admin이 /login을 열면 /admin/dashboard', async () => {
      mockDb.signIn(mockSuperAdmin);
      const { router } = renderApp('/login');
      await waitForPath(router, '/admin/dashboard');
    });

    it('super_admin이 /admin/login을 열면 /admin/dashboard', async () => {
      mockDb.signIn(mockSuperAdmin);
      const { router } = renderApp('/admin/login');
      await waitForPath(router, '/admin/dashboard');
    });
  });

  it('user의 첫 화면(/)은 메뉴만 있는 빈 홈이다', async () => {
    mockDb.signIn(mockUser);
    renderApp('/');
    expect(await screen.findByRole('heading', { name: '홈' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: '주 메뉴' })).toBeInTheDocument();
  });
});
