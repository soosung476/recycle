/**
 * MSW 목 픽스처. 계정 값은 개발·테스트 전용이며 실제 비밀값이 아니다.
 * 메뉴 구성은 S2 전 와이어프레임 검토에서 바뀔 수 있다.
 */
import type { AuthUser, MenuNode, Role } from '../api/types';

export interface MockAccount {
  user: AuthUser;
  password: string;
}

export const mockSuperAdmin: MockAccount = {
  user: {
    id: 'mock-user-0001',
    login_id: 'mock-superadmin',
    display_name: '목업 최고관리자',
    role: 'super_admin',
    must_change_password: false,
  },
  password: 'mock-admin-pass',
};

export const mockUser: MockAccount = {
  user: {
    id: 'mock-user-0002',
    login_id: 'mock-user01',
    display_name: '목업 사용자',
    role: 'user',
    must_change_password: false,
  },
  password: 'mock-user-pass',
};

export const mockAccounts: readonly MockAccount[] = [mockSuperAdmin, mockUser];

const ALL_ACTIONS: MenuNode['actions'] = [
  'read',
  'create',
  'update',
  'delete',
  'download',
  'apply',
  'status',
];

function leaf(key: string, name: string, path: string, actions: MenuNode['actions']): MenuNode {
  return { key, name, path, children: [], actions };
}

function group(key: string, name: string, children: MenuNode[]): MenuNode {
  return { key, name, path: null, children, actions: [] };
}

export const adminMenus: MenuNode[] = [
  group('admin-analysis', '분석', [
    leaf('admin-dashboard', '대시보드', '/admin/dashboard', ['read']),
    leaf('admin-bins', '수거함', '/admin/bins', ['read', 'download']),
  ]),
  group('admin-operations', '운영', [
    leaf('admin-requests', '조치 요청 관리', '/admin/requests', ['read', 'update', 'status']),
    leaf('admin-results', '전처리 결과 관리', '/admin/results', ['read', 'create', 'apply']),
    leaf('admin-raw-data', '별도 데이터 관리', '/admin/raw-data', ['read', 'download']),
  ]),
  group('admin-system', '시스템', [
    leaf('admin-members', '회원 관리', '/admin/members', ALL_ACTIONS),
    leaf('admin-permissions', '권한·메뉴 관리', '/admin/permissions', ['read', 'update']),
  ]),
];

export const userMenus: MenuNode[] = [
  group('user-analysis', '분석', [
    leaf('user-dashboard', '대시보드', '/dashboard', ['read']),
    leaf('user-bins', '수거함', '/bins', ['read', 'create']),
  ]),
  group('user-account', '내 계정', [
    leaf('user-me', '내 정보', '/me', ['read', 'update']),
    leaf('user-password', '비밀번호 변경', '/me/password', ['update']),
  ]),
];

export function defaultMenusFor(role: Role): MenuNode[] {
  return role === 'user' ? userMenus : adminMenus;
}
