/**
 * 권한·메뉴 관리 화면 테스트 도우미(S6-2). 기대값은 화면·목 모듈의 계산 함수를 쓰지 않고 테스트가 따로 적는다.
 */
import { configure, screen, waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';
import type { MenuNode, Role } from '../api/types';
import { mockDb } from '../mocks/db';
import type { MockAccount } from '../mocks/fixtures';
import { menuSettingsCallKey, permissionsCallKey, type PermissionCallName } from '../mocks/handlers';
import { visibleText } from './bins';
import { FIRST_LOAD_TIMEOUT_MS } from './dashboard';
import { renderApp } from './renderApp';

export const PERMISSIONS_ASYNC_TIMEOUT_MS = 4000;
export const LONG_TEST_TIMEOUT_MS = 30_000;

export function relaxPermissionsAsyncTimeout(): void {
  configure({ asyncUtilTimeout: PERMISSIONS_ASYNC_TIMEOUT_MS });
}

export const ROLE_TEXT: Record<Role, string> = {
  super_admin: '최고관리자',
  mid_admin: '중간관리자',
  admin: '일반 관리자',
  user: '사용자',
};

/** 로그인한 상태로 권한·메뉴 관리 화면을 열고 탭 목록(지연 로딩한 화면 코드)이 보일 때까지 기다린다. */
export async function openPermissions(account: MockAccount, search = '') {
  mockDb.signIn(account);
  const app = renderApp(`/admin/permissions${search}`);
  await screen.findByRole('heading', { level: 1, name: '권한·메뉴 관리' }, { timeout: FIRST_LOAD_TIMEOUT_MS });
  await screen.findByRole('tablist', {}, { timeout: FIRST_LOAD_TIMEOUT_MS });
  return app;
}

export function tabNames(): string[] {
  return screen.queryAllByRole('tab').map((tab) => tab.textContent ?? '');
}

export function selectedTab(): string | null {
  return screen.queryAllByRole('tab').find((tab) => tab.getAttribute('aria-selected') === 'true')?.textContent ?? null;
}

export function region(name: string): HTMLElement {
  return screen.getByRole('region', { name });
}

/** 역할별 권한 탭에서 역할을 고르고 권한 표가 나올 때까지 기다린다. */
export async function chooseRole(user: { click: (element: Element) => Promise<void> }, role: Role): Promise<HTMLElement> {
  await user.click(await screen.findByRole('radio', { name: ROLE_TEXT[role] }));
  const card = await screen.findByRole('region', { name: `${ROLE_TEXT[role]} 권한` });
  await waitFor(() => {
    expect(card).toHaveAttribute('aria-busy', 'false');
    expect(within(card).getByRole('table')).toBeInTheDocument();
  });
  return card;
}

/** 표 본문 행(행 머리 + 칸의 글자) */
export function tableRows(container: HTMLElement): string[][] {
  const table = within(container).queryByRole('table');
  if (!table) return [];
  return Array.from(table.querySelectorAll('tbody tr'), (row) =>
    Array.from(row.querySelectorAll('th, td'), (cell) => visibleText(cell).trim()),
  );
}

/** 목록 영역이 응답을 받아 표(또는 빈 안내)를 그릴 때까지 기다린다. */
export async function waitForListShown(name: string): Promise<HTMLElement> {
  const container = await screen.findByRole('region', { name });
  await waitFor(() => {
    expect(container).toHaveAttribute('aria-busy', 'false');
    const shown = within(container).queryByRole('table') ?? within(container).queryByText(/없습니다/);
    expect(shown).not.toBeNull();
  });
  return container;
}

export function permissionBodies(name: PermissionCallName): unknown[] {
  return mockDb.requestBodies(permissionsCallKey(name));
}

export function permissionCalls(name: PermissionCallName): number {
  return mockDb.callCount(permissionsCallKey(name));
}

export function menuUpdateBodies(): unknown[] {
  return mockDb.requestBodies(menuSettingsCallKey('update'));
}

/** 메뉴 트리에서 권한·메뉴 관리 메뉴의 actions를 바꾼다(요청자 실행권 재정의). */
export function withPermissionActions(menus: MenuNode[], actions: MenuNode['actions']): MenuNode[] {
  return menus.map((menu) => ({
    ...menu,
    children: menu.children.map((child) => (child.key === 'admin_permissions' ? { ...child, actions } : child)),
  }));
}

/** 메뉴 트리에서 권한·메뉴 관리 메뉴를 뺀다(내 메뉴에 없음). */
export function withoutPermissionsMenu(menus: MenuNode[]): MenuNode[] {
  return menus.map((menu) => ({
    ...menu,
    children: menu.children.filter((child) => child.key !== 'admin_permissions'),
  }));
}

export function sidebar(): HTMLElement {
  return screen.getByRole('navigation', { name: '주 메뉴' });
}

/** 응답이 더 오지 않을 만큼 기다린다(호출 0회 확인용). */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
