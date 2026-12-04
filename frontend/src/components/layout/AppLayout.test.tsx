import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { MenuNode } from '../../api/types';
import { mockDb } from '../../mocks/db';
import { adminMenus, mockSuperAdmin, mockUser, userMenus } from '../../mocks/fixtures';
import { renderApp } from '../../test/renderApp';

/** 권한 응답 순서대로 [상위 이름, 하위 이름, 하위 이름, ...]을 펼친다. */
function flattenNames(menus: MenuNode[]): string[] {
  return menus.flatMap((menu) => [menu.name, ...flattenNames(menu.children)]);
}

function leafLinks(menus: MenuNode[]): { name: string; path: string }[] {
  return menus.flatMap((menu) => [
    ...(menu.path ? [{ name: menu.name, path: menu.path }] : []),
    ...leafLinks(menu.children),
  ]);
}

describe('공통 레이아웃', () => {
  it('헤더에 EDU 로고·서비스 이름·가상 데이터 배지·사용자 이름·로그아웃 버튼을 보여 준다', async () => {
    mockDb.signIn(mockSuperAdmin);
    renderApp('/admin/dashboard');

    const header = await screen.findByRole('banner');
    const logo = within(header).getByRole('img', { name: 'EDU' });
    expect(logo).toHaveAttribute('alt', 'EDU');
    expect(logo).toHaveClass('brand__logo');
    expect(within(header).getByText('재활용 수거함 수거 우선순위')).toBeInTheDocument();
    expect(within(header).getByText('가상 데이터')).toBeInTheDocument();
    expect(within(header).getByText(mockSuperAdmin.user.display_name)).toBeInTheDocument();
    expect(within(header).getByRole('button', { name: '로그아웃' })).toBeInTheDocument();
  });

  it('사이드바에 권한 응답의 상위·하위 메뉴를 응답 순서대로 링크로 렌더링한다', async () => {
    mockDb.signIn(mockSuperAdmin);
    renderApp('/admin/dashboard');

    const nav = await screen.findByRole('navigation', { name: '주 메뉴' });
    const renderedNames = Array.from(
      nav.querySelectorAll('.sidebar__group, .sidebar__link'),
      (element) => element.textContent,
    );
    expect(renderedNames).toEqual(flattenNames(adminMenus));

    const links = within(nav).getAllByRole('link');
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual(
      leafLinks(adminMenus).map(({ name, path }) => [name, path]),
    );
  });

  it('상위 메뉴에 path가 있으면 상위 메뉴도 링크로 렌더링한다', async () => {
    const menus: MenuNode[] = [
      {
        key: 'top-with-path',
        name: '대시보드 묶음',
        path: '/admin/dashboard',
        actions: ['read'],
        children: [
          { key: 'child', name: '수거함', path: '/admin/bins', actions: ['read'], children: [] },
        ],
      },
    ];
    mockDb.setMenus('super_admin', menus);
    mockDb.signIn(mockSuperAdmin);
    renderApp('/admin/bins');

    const nav = await screen.findByRole('navigation', { name: '주 메뉴' });
    const links = within(nav).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['대시보드 묶음', '수거함']);
  });

  it('현재 경로 링크에만 aria-current="page"가 있다', async () => {
    mockDb.signIn(mockSuperAdmin);
    renderApp('/admin/members');

    const nav = await screen.findByRole('navigation', { name: '주 메뉴' });
    const current = within(nav).getAllByRole('link').filter((link) => link.hasAttribute('aria-current'));
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveTextContent('회원 관리');
    expect(current[0]).toHaveAttribute('aria-current', 'page');
  });

  it('하위 경로(/me/password)에서는 상위 경로 링크(/me)를 현재 페이지로 표시하지 않는다', async () => {
    mockDb.signIn(mockUser);
    renderApp('/me/password');

    const nav = await screen.findByRole('navigation', { name: '주 메뉴' });
    expect(within(nav).getByRole('link', { name: '비밀번호 변경' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(nav).getByRole('link', { name: '내 정보' })).not.toHaveAttribute('aria-current');
    const renderedNames = Array.from(
      nav.querySelectorAll('.sidebar__group, .sidebar__link'),
      (element) => element.textContent,
    );
    expect(renderedNames).toEqual(flattenNames(userMenus));
  });
});
