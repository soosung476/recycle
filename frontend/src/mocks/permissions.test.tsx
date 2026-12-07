import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AUTH_PATHS } from '../api/config';
import { CHART_COLORS } from '../features/dashboard/chartTheme';
import { PASSWORD_CHANGED_MESSAGE } from '../features/account/PasswordChangePage';
import { PROFILE_SAVED_MESSAGE } from '../features/account/MyProfilePage';
import globalCss from '../styles/global.css?raw';
import { renderApp } from '../test/renderApp';
import { mockDb } from './db';
import { mockAdmin, mockMidAdmin, mockSuperAdmin, mockUser, type MockAccount } from './fixtures';
import { apiUrl } from './handlers';

/**
 * 백엔드 ③(f4da7ea) readMe '권한·메뉴'의 메뉴 key·경로·순서·기본 actions.
 * 목 fixtures를 가져다 쓰지 않고 표를 그대로 옮겨 적는다.
 */
type Leaf = [key: string, name: string, path: string, actions: string[]];
type Group = [key: string, name: string, children: Leaf[]];

function tree(groups: Group[]) {
  return groups.map(([key, name, children]) => ({
    key,
    name,
    path: null,
    actions: [],
    children: children.map(([childKey, childName, path, actions]) => ({
      key: childKey,
      name: childName,
      path,
      actions,
      children: [],
    })),
  }));
}

const USER_MENUS = tree([
  [
    'user_analysis',
    '분석',
    [
      ['dashboard', '대시보드', '/dashboard', ['read']],
      ['bins', '수거함', '/bins', ['read', 'create']],
    ],
  ],
  [
    'user_account',
    '내 계정',
    [
      ['my_profile', '내 정보', '/me', []],
      ['my_password', '비밀번호 변경', '/me/password', []],
    ],
  ],
]);

function adminMenus(results: string[], members: string[]) {
  return tree([
    [
      'admin_analysis',
      '분석',
      [
        ['admin_dashboard', '대시보드', '/admin/dashboard', ['read']],
        ['admin_bins', '수거함', '/admin/bins', ['read']],
      ],
    ],
    [
      'admin_operations',
      '운영',
      [
        ['admin_requests', '조치 요청 관리', '/admin/requests', ['read', 'status']],
        ['admin_results', '전처리 결과 관리', '/admin/results', results],
        ['admin_raw_data', '별도 데이터 관리', '/admin/raw-data', ['read']],
      ],
    ],
    [
      'admin_system',
      '시스템',
      [
        ['admin_members', '회원 관리', '/admin/members', members],
        ['admin_permissions', '권한·메뉴 관리', '/admin/permissions', ['read', 'update']],
      ],
    ],
    [
      'admin_account',
      '내 계정',
      [
        ['admin_my_profile', '내 정보', '/admin/me', []],
        ['admin_my_password', '비밀번호 변경', '/admin/me/password', []],
      ],
    ],
  ]);
}

const EXPECTED: [string, MockAccount, ReturnType<typeof tree>][] = [
  [
    'super_admin',
    mockSuperAdmin,
    adminMenus(['read', 'apply', 'download'], ['read', 'create', 'update', 'delete', 'status']),
  ],
  ['mid_admin', mockMidAdmin, adminMenus(['read', 'apply', 'download'], ['read', 'create', 'update', 'status'])],
  ['admin', mockAdmin, adminMenus(['read', 'download'], ['read', 'create', 'update', 'status'])],
  ['user', mockUser, USER_MENUS],
];

describe('목 권한을 백엔드 기본 권한에 맞춤(AC-2)', () => {
  it.each(EXPECTED)('(①) %s의 /api/v1/auth/permissions가 백엔드 표의 key·경로·순서·actions와 같다', async (role, account, expected) => {
    expect(account.user.role).toBe(role);
    mockDb.signIn(account);
    const response = await fetch(apiUrl(AUTH_PATHS.permissions));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { menus: unknown };
    expect(body).toEqual({ menus: expected });
  });

  it('(②) 사용자 "내 계정" actions가 []이어도 내 정보 저장과 비밀번호 변경이 성공한다', async () => {
    mockDb.signIn(mockUser);
    const profile = renderApp('/me');
    const name = await screen.findByLabelText('표시 이름 (필수)');
    await profile.user.clear(name);
    await profile.user.type(name, '바뀐 이름');
    await profile.user.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByText(PROFILE_SAVED_MESSAGE)).toHaveAttribute('role', 'status');
    expect(mockDb.requestBodies('profile:update')).toHaveLength(1);
    profile.unmount();

    const password = renderApp('/me/password');
    await password.user.type(await screen.findByLabelText('현재 비밀번호 (필수)'), mockUser.password);
    await password.user.type(screen.getByLabelText('새 비밀번호 (필수)'), 'changed password 1');
    await password.user.type(screen.getByLabelText('새 비밀번호 확인 (필수)'), 'changed password 1');
    await password.user.click(screen.getByRole('button', { name: '변경' }));
    expect(await screen.findByText(PASSWORD_CHANGED_MESSAGE)).toHaveAttribute('role', 'status');
    expect(mockDb.findAccountByLoginId(mockUser.user.login_id)?.password).toBe('changed password 1');
  });

  it('(②) 관리자 "내 계정" actions가 []이어도 /admin/me 저장과 /admin/me/password 변경이 성공한다', async () => {
    mockDb.signIn(mockAdmin);
    const profile = renderApp('/admin/me');
    const name = await screen.findByLabelText('표시 이름 (필수)');
    await profile.user.clear(name);
    await profile.user.type(name, '바뀐 관리자');
    await profile.user.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByText(PROFILE_SAVED_MESSAGE)).toHaveAttribute('role', 'status');
    profile.unmount();

    const password = renderApp('/admin/me/password');
    await password.user.type(await screen.findByLabelText('현재 비밀번호 (필수)'), mockAdmin.password);
    await password.user.type(screen.getByLabelText('새 비밀번호 (필수)'), 'changed admin pass 1');
    await password.user.type(screen.getByLabelText('새 비밀번호 확인 (필수)'), 'changed admin pass 1');
    await password.user.click(screen.getByRole('button', { name: '변경' }));
    expect(await screen.findByText(PASSWORD_CHANGED_MESSAGE)).toHaveAttribute('role', 'status');
  });

  it('(③) --color-muted가 #60646C(Expo 보조 글자색)이고 차트 축 색이 같은 값이다', () => {
    const muted = /--color-muted:\s*(#[0-9A-Fa-f]{6})\s*;/.exec(globalCss)?.[1];
    expect(muted?.toUpperCase()).toBe('#60646C');
    expect(CHART_COLORS.axis.toUpperCase()).toBe('#60646C');
    // 미확인 상태 배지는 보조색이다.
    expect(globalCss).toMatch(/\.status-badge--unknown\s*\{[^}]*color:\s*var\(--color-muted\)/);
  });
});
