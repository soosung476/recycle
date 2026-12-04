import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { MemberHistoryItem } from '../../api/types';
import {
  mockAccounts,
  mockMember,
  mockSuperAdmin,
  MOCK_LONG_HISTORY_MEMBER_NUMBER,
  type MockAccount,
} from '../../mocks/fixtures';
import { mockHistorySeeds } from '../../mocks/memberHistoryData';
import {
  card,
  dash,
  historyRows,
  memberBodies,
  openMemberDetail,
  relaxMembersAsyncTimeout,
  ROLE_TEXT,
  waitForHistoryLoaded,
  zoneDisplayName,
} from '../../test/members';
import { historyActorLabel, historyDetail } from './memberHistoryFormat';
import { MEMBER_ACTION_LABELS, MEMBER_FIELD_LABELS } from './memberLabels';

relaxMembersAsyncTimeout();

/** notes '라벨'의 작업 종류 13개 */
const ACTION_TEXT: Record<string, string> = {
  signup: '직접 가입',
  create_super_admin: '최고관리자 생성',
  update_profile: '내 정보 수정',
  change_password: '비밀번호 변경',
  change_temporary_password: '임시 비밀번호 변경',
  admin_create: '관리자 등록',
  admin_update_profile: '관리자 정보 수정',
  activate: '활성화',
  deactivate: '비활성화',
  change_role: '역할 변경',
  delete: '삭제',
  issue_temporary_password: '임시 비밀번호 발급',
  assign_zones: '담당 구역 배정',
};

/** notes '라벨'의 바뀐 항목 7개 */
const FIELD_TEXT: Record<string, string> = {
  display_name: '표시 이름',
  email: '이메일',
  phone: '휴대전화',
  status: '상태',
  role: '역할',
  password: '비밀번호',
  zones: '담당 구역',
};

/** 시드 이력 → 표 한 행(시각·작업·내용·작업자), 최신순 */
function expectedHistoryRows(account: MockAccount): string[][] {
  return mockHistorySeeds
    .filter((seed) => seed.member_id === account.user.id)
    .slice()
    .sort((a, b) => (a.changed_at < b.changed_at ? 1 : a.changed_at > b.changed_at ? -1 : 0))
    .map((seed) => {
      let detail: string;
      if (seed.action === 'change_role' && seed.previous_role && seed.new_role) {
        detail = `역할: ${ROLE_TEXT[seed.previous_role]} → ${ROLE_TEXT[seed.new_role]}`;
      } else if ((seed.added_zone_ids?.length ?? 0) + (seed.removed_zone_ids?.length ?? 0) > 0) {
        const parts: string[] = [];
        if (seed.added_zone_ids?.length) parts.push(`추가: ${seed.added_zone_ids.map(zoneDisplayName).join(', ')}`);
        if (seed.removed_zone_ids?.length) parts.push(`해제: ${seed.removed_zone_ids.map(zoneDisplayName).join(', ')}`);
        detail = parts.join(' / ');
      } else if (seed.changed_fields?.length) {
        detail = seed.changed_fields.map((field) => FIELD_TEXT[field]).join(', ');
      } else {
        detail = dash;
      }
      const actor = mockAccounts.find((item) => item.user.id === seed.actor_id);
      return [
        seed.changed_at,
        ACTION_TEXT[seed.action],
        detail,
        actor ? `${actor.user.display_name}(${actor.user.login_id})` : '시스템',
      ];
    });
}

describe('이력 라벨(AC-11 ①)', () => {
  it('작업 종류 13개와 바뀐 항목 7개의 라벨이 notes와 같다', () => {
    expect(MEMBER_ACTION_LABELS).toEqual(ACTION_TEXT);
    expect(Object.keys(MEMBER_ACTION_LABELS)).toHaveLength(13);
    expect(MEMBER_FIELD_LABELS).toEqual(FIELD_TEXT);
    expect(Object.keys(MEMBER_FIELD_LABELS)).toHaveLength(7);
  });

  const base: MemberHistoryItem = {
    id: 'h-1',
    action: 'admin_update_profile',
    changed_fields: ['display_name', 'phone'],
    previous_role: null,
    new_role: null,
    added_zone_ids: [],
    removed_zone_ids: [],
    changed_by_login_id: 'mock-admin01',
    changed_by_display_name: '목업 일반 관리자',
    changed_at: '2026-12-01 10:00:00',
  };
  const names = new Map([
    ['PZ001', '금촌2동 행정복지센터'],
    ['PZ002', '운정1동 행정복지센터 · PZ002'],
  ]);

  it('내용: 바뀐 항목 라벨, 역할 변경은 이전 → 새 역할, 담당 구역은 추가·해제 표시명, 없으면 —', () => {
    expect(historyDetail(base, names)).toBe('표시 이름, 휴대전화');
    expect(
      historyDetail({ ...base, action: 'change_role', changed_fields: ['role'], previous_role: 'user', new_role: 'mid_admin' }, names),
    ).toBe('역할: 사용자 → 중간관리자');
    expect(
      historyDetail(
        { ...base, action: 'assign_zones', changed_fields: ['zones'], added_zone_ids: ['PZ002'], removed_zone_ids: ['PZ001', 'PZ099'] },
        names,
      ),
    ).toBe('추가: 운정1동 행정복지센터 · PZ002 / 해제: 금촌2동 행정복지센터, PZ099');
    expect(historyDetail({ ...base, action: 'delete', changed_fields: [] }, names)).toBe('—');
    // 계약 밖 항목 이름은 그대로 보인다.
    expect(historyDetail({ ...base, changed_fields: ['nickname'] }, names)).toBe('nickname');
  });

  it('작업자는 표시 이름(아이디), 없으면 시스템이다', () => {
    expect(historyActorLabel(base)).toBe('목업 일반 관리자(mock-admin01)');
    expect(historyActorLabel({ changed_by_login_id: null, changed_by_display_name: null })).toBe('시스템');
  });
});

describe('이력 카드(AC-11 ②③)', () => {
  it('최신순으로 시각·작업·내용·작업자를 보이고, 11건 이상이면 다음으로 2쪽(page 2, size 10)을 본다', async () => {
    const target = mockMember(MOCK_LONG_HISTORY_MEMBER_NUMBER);
    const expected = expectedHistoryRows(target);
    expect(expected.length).toBeGreaterThan(10);
    const { user } = await openMemberDetail(mockSuperAdmin, target);
    await waitForHistoryLoaded();

    const history = card('변경 이력');
    expect(within(history).getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      '시각',
      '작업',
      '내용',
      '작업자',
    ]);
    await waitFor(() => expect(historyRows()).toEqual(expected.slice(0, 10)));
    expect(memberBodies('history')[0]).toEqual({ page: 1, size: 10 });
    expect(within(history).getByText(`총 ${expected.length}건 중 1–10`)).toBeInTheDocument();

    await user.click(within(history).getByRole('button', { name: '다음' }));
    await waitFor(() => expect(memberBodies('history').at(-1)).toEqual({ page: 2, size: 10 }));
    await waitFor(() => expect(historyRows()).toEqual(expected.slice(10)));
    expect(within(history).getByText(`총 ${expected.length}건 중 11–${expected.length}`)).toBeInTheDocument();
    expect(within(history).getByRole('button', { name: '다음' })).toBeDisabled();

    await user.click(within(history).getByRole('button', { name: '이전' }));
    await waitFor(() => expect(historyRows()).toEqual(expected.slice(0, 10)));

    // (③) 이력에는 이메일·휴대전화 값이 없다(바뀐 항목 이름만).
    const text = history.textContent ?? '';
    expect(text).toContain('이메일, 휴대전화');
    expect(text).not.toContain(target.profile.email);
    expect(text).not.toContain('@');
    if (target.profile.phone) expect(text).not.toContain(target.profile.phone);
    expect(text).not.toMatch(/\d{10,11}/);
  });

  it('작업자가 없는 시드 이력(최고관리자 생성)은 작업자를 시스템으로 보인다', async () => {
    await openMemberDetail(mockSuperAdmin, mockSuperAdmin);
    await waitForHistoryLoaded();
    expect(historyRows()).toEqual(expectedHistoryRows(mockSuperAdmin));
    expect(historyRows()).toEqual([[mockSuperAdmin.profile.created_at, '최고관리자 생성', '—', '시스템']]);
    expect(screen.queryByRole('navigation', { name: '이력 페이지 이동' })).toBeInTheDocument();
  });
});
