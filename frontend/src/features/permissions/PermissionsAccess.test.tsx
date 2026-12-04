import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { mockDb } from '../../mocks/db';
import { mockAdmin, mockMidAdmin, mockSuperAdmin } from '../../mocks/fixtures';
import { mockPermissions } from '../../mocks/permissionsData';
import { FIRST_LOAD_TIMEOUT_MS } from '../../test/dashboard';
import {
  LONG_TEST_TIMEOUT_MS,
  menuUpdateBodies,
  openPermissions,
  region,
  relaxPermissionsAsyncTimeout,
  selectedTab,
  settle,
  sidebar,
  tabNames,
  withoutPermissionsMenu,
} from '../../test/permissions';
import { renderApp } from '../../test/renderApp';

relaxPermissionsAsyncTimeout();

const ALL_TABS = ['역할별 권한', '위임', '권한 이력', '메뉴 설정'];
const LOCKOUT =
  '끄면 사이드바와 권한·메뉴 관리 화면에서 사라집니다. 다시 켜려면 주소창에 /admin/permissions?tab=menus를 여세요.';

describe('화면 골격·탭(AC-1)', () => {
  it('최고관리자는 탭 4개, 처음에는 역할별 권한 탭이 선택되어 있고 tabpanel과 연결된다', async () => {
    await openPermissions(mockSuperAdmin);
    expect(tabNames()).toEqual(ALL_TABS);
    expect(selectedTab()).toBe('역할별 권한');
    const panel = screen.getByRole('tabpanel');
    const tab = screen.getByRole('tab', { name: '역할별 권한' });
    expect(panel).toHaveAttribute('aria-labelledby', tab.id);
    expect(tab).toHaveAttribute('aria-controls', panel.id);
    // 그려지지 않은 tabpanel을 가리키지 않는다: 선택되지 않은 탭에는 aria-controls가 없다.
    for (const other of screen.getAllByRole('tab').filter((item) => item !== tab)) {
      expect(other).not.toHaveAttribute('aria-controls');
    }
  });

  it.each([
    ['중간관리자', mockMidAdmin],
    ['일반 관리자', mockAdmin],
  ])('%s는 탭 3개(메뉴 설정 없음)이고 ?tab=menus로 열면 역할별 권한 탭이다', async (_name, account) => {
    await openPermissions(account, '?tab=menus');
    expect(tabNames()).toEqual(ALL_TABS.slice(0, 3));
    expect(selectedTab()).toBe('역할별 권한');
  });

  it('?tab=history로 열면 권한 이력 탭이 선택되고, 탭을 바꾸면 URL tab이 바뀐다. 좌우 화살표로도 옮긴다', async () => {
    const { user, router } = await openPermissions(mockSuperAdmin, '?tab=history');
    expect(selectedTab()).toBe('권한 이력');
    expect(await screen.findByRole('region', { name: '권한 이력 목록' })).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: '위임' }));
    expect(selectedTab()).toBe('위임');
    expect(new URLSearchParams(router.state.location.search).get('tab')).toBe('delegations');

    screen.getByRole('tab', { name: '위임' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(selectedTab()).toBe('권한 이력');
    expect(screen.getByRole('tab', { name: '권한 이력' })).toHaveFocus();
    expect(new URLSearchParams(router.state.location.search).get('tab')).toBe('history');
    await user.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(selectedTab()).toBe('역할별 권한');
    expect(new URLSearchParams(router.state.location.search).get('tab')).toBe('roles');
  });

  it('모르는 tab 값은 역할별 권한 탭이다', async () => {
    await openPermissions(mockSuperAdmin, '?tab=unknown');
    expect(selectedTab()).toBe('역할별 권한');
  });

  it('권한·메뉴 관리 메뉴가 없는 일반 관리자는 403 화면이다', async () => {
    mockDb.setMenus('admin', withoutPermissionsMenu(mockDb.menusFor('admin')));
    mockDb.signIn(mockAdmin);
    renderApp('/admin/permissions');
    expect(await screen.findByRole('heading', { level: 1, name: '권한 없음' }, { timeout: FIRST_LOAD_TIMEOUT_MS })).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  });
});

describe('최고관리자 잠김 방지(AC-2)', () => {
  it(
    '권한·메뉴 관리 메뉴가 꺼진 최고관리자는 ?tab=menus로 메뉴 설정 탭만 보고, 다시 켜 저장하면 다른 탭이 돌아온다',
    async () => {
      mockPermissions.updateMenu('admin_permissions', { is_active: false });
      const { user } = await openPermissions(mockSuperAdmin, '?tab=menus');
      expect(tabNames()).toEqual(['메뉴 설정']);
      expect(within(sidebar()).queryByRole('link', { name: '권한·메뉴 관리' })).not.toBeInTheDocument();

      const adminArea = await screen.findByRole('region', { name: '관리자 영역' });
      const checkbox = within(adminArea).getByRole('checkbox', { name: '권한·메뉴 관리 활성' });
      expect(checkbox).not.toBeChecked();
      await user.click(checkbox);
      await user.click(within(adminArea).getByRole('button', { name: '권한·메뉴 관리 저장' }));
      await waitFor(() => expect(menuUpdateBodies()).toEqual([{ is_active: true }]));
      await waitFor(() => expect(tabNames()).toEqual(ALL_TABS));
      expect(selectedTab()).toBe('메뉴 설정');
      expect(within(sidebar()).getByRole('link', { name: '권한·메뉴 관리' })).toBeInTheDocument();
    },
    LONG_TEST_TIMEOUT_MS,
  );

  it('상위 시스템 메뉴가 꺼진 최고관리자도 ?tab=menus는 열리고, 탭 없이 열면 403이다', async () => {
    mockPermissions.updateMenu('admin_system', { is_active: false });
    const { unmount } = await openPermissions(mockSuperAdmin, '?tab=menus');
    expect(tabNames()).toEqual(['메뉴 설정']);
    expect(screen.getByText(/메뉴 설정만 보입니다/)).toBeInTheDocument();
    unmount();

    mockDb.signIn(mockSuperAdmin);
    renderApp('/admin/permissions?tab=roles');
    expect(await screen.findByRole('heading', { level: 1, name: '권한 없음' }, { timeout: FIRST_LOAD_TIMEOUT_MS })).toBeInTheDocument();
  });

  it('같은 상태(메뉴 꺼짐)의 일반 관리자는 ?tab=menus도 403 화면이다', async () => {
    mockPermissions.updateMenu('admin_permissions', { is_active: false });
    mockDb.signIn(mockAdmin);
    renderApp('/admin/permissions?tab=menus');
    expect(await screen.findByRole('heading', { level: 1, name: '권한 없음' }, { timeout: FIRST_LOAD_TIMEOUT_MS })).toBeInTheDocument();
  });

  it.each([
    ['권한·메뉴 관리', 'admin_permissions'],
    ['시스템', 'admin_system'],
  ])(
    '%s 활성을 끄고 저장하면 화면 안 확인 단계(재진입 주소 안내)가 먼저 나오고, 확인해야 PATCH가 나간다',
    async (name, key) => {
      const { user } = await openPermissions(mockSuperAdmin, '?tab=menus');
      const adminArea = await screen.findByRole('region', { name: '관리자 영역' });
      await user.click(within(adminArea).getByRole('checkbox', { name: `${name} 활성` }));
      await user.click(within(adminArea).getByRole('button', { name: `${name} 저장` }));

      const confirm = await screen.findByRole('group', { name: `${name} 비활성화 확인` });
      expect(confirm).toHaveTextContent(LOCKOUT);
      await settle();
      expect(menuUpdateBodies()).toEqual([]);
      expect(mockPermissions.menu(key)?.is_active).toBe(true);

      // 취소하면 보내지 않는다.
      await user.click(within(confirm).getByRole('button', { name: '취소' }));
      expect(screen.queryByRole('group', { name: `${name} 비활성화 확인` })).not.toBeInTheDocument();
      expect(menuUpdateBodies()).toEqual([]);

      await user.click(within(adminArea).getByRole('button', { name: `${name} 저장` }));
      await user.click(
        within(await screen.findByRole('group', { name: `${name} 비활성화 확인` })).getByRole('button', {
          name: '비활성으로 저장',
        }),
      );
      await waitFor(() => expect(menuUpdateBodies()).toEqual([{ is_active: false }]));
      // 메뉴 설정 탭만 남고 사이드바에서 사라진다.
      await waitFor(() => expect(tabNames()).toEqual(['메뉴 설정']));
      expect(within(sidebar()).queryByRole('link', { name: '권한·메뉴 관리' })).not.toBeInTheDocument();
      expect(region('관리자 영역')).toBeInTheDocument();
    },
    LONG_TEST_TIMEOUT_MS,
  );
});
