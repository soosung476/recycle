/**
 * MSW 목 픽스처. 계정 값은 개발·테스트 전용이며 실제 비밀값이 아니다.
 * 목 서버(db.ts)는 이 값을 복사해 메모리에서 바꾸므로 픽스처 객체 자체는 바뀌지 않는다.
 */
import {
  isAdminRole,
  type AccountStatus,
  type AdminRole,
  type AuthUser,
  type MenuAction,
  type MenuNode,
  type RegisteredVia,
  type Role,
} from '../api/types';

export interface MockAccountProfile {
  email: string;
  phone: string | null;
  status: AccountStatus;
  /** KST `YYYY-MM-DD HH:mm:ss` */
  created_at: string;
  registered_via: RegisteredVia;
  /** 마지막 변경 시각(KST). 없으면 가입일과 같다. */
  updated_at?: string;
  /** 지금 로그인 잠금(연속 실패) 상태인지. 없으면 false */
  locked?: boolean;
  /** 소프트 삭제 시각(KST, E2·K5). 없거나 null이면 삭제되지 않은 계정 */
  deleted_at?: string | null;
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

/** 중간관리자(역할별 기본 권한 확인용, S4) */
export const mockMidAdmin: MockAccount = {
  user: {
    id: 'mock-user-0006',
    login_id: 'mock-midadmin',
    display_name: '목업 중간관리자',
    role: 'mid_admin',
    must_change_password: false,
  },
  password: 'mock-midadmin-pass',
  profile: {
    email: 'midadmin@mock.example',
    phone: null,
    status: 'active',
    created_at: '2026-12-01 09:10:00',
    registered_via: 'admin',
  },
};

/** 회원 목록 페이지 이동 시험용 사용자 회원(S5)의 비밀번호 */
export const MOCK_MEMBER_PASSWORD = 'mock-member-pass';
export const MOCK_MEMBER_COUNT = 20;

/** 가입일(KST). 2026-11에 흩어 두고, 19·20번은 같은 시각이다(같으면 아이디 오름차순 확인용). */
const MEMBER_CREATED_AT: readonly string[] = [
  '2026-11-01 10:00:00',
  '2026-11-02 11:20:00',
  '2026-11-03 09:40:00',
  '2026-11-05 14:00:00',
  '2026-11-06 10:30:00',
  '2026-11-08 16:10:00',
  '2026-11-09 09:00:00',
  '2026-11-11 13:30:00',
  '2026-11-12 10:00:00',
  '2026-11-14 15:00:00',
  '2026-11-15 09:20:00',
  '2026-11-17 11:00:00',
  '2026-11-18 17:45:00',
  '2026-11-20 10:10:00',
  '2026-11-21 08:30:00',
  '2026-11-23 12:00:00',
  '2026-11-24 09:50:00',
  '2026-11-26 15:30:00',
  '2026-11-30 09:00:00',
  '2026-11-30 09:00:00',
];

/** 비활성 회원 번호 */
export const MOCK_INACTIVE_MEMBER_NUMBERS: readonly number[] = [4, 13];
/** 로그인 잠금 상태 회원 번호 */
export const MOCK_LOCKED_MEMBER_NUMBER = 5;
/** 휴대전화가 10자리인 회원 번호 */
export const MOCK_TEN_DIGIT_PHONE_MEMBER_NUMBER = 7;
/** 이력이 11건 이상인 회원 번호(이력 페이지 이동 시험용) */
export const MOCK_LONG_HISTORY_MEMBER_NUMBER = 3;

function memberPhone(number: number): string | null {
  if (number === MOCK_TEN_DIGIT_PHONE_MEMBER_NUMBER) return '0311234567';
  return number % 2 === 1 ? `0109000${String(number).padStart(4, '0')}` : null;
}

/** 번호(1~20) → `mock-memberNN` 사용자. 홀수는 직접 가입, 짝수는 관리자 등록이다. */
function memberSeed(number: number): MockAccount {
  const nn = String(number).padStart(2, '0');
  return {
    user: {
      id: `mock-user-${String(100 + number).padStart(4, '0')}`,
      login_id: `mock-member${nn}`,
      display_name: `목업 회원 ${nn}`,
      role: 'user',
      must_change_password: false,
    },
    password: MOCK_MEMBER_PASSWORD,
    profile: {
      email: `member${nn}@mock.example`,
      phone: memberPhone(number),
      status: MOCK_INACTIVE_MEMBER_NUMBERS.includes(number) ? 'inactive' : 'active',
      created_at: MEMBER_CREATED_AT[number - 1],
      registered_via: number % 2 === 1 ? 'self' : 'admin',
      locked: number === MOCK_LOCKED_MEMBER_NUMBER,
    },
  };
}

/** 페이지 이동 시험용 사용자 회원 20명(`mock-member01`~`mock-member20`, S5) */
export const mockMembers: readonly MockAccount[] = Array.from({ length: MOCK_MEMBER_COUNT }, (_unused, index) =>
  memberSeed(index + 1),
);

/** 번호(1~20)의 시험용 회원 */
export function mockMember(number: number): MockAccount {
  const member = mockMembers[number - 1];
  if (!member) throw new Error(`없는 목 회원 번호입니다: ${number}`);
  return member;
}

export const mockAccounts: readonly MockAccount[] = [
  mockSuperAdmin,
  mockUser,
  mockTempUser,
  mockAdmin,
  mockUserWithoutZones,
  mockMidAdmin,
  ...mockMembers,
];

/**
 * 사용자 계정(id)별 처음 담당 구역(K6). 목 서버(db.ts)가 복사해 메모리에서 바꾸고 reset()으로 되돌린다.
 * 목록에 없는 사용자는 담당 구역이 없다. 관리자 역할은 담당 구역과 무관하게 전체를 본다.
 */
export const mockZoneAssignmentSeeds: Readonly<Record<string, readonly string[]>> = {
  [mockUser.user.id]: ['PZ001', 'PZ002', 'PZ005'],
};

function leaf(key: string, name: string, path: string, actions: MenuAction[]): MenuNode {
  return { key, name, path, children: [], actions };
}

/** 상위 메뉴는 path null·actions 빈 배열이다. */
function group(key: string, name: string, children: MenuNode[]): MenuNode {
  return { key, name, path: null, children, actions: [] };
}

/**
 * 관리자 역할별 기능 실행권. 백엔드 ③(f4da7ea) readMe '권한·메뉴'의 기본 권한표와 같다.
 * 표에 없는 메뉴는 세 역할이 같다.
 */
const ADMIN_RESULTS_ACTIONS: Record<AdminRole, MenuAction[]> = {
  super_admin: ['read', 'apply', 'download'],
  mid_admin: ['read', 'apply', 'download'],
  admin: ['read', 'download'],
};

const ADMIN_MEMBERS_ACTIONS: Record<AdminRole, MenuAction[]> = {
  super_admin: ['read', 'create', 'update', 'delete', 'status'],
  mid_admin: ['read', 'create', 'update', 'status'],
  admin: ['read', 'create', 'update', 'status'],
};

/**
 * 관리자 영역 기본 메뉴(백엔드 시드와 같은 key·경로·순서). '내 계정' 하위는 고정 메뉴라 actions가 비어 있다.
 */
export function adminMenusFor(role: AdminRole): MenuNode[] {
  return [
    group('admin_analysis', '분석', [
      leaf('admin_dashboard', '대시보드', '/admin/dashboard', ['read']),
      leaf('admin_bins', '수거함', '/admin/bins', ['read']),
    ]),
    group('admin_operations', '운영', [
      leaf('admin_requests', '조치 요청 관리', '/admin/requests', ['read', 'status']),
      leaf('admin_results', '전처리 결과 관리', '/admin/results', ADMIN_RESULTS_ACTIONS[role]),
      leaf('admin_raw_data', '별도 데이터 관리', '/admin/raw-data', ['read']),
    ]),
    group('admin_system', '시스템', [
      leaf('admin_members', '회원 관리', '/admin/members', ADMIN_MEMBERS_ACTIONS[role]),
      leaf('admin_permissions', '권한·메뉴 관리', '/admin/permissions', ['read', 'update']),
    ]),
    group('admin_account', '내 계정', [
      leaf('admin_my_profile', '내 정보', '/admin/me', []),
      leaf('admin_my_password', '비밀번호 변경', '/admin/me/password', []),
    ]),
  ];
}

/** 최고관리자 기본 메뉴 */
export const adminMenus: MenuNode[] = adminMenusFor('super_admin');

/** 사용자 영역 기본 메뉴. 수거함의 create는 점검 요청 등록이다. */
export const userMenus: MenuNode[] = [
  group('user_analysis', '분석', [
    leaf('dashboard', '대시보드', '/dashboard', ['read']),
    leaf('bins', '수거함', '/bins', ['read', 'create']),
  ]),
  group('user_account', '내 계정', [
    leaf('my_profile', '내 정보', '/me', []),
    leaf('my_password', '비밀번호 변경', '/me/password', []),
  ]),
];

export function defaultMenusFor(role: Role): MenuNode[] {
  return isAdminRole(role) ? adminMenusFor(role) : userMenus;
}
