import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { mockDb } from '../../mocks/db';
import { mockSuperAdmin, mockUser } from '../../mocks/fixtures';
import {
  binsCalls,
  overridePermissions,
  relaxBinsAsyncTimeout,
  settle,
  withoutMenuPath,
} from '../../test/bins';
import { renderApp } from '../../test/renderApp';

relaxBinsAsyncTimeout();

describe('수거함 메뉴 접근(AC-11)', () => {
  it.each(['/bins', '/bins/B001'])(
    '수거함 메뉴가 없는 사용자가 %s를 열면 권한 없음 화면이고 수거함 API를 부르지 않는다',
    async (path) => {
      overridePermissions((menus) => withoutMenuPath(menus, '/bins'));
      mockDb.signIn(mockUser);
      const { router } = renderApp(path);

      expect(await screen.findByRole('heading', { name: '권한 없음' })).toBeInTheDocument();
      expect(router.state.location.pathname).toBe(path);
      const nav = screen.getByRole('navigation', { name: '주 메뉴' });
      expect(within(nav).queryByRole('link', { name: '수거함' })).not.toBeInTheDocument();
      await settle();
      expect(binsCalls('user')).toEqual({ filters: 0, list: 0, detail: 0, inspection: 0 });
    },
  );

  it.each(['/admin/bins', '/admin/bins/B001'])(
    '관리자 수거함 메뉴가 없으면 %s도 권한 없음 화면이다',
    async (path) => {
      overridePermissions((menus) => withoutMenuPath(menus, '/admin/bins'));
      mockDb.signIn(mockSuperAdmin);
      renderApp(path);

      expect(await screen.findByRole('heading', { name: '권한 없음' })).toBeInTheDocument();
      await settle();
      expect(binsCalls('admin')).toEqual({ filters: 0, list: 0, detail: 0, inspection: 0 });
    },
  );

  it('수거함 메뉴가 있으면 /bins는 "준비 중"이 아닌 수거함 목록 화면이다', async () => {
    mockDb.signIn(mockUser);
    renderApp('/bins');

    expect(await screen.findByRole('region', { name: '수거함 목록' }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: '수거함' })).toBeInTheDocument();
    expect(screen.queryByText(/준비 중/)).not.toBeInTheDocument();
  });
});
