/**
 * 관리자 회원 관리 테스트 도우미(S5).
 * 기대값은 목 핸들러의 계산 함수(membersMock.ts)가 아니라 목 원본 계정(fixtures.ts)·이력 시드(memberHistoryData.ts)에서
 * 여기서 따로 계산한다. 가림·라벨·순서도 화면·목 모듈을 쓰지 않고 따로 만든다.
 */
import { configure, screen, waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';
import type { AccountStatus, MenuNode, Role } from '../api/types';
import { stripLikeServer } from '../lib/strip';
import { mockZones } from '../mocks/dashboardData';
import { mockDb } from '../mocks/db';
import { mockAccounts, type MockAccount } from '../mocks/fixtures';
import { membersCallKey } from '../mocks/handlers';
import { visibleText } from './bins';
import { FIRST_LOAD_TIMEOUT_MS } from './dashboard';
import { renderApp } from './renderApp';

/** S5 화면 테스트의 비동기 대기 한도. 상세는 카드 여러 개가 각자 응답을 받아 그리므로 기본 1초가 빠듯하다. */
export const MEMBERS_ASYNC_TIMEOUT_MS = 4000;

export function relaxMembersAsyncTimeout(): void {
  configure({ asyncUtilTimeout: MEMBERS_ASYNC_TIMEOUT_MS });
}

/** 긴 상호작용 테스트의 한도 */
export const LONG_TEST_TIMEOUT_MS = 30_000;

/* ───── 독립 라벨·가림 ───── */

export const ROLE_TEXT: Record<Role, string> = {
  super_admin: '최고관리자',
  mid_admin: '중간관리자',
  admin: '일반 관리자',
  user: '사용자',
};

export const STATUS_TEXT: Record<AccountStatus, string> = { active: '활성', inactive: '비활성' };

export const VIA_TEXT = { self: '직접 가입', admin: '관리자 등록' } as const;

export const dash = '—';

/** 이메일 가림(O2): 로컬부 앞 2글자(2자 이하면 1글자) + *** + @도메인 */
export function maskedEmail(email: string): string {
  const [local, domain] = email.split('@');
  const keep = local.length <= 2 ? 1 : 2;
  return `${local.substring(0, keep)}***@${domain}`;
}

/** 휴대전화 가림(O2): 앞 3자리 + 가운데 * + 뒤 4자리 */
export function maskedPhone(phone: string | null): string | null {
  if (phone === null) return null;
  const middle = phone.length - 3 - 4;
  return phone.substring(0, 3) + '*'.repeat(middle) + phone.substring(phone.length - 4);
}

/* ───── 목 원본에서 다시 계산한 기대값 ───── */

export interface ExpectedMemberQuery {
  keyword?: string | null;
  role?: Role | null;
  status?: AccountStatus | null;
  /** 테스트 중 삭제한 회원 id */
  deletedIds?: readonly string[];
}

/** 조건(AND)에 맞는 시드 계정: 가입일 최신순, 같으면 아이디 오름차순 */
export function expectedMembers(query: ExpectedMemberQuery = {}): MockAccount[] {
  const needle = stripLikeServer(query.keyword ?? '').toLowerCase();
  return mockAccounts
    .filter((account) => !(query.deletedIds ?? []).includes(account.user.id))
    .filter(
      (account) =>
        needle === '' ||
        account.user.login_id.toLowerCase().includes(needle) ||
        account.user.display_name.toLowerCase().includes(needle),
    )
    .filter((account) => !query.role || account.user.role === query.role)
    .filter((account) => !query.status || account.profile.status === query.status)
    .slice()
    .sort((a, b) => {
      if (a.profile.created_at !== b.profile.created_at) {
        return a.profile.created_at > b.profile.created_at ? -1 : 1;
      }
      if (a.user.login_id === b.user.login_id) return 0;
      return a.user.login_id < b.user.login_id ? -1 : 1;
    });
}

/** 목록 표 한 행에 보일 글자(아이디·표시 이름·이메일·휴대전화·역할·상태·등록 경로·가입일) */
export function expectedMemberRow(account: MockAccount): string[] {
  return [
    account.user.login_id,
    account.user.display_name,
    maskedEmail(account.profile.email),
    maskedPhone(account.profile.phone) ?? dash,
    ROLE_TEXT[account.user.role],
    STATUS_TEXT[account.profile.status],
    VIA_TEXT[account.profile.registered_via],
    account.profile.created_at,
  ];
}

/** 시드 구역 표시명: 이름이 겹치는 구역은 '이름 · ID'(15개 전체 기준) */
export function zoneDisplayName(zoneId: string): string {
  const zone = mockZones.find((item) => item.zone_id === zoneId);
  if (!zone) throw new Error(`없는 구역입니다: ${zoneId}`);
  const sameName = mockZones.filter((item) => item.zone_name === zone.zone_name);
  return sameName.length > 1 ? `${zone.zone_name} · ${zone.zone_id}` : zone.zone_name;
}

/* ───── 목 호출 기록 ───── */

export function searchBodies(): unknown[] {
  return mockDb.requestBodies(membersCallKey('search'));
}

export function lastSearchBody(): unknown {
  return searchBodies().at(-1);
}

export type MemberCall =
  | 'search'
  | 'create'
  | 'detail'
  | 'update'
  | 'status'
  | 'role'
  | 'delete'
  | 'temporary-password'
  | 'history'
  | 'zones'
  | 'zones:update';

export function memberCalls(name: MemberCall): number {
  return mockDb.callCount(membersCallKey(name));
}

export function memberBodies(name: MemberCall): unknown[] {
  return mockDb.requestBodies(membersCallKey(name));
}

/** 회원 API 전체 호출 수 */
export function allMemberCalls(): number {
  const names: MemberCall[] = [
    'search',
    'create',
    'detail',
    'update',
    'status',
    'role',
    'delete',
    'temporary-password',
    'history',
    'zones',
    'zones:update',
  ];
  return names.reduce((sum, name) => sum + memberCalls(name), 0);
}

/** 메뉴 트리에서 회원 관리 메뉴의 actions를 바꾼다. */
export function withMemberActions(menus: MenuNode[], actions: MenuNode['actions']): MenuNode[] {
  return menus.map((menu) => ({
    ...menu,
    children: menu.children.map((child) => (child.path === '/admin/members' ? { ...child, actions } : child)),
  }));
}

/* ───── 화면 읽기 ───── */

export function memberListRegion(): HTMLElement {
  return screen.getByRole('region', { name: '회원 목록' });
}

export function memberConditionsRegion(): HTMLElement {
  return screen.getByRole('region', { name: '조회 조건' });
}

/** 목록이 지금 조건의 응답을 받아 그릴 때까지 기다린다(불러오는 동안 목록 영역은 aria-busy="true"). */
export async function waitForMemberListLoaded(): Promise<void> {
  await waitFor(() => expect(memberListRegion()).toHaveAttribute('aria-busy', 'false'));
}

/** 회원 표 본문 행(장식 기호 제외 글자) */
export function memberTableRows(): string[][] {
  const table = within(memberListRegion()).queryByRole('table');
  if (!table) return [];
  return Array.from(table.querySelectorAll('tbody tr'), (row) =>
    Array.from(row.querySelectorAll('th, td'), (cell) => visibleText(cell)),
  );
}

export function memberTableLoginIds(): string[] {
  return memberTableRows().map((row) => row[0]);
}

export function memberLink(loginId: string): HTMLElement {
  return within(memberListRegion()).getByRole('link', { name: loginId });
}

/** 로그인한 상태로 회원 목록을 열고 첫 search 응답이 화면에 반영될 때까지 기다린다. */
export async function openMemberList(account: MockAccount) {
  mockDb.signIn(account);
  const app = renderApp('/admin/members');
  await screen.findByRole('heading', { level: 1, name: '회원 관리' }, { timeout: FIRST_LOAD_TIMEOUT_MS });
  await waitForMemberListShown(FIRST_LOAD_TIMEOUT_MS);
  return app;
}

/** 목록 영역에 응답 결과(표·빈 결과 안내·오류 안내)가 보이고 더 불러오지 않을 때까지 기다린다. */
export async function waitForMemberListShown(timeout?: number): Promise<void> {
  await waitFor(
    () => {
      const region = memberListRegion();
      expect(region).toHaveAttribute('aria-busy', 'false');
      const shown =
        within(region).queryByRole('table') ??
        within(region).queryByText('조건에 맞는 회원이 없습니다.') ??
        within(region).queryByRole('alert');
      expect(shown).not.toBeNull();
    },
    timeout === undefined ? undefined : { timeout },
  );
}

/** 회원 상세 제목: '표시 이름 (아이디)' */
export function memberTitle(account: MockAccount): string {
  return `${account.user.display_name} (${account.user.login_id})`;
}

/** 로그인한 상태로 회원 상세를 열고 제목(회원 이름)이 보일 때까지 기다린다. */
export async function openMemberDetail(requester: MockAccount, target: MockAccount) {
  mockDb.signIn(requester);
  const app = renderApp(`/admin/members/${target.user.id}`);
  await screen.findByRole('heading', { level: 1, name: memberTitle(target) }, { timeout: FIRST_LOAD_TIMEOUT_MS });
  return app;
}

export function card(name: string): HTMLElement {
  return screen.getByRole('region', { name });
}

/** 기본 정보 카드의 [용어, 값] 목록 */
export function basicInfoEntries(): [string, string][] {
  return Array.from(card('기본 정보').querySelectorAll('dt'), (dt) => [
    visibleText(dt),
    visibleText(dt.nextElementSibling),
  ]);
}

/** 변경 이력 표 본문 행 */
export function historyRows(): string[][] {
  const table = within(card('변경 이력')).queryByRole('table');
  if (!table) return [];
  return Array.from(table.querySelectorAll('tbody tr'), (row) =>
    Array.from(row.querySelectorAll('td'), (cell) => visibleText(cell)),
  );
}

/** 이력 카드가 응답을 받아 그릴 때까지 기다린다. */
export async function waitForHistoryLoaded(): Promise<void> {
  await waitFor(() => {
    expect(card('변경 이력')).toHaveAttribute('aria-busy', 'false');
    expect(within(card('변경 이력')).queryByRole('table')).toBeInTheDocument();
  });
}

/** 응답이 더 오지 않을 만큼 기다린다(호출 0회 확인용). */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
