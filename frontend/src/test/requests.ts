/**
 * 조치 요청 관리 테스트 도우미(S9).
 * 기대값은 목 계산 함수(requestsMock.ts)가 아니라 시드(inspectionData.ts)·계정(fixtures.ts)·수거함 원본(dashboardData.ts)에서
 * 여기서 따로 계산한다. 라벨도 화면 모듈을 쓰지 않고 따로 적는다.
 */
import { configure, screen, waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';
import type { InspectionRequestStatus, InspectionResult, MenuNode } from '../api/types';
import { mockBins, mockZones } from '../mocks/dashboardData';
import { mockDb } from '../mocks/db';
import { mockAccounts, type MockAccount } from '../mocks/fixtures';
import { requestsCallKey } from '../mocks/handlers';
import { mockInspectionSeeds, mockOutsideMembers, type MockInspectionRequest } from '../mocks/inspectionData';
import { visibleText } from './bins';
import { FIRST_LOAD_TIMEOUT_MS } from './dashboard';
import { renderApp } from './renderApp';

export const REQUESTS_ASYNC_TIMEOUT_MS = 4000;

export function relaxRequestsAsyncTimeout(): void {
  configure({ asyncUtilTimeout: REQUESTS_ASYNC_TIMEOUT_MS });
}

export const LONG_TEST_TIMEOUT_MS = 30_000;

/* ───── 독립 라벨 ───── */

export const STATUS_TEXT: Record<InspectionRequestStatus, string> = {
  received: '접수',
  reviewing: '검토 중',
  done: '완료',
  on_hold: '보류',
};

export const RESULT_TEXT: Record<InspectionResult, string> = {
  collection_needed: '수거 필요',
  site_check_needed: '현장 확인 필요',
  on_hold: '보류 중',
};

export const dash = '—';

/** 시드: 접수(B090, 미확인 수거함)·검토 중(B002)·완료·보류(B009) */
export const SEED_RECEIVED = 'mock-ir-0004';
export const SEED_REVIEWING = 'mock-ir-0001';
export const SEED_DONE = 'mock-ir-0002';
export const SEED_ON_HOLD = 'mock-ir-0003';

export const SORT_NOTE = '요청 시각이 최신인 요청부터 보여 줍니다(정렬 고정).';

/* ───── 시드에서 다시 계산한 기대값 ───── */

function memberText(memberId: string): string {
  const account = mockAccounts.find((item) => item.user.id === memberId);
  if (account) return `${account.user.display_name} (${account.user.login_id})`;
  const outside = mockOutsideMembers[memberId];
  if (!outside) throw new Error(`없는 회원입니다: ${memberId}`);
  return `${outside.display_name} (${outside.login_id})`;
}

export function accountText(account: MockAccount): string {
  return `${account.user.display_name} (${account.user.login_id})`;
}

/** 구역 표시: 이름이 겹치는 구역(15개 기준)은 '이름 · ID' */
export function zoneText(zoneId: string): string {
  const zone = mockZones.find((item) => item.zone_id === zoneId);
  if (!zone) throw new Error(`없는 구역입니다: ${zoneId}`);
  return mockZones.filter((item) => item.zone_name === zone.zone_name).length > 1
    ? `${zone.zone_name} · ${zone.zone_id}`
    : zone.zone_name;
}

export function binOf(binId: string) {
  const bin = mockBins.find((item) => item.bin_id === binId);
  if (!bin) throw new Error(`없는 수거함입니다: ${binId}`);
  return bin;
}

export interface ExpectedRequestQuery {
  status?: InspectionRequestStatus | null;
  keyword?: string;
}

/** 조건에 맞는 시드 요청(요청 시각 최신순 → ID 내림차순) */
export function expectedRequests(query: ExpectedRequestQuery = {}): MockInspectionRequest[] {
  const needle = (query.keyword ?? '').trim().toLowerCase();
  return mockInspectionSeeds
    .filter((request) => !query.status || request.status === query.status)
    .filter((request) => {
      if (needle === '') return true;
      const bin = binOf(request.bin_id);
      return bin.bin_id.toLowerCase().includes(needle) || bin.bin_name.toLowerCase().includes(needle);
    })
    .slice()
    .sort((a, b) => {
      if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
      return a.request_id < b.request_id ? 1 : -1;
    });
}

/** 목록 표 한 행의 글자(요청 시각·수거함·구역·요청자·상태·처리 결과·처리자·처리 시각) */
export function expectedRequestRow(request: MockInspectionRequest): string[] {
  const bin = binOf(request.bin_id);
  return [
    request.created_at,
    `${bin.bin_name} ${bin.bin_id}`,
    zoneText(request.zone_id),
    memberText(request.owner_id),
    STATUS_TEXT[request.status],
    request.result ? RESULT_TEXT[request.result] : dash,
    request.processed_by ? memberText(request.processed_by) : dash,
    request.processed_at ?? dash,
  ];
}

/* ───── 목 호출 기록 ───── */

export function requestCalls(name: 'list' | 'detail' | 'status'): number {
  return mockDb.callCount(requestsCallKey(name));
}

export function requestBodies(name: 'list' | 'status'): unknown[] {
  return mockDb.requestBodies(requestsCallKey(name));
}

export function lastListBody(): unknown {
  return requestBodies('list').at(-1);
}

/** 메뉴 트리에서 조치 요청 관리 메뉴의 actions를 바꾼다. */
export function withRequestActions(menus: MenuNode[], actions: MenuNode['actions']): MenuNode[] {
  return menus.map((menu) => ({
    ...menu,
    children: menu.children.map((child) => (child.path === '/admin/requests' ? { ...child, actions } : child)),
  }));
}

/* ───── 화면 읽기 ───── */

export function requestListRegion(): HTMLElement {
  return screen.getByRole('region', { name: '조치 요청 목록' });
}

export function requestConditionsRegion(): HTMLElement {
  return screen.getByRole('region', { name: '조회 조건' });
}

export async function waitForRequestListLoaded(): Promise<void> {
  await waitFor(() => expect(requestListRegion()).toHaveAttribute('aria-busy', 'false'));
}

/** 목록 영역에 응답 결과(표·빈 결과 안내·오류 안내)가 보이고 더 불러오지 않을 때까지 기다린다. */
export async function waitForRequestListShown(timeout?: number): Promise<void> {
  await waitFor(
    () => {
      const region = requestListRegion();
      expect(region).toHaveAttribute('aria-busy', 'false');
      const shown =
        within(region).queryByRole('table') ??
        within(region).queryByText('조건에 맞는 조치 요청이 없습니다.') ??
        within(region).queryByRole('alert');
      expect(shown).not.toBeNull();
    },
    timeout === undefined ? undefined : { timeout },
  );
}

/** 목록 표 본문 행(장식 기호 제외 글자) */
export function requestTableRows(): string[][] {
  const table = within(requestListRegion()).queryByRole('table');
  if (!table) return [];
  return Array.from(table.querySelectorAll('tbody tr'), (row) =>
    Array.from(row.querySelectorAll('th, td'), (cell) => visibleText(cell)),
  );
}

/** 요청 ID의 목록 링크 */
export function requestLink(requestId: string): HTMLAnchorElement {
  const link = requestListRegion().querySelector<HTMLAnchorElement>(`a[data-request-id="${requestId}"]`);
  if (!link) throw new Error(`목록에 요청 링크가 없습니다: ${requestId}`);
  return link;
}

/** 로그인한 상태로 목록을 열고 첫 list 응답이 화면에 반영될 때까지 기다린다(지연 로딩: 조회 조건 영역을 기다린다). */
export async function openRequestList(account: MockAccount) {
  mockDb.signIn(account);
  const app = renderApp('/admin/requests');
  await screen.findByRole('region', { name: '조치 요청 목록' }, { timeout: FIRST_LOAD_TIMEOUT_MS });
  await waitForRequestListShown(FIRST_LOAD_TIMEOUT_MS);
  return app;
}

export function card(name: string): HTMLElement {
  return screen.getByRole('region', { name });
}

/** 상세가 응답을 받아 그릴 때까지 기다린다(지연 로딩: 요청 정보 카드를 기다린다). */
export async function waitForRequestDetail(): Promise<void> {
  await screen.findByRole('region', { name: '요청 정보' }, { timeout: FIRST_LOAD_TIMEOUT_MS });
}

/** 로그인한 상태로 상세를 직접 연다. */
export async function openRequestDetail(account: MockAccount, requestId: string) {
  mockDb.signIn(account);
  const app = renderApp(`/admin/requests/${requestId}`);
  await waitForRequestDetail();
  return app;
}

/** 카드의 [용어, 값] 목록 */
export function cardEntries(name: string): [string, string][] {
  return Array.from(card(name).querySelectorAll('dt'), (dt) => [visibleText(dt), visibleText(dt.nextElementSibling)]);
}

/** 처리 이력 표 본문 행(시각·작업·이전 상태·다음 상태·처리 결과·사유·작업자) */
export function historyRows(): string[][] {
  const table = within(card('처리 이력')).queryByRole('table');
  if (!table) return [];
  return Array.from(table.querySelectorAll('tbody tr'), (row) =>
    Array.from(row.querySelectorAll('td'), (cell) => visibleText(cell)),
  );
}

export function statusCard(): HTMLElement {
  return card('상태 변경');
}

/** 응답이 더 오지 않을 만큼 기다린다(호출 0회 확인용). */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
