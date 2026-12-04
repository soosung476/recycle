/**
 * 회원 이력 목 시드(S5). 개발·테스트 전용이며 프로덕션 번들에는 들어가지 않는다.
 * - 시드 계정마다 생성 이력이 1건 있다: 최고관리자는 `create_super_admin`(작업자 없음),
 *   직접 가입은 `signup`(작업자 본인), 관리자 등록은 `admin_create`(작업자 mock-superadmin).
 * - 이력 페이지 이동을 시험할 회원(mock-member03)은 이력이 12건이다.
 * - 이메일·휴대전화·비밀번호 값은 남기지 않는다(바뀐 항목 이름만).
 */
import type { MemberHistoryAction, Role } from '../api/types';
import {
  mockAccounts,
  mockAdmin,
  mockMember,
  mockMidAdmin,
  mockSuperAdmin,
  mockTempUser,
  mockUser,
  MOCK_INACTIVE_MEMBER_NUMBERS,
  MOCK_LONG_HISTORY_MEMBER_NUMBER,
  type MockAccount,
} from './fixtures';

export interface MockHistorySeed {
  member_id: string;
  action: MemberHistoryAction;
  changed_fields?: string[];
  previous_role?: Role | null;
  new_role?: Role | null;
  added_zone_ids?: string[];
  removed_zone_ids?: string[];
  /** 작업자 계정 id. 콘솔 시드는 null */
  actor_id: string | null;
  /** KST `YYYY-MM-DD HH:mm:ss` */
  changed_at: string;
}

function creationSeed(account: MockAccount): MockHistorySeed {
  const base = { member_id: account.user.id, changed_at: account.profile.created_at };
  if (account.user.role === 'super_admin') {
    return { ...base, action: 'create_super_admin', actor_id: null };
  }
  if (account.profile.registered_via === 'self') {
    return { ...base, action: 'signup', actor_id: account.user.id };
  }
  return { ...base, action: 'admin_create', actor_id: mockSuperAdmin.user.id };
}

const longHistoryMember = mockMember(MOCK_LONG_HISTORY_MEMBER_NUMBER).user.id;

/** mock-member03: 생성 이력 뒤로 11건(모두 2026-11 안) */
const longHistoryEntries: Omit<MockHistorySeed, 'member_id'>[] = [
  { action: 'update_profile', changed_fields: ['phone'], actor_id: longHistoryMember, changed_at: '2026-11-04 09:00:00' },
  { action: 'change_password', changed_fields: ['password'], actor_id: longHistoryMember, changed_at: '2026-11-06 09:00:00' },
  { action: 'admin_update_profile', changed_fields: ['display_name'], actor_id: mockSuperAdmin.user.id, changed_at: '2026-11-08 09:00:00' },
  {
    action: 'assign_zones',
    changed_fields: ['zones'],
    added_zone_ids: ['PZ003', 'PZ004'],
    actor_id: mockSuperAdmin.user.id,
    changed_at: '2026-11-10 09:00:00',
  },
  { action: 'deactivate', changed_fields: ['status'], actor_id: mockMidAdmin.user.id, changed_at: '2026-11-12 09:00:00' },
  { action: 'activate', changed_fields: ['status'], actor_id: mockMidAdmin.user.id, changed_at: '2026-11-14 09:00:00' },
  {
    action: 'assign_zones',
    changed_fields: ['zones'],
    added_zone_ids: ['PZ006'],
    removed_zone_ids: ['PZ004'],
    actor_id: mockAdmin.user.id,
    changed_at: '2026-11-16 09:00:00',
  },
  { action: 'issue_temporary_password', changed_fields: ['password'], actor_id: mockAdmin.user.id, changed_at: '2026-11-18 09:00:00' },
  { action: 'change_temporary_password', changed_fields: ['password'], actor_id: longHistoryMember, changed_at: '2026-11-18 10:00:00' },
  { action: 'admin_update_profile', changed_fields: ['email', 'phone'], actor_id: mockSuperAdmin.user.id, changed_at: '2026-11-20 09:00:00' },
  {
    action: 'assign_zones',
    changed_fields: ['zones'],
    removed_zone_ids: ['PZ003', 'PZ006'],
    actor_id: mockSuperAdmin.user.id,
    changed_at: '2026-11-22 09:00:00',
  },
];
const longHistorySeeds: MockHistorySeed[] = longHistoryEntries.map((seed) => ({
  ...seed,
  member_id: longHistoryMember,
}));

/** 시드 상태와 맞춘 그 밖의 이력(역할 변경·임시 비밀번호·담당 구역·비활성화) */
const otherSeeds: MockHistorySeed[] = [
  {
    member_id: mockAdmin.user.id,
    action: 'change_role',
    changed_fields: ['role'],
    previous_role: 'user',
    new_role: 'admin',
    actor_id: mockSuperAdmin.user.id,
    changed_at: '2026-12-01 09:35:00',
  },
  {
    member_id: mockMidAdmin.user.id,
    action: 'change_role',
    changed_fields: ['role'],
    previous_role: 'user',
    new_role: 'mid_admin',
    actor_id: mockSuperAdmin.user.id,
    changed_at: '2026-12-01 09:15:00',
  },
  {
    member_id: mockUser.user.id,
    action: 'assign_zones',
    changed_fields: ['zones'],
    added_zone_ids: ['PZ001', 'PZ002', 'PZ005'],
    actor_id: mockSuperAdmin.user.id,
    changed_at: '2026-12-02 11:00:00',
  },
  {
    member_id: mockTempUser.user.id,
    action: 'issue_temporary_password',
    changed_fields: ['password'],
    actor_id: mockSuperAdmin.user.id,
    changed_at: '2026-12-02 11:30:00',
  },
  ...MOCK_INACTIVE_MEMBER_NUMBERS.map(
    (number, index): MockHistorySeed => ({
      member_id: mockMember(number).user.id,
      action: 'deactivate',
      changed_fields: ['status'],
      actor_id: index === 0 ? mockSuperAdmin.user.id : mockMidAdmin.user.id,
      changed_at: `2026-11-2${8 + index} 10:00:00`,
    }),
  ),
];

/** 처음 이력(등록 순). 목 서버가 복사해 쓰고 reset()으로 되돌린다. */
export const mockHistorySeeds: readonly MockHistorySeed[] = [
  ...mockAccounts.map(creationSeed),
  ...longHistorySeeds,
  ...otherSeeds,
];
