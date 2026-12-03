/**
 * MSW 목 픽스처. 계정 값은 개발·테스트 전용이며 실제 비밀값이 아니다.
 * 목 서버(db.ts)는 이 값을 복사해 메모리에서 바꾸므로 픽스처 객체 자체는 바뀌지 않는다.
 */
import type { AccountStatus, AuthUser, MenuNode, RegisteredVia, Role } from '../api/types';

export interface MockAccountProfile {
  email: string;
  phone: string | null;
  status: AccountStatus;
  /** KST `YYYY-MM-DD HH:mm:ss` */
  created_at: string;
  registered_via: RegisteredVia;
}

export interface MockAccount {
  user: AuthUser;
  password: string;
  profile: MockAccountProfile;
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
  profile: {
    email: 'superadmin@mock.example',
    phone: null,
    status: 'active',
    created_at: '2026-12-01 09:00:00',
    registered_via: 'admin',
  },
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
  profile: {
    email: 'user01@mock.example',
    phone: '01012345678',
    status: 'active',
    created_at: '2026-12-02 10:30:00',
    registered_via: 'self',
  },
};

/** 관리자가 임시 비밀번호를 발급한 사용자(must_change_password, A15) */
export const mockTempUser: MockAccount = {
  user: {
    id: 'mock-user-0003',
    login_id: 'mock-temp01',
    display_name: '목업 임시 비밀번호 사용자',
    role: 'user',
    must_change_password: true,
  },
  password: 'mock-temp-pass',
  profile: {
    email: 'temp01@mock.example',
    phone: null,
    status: 'active',
    created_at: '2026-12-02 11:00:00',
    registered_via: 'admin',
  },
};

/** 일반 관리자 */
export const mockAdmin: MockAccount = {
  user: {
    id: 'mock-user-0004',
    login_id: 'mock-admin01',
    display_name: '목업 일반 관리자',
    role: 'admin',
    must_change_password: false,
  },
  password: 'mock-admin01-pass',
  profile: {
    email: 'admin01@mock.example',
    phone: '0212345678',
    status: 'active',
    created_at: '2026-12-01 09:30:00',
    registered_via: 'admin',
  },
};

/** 담당 구역이 없는 사용자(대시보드 K6 안내 확인용, S3) */
export const mockUserWithoutZones: MockAccount = {
  user: {
    id: 'mock-user-0005',
    login_id: 'mock-user02',
    display_name: '목업 담당 구역 없는 사용자',
    role: 'user',
    must_change_password: false,
  },
  password: 'mock-user02-pass',
  profile: {
    email: 'user02@mock.example',
    phone: null,
    status: 'active',
    created_at: '2026-12-03 09:00:00',
    registered_via: 'self',
  },
};

export const mockAccounts: readonly MockAccount[] = [
  mockSuperAdmin,
  mockUser,
  mockTempUser,
  mockAdmin,
  mockUserWithoutZones,
];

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
  group('admin-account', '내 계정', [
    leaf('admin-me', '내 정보', '/admin/me', ['read', 'update']),
    leaf('admin-password', '비밀번호 변경', '/admin/me/password', ['update']),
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
