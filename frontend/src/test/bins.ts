/**
 * 수거함 목록·상세 테스트 도우미(S4).
 * 기대값은 목 핸들러의 계산 함수(binsMock.ts)가 아니라 목 원본 행(dashboardData·inspectionData)에서
 * 여기서 따로 계산한다. 표시 문자열도 화면 모듈(format.ts·binLabels.ts)을 쓰지 않고 따로 만든다.
 */
import { configure, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { expect } from 'vitest';
import { AUTH_PATHS } from '../api/config';
import type { BinSortKey, MenuNode } from '../api/types';
import { stripLikeServer } from '../lib/strip';
import { mockResultSets, mockZones, type MockLatestRow } from '../mocks/dashboardData';
import { mockDb } from '../mocks/db';
import { mockZoneAssignmentSeeds, type MockAccount } from '../mocks/fixtures';
import { apiUrl, binsCallKey } from '../mocks/handlers';
import { mockInspectionSeeds } from '../mocks/inspectionData';
import { server } from '../mocks/server';
import { FIRST_LOAD_TIMEOUT_MS } from './dashboard';
import { renderApp } from './renderApp';

/**
 * S4 화면 테스트의 비동기 대기 한도(findBy·waitFor). 목록 조작은 응답마다 표를 다시 그려
 * 전체 테스트를 병렬로 돌릴 때 기본 1초가 빠듯하다. 테스트 파일마다 격리되므로 그 파일에만 적용된다.
 */
export const BINS_ASYNC_TIMEOUT_MS = 3000;

export function relaxBinsAsyncTimeout(): void {
  configure({ asyncUtilTimeout: BINS_ASYNC_TIMEOUT_MS });
}

export const USER01_ZONES = mockZoneAssignmentSeeds['mock-user-0002'];
export const ALL_ZONES = mockZones.map((zone) => zone.zone_id);

/** 시드: 다른 사용자의 처리 중 요청이 있는 금촌2동 수거함 */
export const SEED_OPEN_BIN = 'B002';
/** 시드: mock-user01의 지난 요청 2건(완료·보류)이 있는 운정1동 수거함 */
export const SEED_HISTORY_BIN = 'B009';

type Area = 'user' | 'admin';

export function listBodies(area: Area): unknown[] {
  return mockDb.requestBodies(binsCallKey(area, 'list'));
}

export function detailBodies(area: Area): unknown[] {
  return mockDb.requestBodies(binsCallKey(area, 'detail'));
}

export function inspectionBodies(): unknown[] {
  return mockDb.requestBodies(binsCallKey('user', 'inspection-requests'));
}

export function binsCalls(area: Area) {
  return {
    filters: mockDb.callCount(binsCallKey(area, 'filters')),
    list: mockDb.callCount(binsCallKey(area, 'list')),
    detail: mockDb.callCount(binsCallKey(area, 'detail')),
    inspection: mockDb.callCount(binsCallKey(area, 'inspection-requests')),
  };
}

export function lastListBody(area: Area): unknown {
  return listBodies(area).at(-1);
}

/**
 * 권한 응답(`/api/v1/auth/permissions`)만 바꾼다(`server.use`). 목 서버의 기본 권한은 그대로라
 * 화면이 권한 응답만으로 연결·폼을 숨기는지 확인할 때 쓴다.
 */
export function overridePermissions(transform: (menus: MenuNode[]) => MenuNode[]): void {
  server.use(
    http.get(apiUrl(AUTH_PATHS.permissions), () => {
      mockDb.recordCall('permissions');
      const session = mockDb.currentSession();
      if (!session) {
        return HttpResponse.json({ code: 'UNAUTHORIZED', message: '로그인이 필요합니다.' }, { status: 401 });
      }
      return HttpResponse.json({ menus: transform(mockDb.menusFor(session.user.role)) });
    }),
  );
}

/** 메뉴 트리에서 경로가 같은 하위 메뉴를 뺀다. */
export function withoutMenuPath(menus: MenuNode[], path: string): MenuNode[] {
  return menus.map((menu) => ({
    ...menu,
    children: menu.children.filter((child) => child.path !== path),
  }));
}

/** 메뉴 트리에서 경로가 같은 하위 메뉴의 actions를 바꾼다. */
export function withMenuActions(menus: MenuNode[], path: string, actions: MenuNode['actions']): MenuNode[] {
  return menus.map((menu) => ({
    ...menu,
    children: menu.children.map((child) => (child.path === path ? { ...child, actions } : child)),
  }));
}

/* ───── 원본 행에서 다시 계산한 기대값 ───── */

export interface ExpectedBin {
  bin_id: string;
  bin_name: string;
  zone_id: string;
  zone_name: string;
  bin_type: string;
  fill: number | null;
  threshold: number;
  /** 소수 2자리로 반올림한 적재율 − 경보 기준(미확인 null) */
  excess: number | null;
  over: 0 | 1 | null;
  measured_at: string | null;
  last_collected_at: string | null;
  open: boolean;
}

/** 시드에서 처리 중(접수·검토 중) 요청이 있는 수거함 */
function seedOpenBins(): Set<string> {
  const open = new Set<string>();
  for (const request of mockInspectionSeeds) {
    if (request.status === 'received' || request.status === 'reviewing') open.add(request.bin_id);
  }
  return open;
}

function toExpected(row: MockLatestRow, openBins: ReadonlySet<string>): ExpectedBin {
  return {
    bin_id: row.bin_id,
    bin_name: row.bin_name,
    zone_id: row.zone_id,
    zone_name: row.zone_name,
    bin_type: row.bin_type,
    fill: row.fill_pct,
    threshold: row.threshold_pct,
    excess: row.fill_pct === null ? null : Math.round((row.fill_pct - row.threshold_pct) * 100) / 100,
    over: row.is_over_threshold,
    measured_at: row.measured_at,
    last_collected_at: row.last_collected_at,
    open: openBins.has(row.bin_id),
  };
}

export interface ExpectedQuery {
  zoneIds: readonly string[];
  binType?: string | null;
  keyword?: string;
  extraOpenBins?: readonly string[];
}

/** 기간·구역·유형·검색어 조건의 행(탭 전) */
export function expectedConditionRows(periodStart: string, query: ExpectedQuery): ExpectedBin[] {
  const set = mockResultSets.find((item) => item.period_start === periodStart);
  if (!set) throw new Error(`목 결과 묶음이 없습니다: ${periodStart}`);
  const openBins = seedOpenBins();
  for (const binId of query.extraOpenBins ?? []) openBins.add(binId);
  const keyword = stripLikeServer(query.keyword ?? '').toLowerCase();
  const rows: ExpectedBin[] = [];
  for (const row of set.latest) {
    if (!query.zoneIds.includes(row.zone_id)) continue;
    if (query.binType && row.bin_type !== query.binType) continue;
    if (keyword && !`${row.bin_id}\n${row.bin_name}`.toLowerCase().includes(keyword)) continue;
    rows.push(toExpected(row, openBins));
  }
  return rows;
}

export function expectedCounts(rows: readonly ExpectedBin[]) {
  let recommended = 0;
  let all = 0;
  let unknown = 0;
  for (const row of rows) {
    if (row.over === null) unknown += 1;
    else all += 1;
    if (row.over === 1) recommended += 1;
  }
  return { recommended, all, unknown };
}

/** 문자열은 코드 단위 순, 숫자는 크기 순. null은 따로 다룬다. */
function cmp(a: string | number, b: string | number): number {
  if (typeof a === 'number' && typeof b === 'number') return a === b ? 0 : a < b ? -1 : 1;
  const left = String(a);
  const right = String(b);
  return left === right ? 0 : left < right ? -1 : 1;
}

/** 수거 권장: 초과만, 초과 폭 내림차순 → 적재율 내림차순 → bin_id 오름차순 */
export function expectedRecommended(rows: readonly ExpectedBin[]): ExpectedBin[] {
  return rows
    .filter((row) => row.over === 1)
    .sort(
      (a, b) =>
        cmp(b.excess ?? -Infinity, a.excess ?? -Infinity) ||
        cmp(b.fill ?? -Infinity, a.fill ?? -Infinity) ||
        cmp(a.bin_id, b.bin_id),
    );
}

const SORT_FIELD: Record<BinSortKey, (row: ExpectedBin) => string | number | null> = {
  bin_id: (row) => row.bin_id,
  bin_name: (row) => row.bin_name,
  /** 구역 이름 → 구역 ID 순 */
  zone: (row) => `${row.zone_name}\u0000${row.zone_id}`,
  fill_pct: (row) => row.fill,
  excess_pct: (row) => row.excess,
  measured_at: (row) => row.measured_at,
  last_collected_at: (row) => row.last_collected_at,
};

/** 전체·미확인 탭 정렬: 값이 있는 행을 방향대로, null은 항상 뒤, 동점은 bin_id 오름차순 */
export function expectedSorted(
  rows: readonly ExpectedBin[],
  sort: { key: BinSortKey; direction: 'asc' | 'desc' } | null,
): ExpectedBin[] {
  if (!sort) return [...rows].sort((a, b) => cmp(a.bin_id, b.bin_id));
  const get = SORT_FIELD[sort.key];
  const withValue = rows.filter((row) => get(row) !== null);
  const withoutValue = rows.filter((row) => get(row) === null);
  const sign = sort.direction === 'asc' ? 1 : -1;
  withValue.sort(
    (a, b) => sign * cmp(get(a) as string | number, get(b) as string | number) || cmp(a.bin_id, b.bin_id),
  );
  withoutValue.sort((a, b) => cmp(a.bin_id, b.bin_id));
  return [...withValue, ...withoutValue];
}

export function expectedAllTab(
  rows: readonly ExpectedBin[],
  status: 'over' | 'normal' | null = null,
): ExpectedBin[] {
  return rows.filter((row) => {
    if (row.over === null) return false;
    if (status === 'over') return row.over === 1;
    if (status === 'normal') return row.over === 0;
    return true;
  });
}

/* ───── 독립 표시 문자열 ───── */

export const dash = '—';

/**
 * 절댓값을 소수 1자리로: 10진 표기 기준 반올림(30.15 → 30.2). 2진 근삿값으로 내림되는 toFixed와 달리
 * 화면에 보이는 값(소수 2자리)을 사람이 반올림한 결과와 같다.
 */
function oneDecimal(value: number): string {
  const text = String(Math.abs(value));
  if (text.includes('e')) return Math.abs(value).toFixed(1);
  return (Math.round(Number(`${text}e1`)) / 10).toFixed(1);
}

export const pctText = (value: number | null) => (value === null ? dash : `${oneDecimal(value)}%`);

export function ppText(value: number | null): string {
  if (value === null) return dash;
  const magnitude = oneDecimal(value);
  if (Number(magnitude) === 0) return '0.0%p';
  return `${value > 0 ? '+' : '-'}${magnitude}%p`;
}

const STATUS_TEXT = { 1: '초과', 0: '정상' } as const;

/** 조회 범위 안에서 이름이 겹치는 구역만 '이름 · ID' */
export function zoneText(zoneId: string, scopeZoneIds: readonly string[]): string {
  const zone = mockZones.find((item) => item.zone_id === zoneId);
  if (!zone) throw new Error(`없는 구역입니다: ${zoneId}`);
  const sameName = mockZones.filter(
    (item) => scopeZoneIds.includes(item.zone_id) && item.zone_name === zone.zone_name,
  );
  return sameName.length > 1 ? `${zone.zone_name} · ${zone.zone_id}` : zone.zone_name;
}

/** 표의 한 행에 보일 글자(장식 기호 제외) */
export function expectedRowText(row: ExpectedBin, scopeZoneIds: readonly string[]): string[] {
  return [
    `${row.bin_name} ${row.bin_id}`,
    zoneText(row.zone_id, scopeZoneIds),
    row.bin_type,
    row.over === null ? '미확인' : STATUS_TEXT[row.over],
    pctText(row.fill),
    pctText(row.threshold),
    ppText(row.excess),
    row.measured_at ?? dash,
    row.last_collected_at ?? dash,
    row.open ? '처리 중' : dash,
  ];
}

/* ───── 화면 읽기 ───── */

/** 보조 기술이 읽는 글자만(aria-hidden 장식 기호 제외) */
export function visibleText(element: Element | null): string {
  if (!element) return '';
  const clone = element.cloneNode(true) as Element;
  clone.querySelectorAll('[aria-hidden="true"]').forEach((node) => node.remove());
  return clone.textContent ?? '';
}

export function listRegion(): HTMLElement {
  return screen.getByRole('region', { name: '수거함 목록' });
}

/**
 * 목록이 지금 조건의 응답을 받아 그릴 때까지 기다린다(불러오는 동안 목록 영역은 aria-busy="true").
 * 본문 기록(요청 도착)만 기다리고 바로 페이지 이동 등을 누르면, 아직 보이는 직전 응답(다른 탭·행 수)의
 * 표·버튼을 누르게 된다.
 */
export async function waitForListLoaded(): Promise<void> {
  await waitFor(() => expect(listRegion()).toHaveAttribute('aria-busy', 'false'));
}

export function conditionsRegion(): HTMLElement {
  return screen.getByRole('region', { name: '조회 조건' });
}

export function binTable(): HTMLTableElement {
  return within(listRegion()).getByRole('table') as HTMLTableElement;
}

/** 수거함 표의 본문 행(장식 기호 제외 글자) */
export function binTableRows(): string[][] {
  const table = within(listRegion()).queryByRole('table');
  if (!table) return [];
  return Array.from(table.querySelectorAll('tbody tr'), (row) =>
    Array.from(row.querySelectorAll('th, td'), (cell) => visibleText(cell)),
  );
}

export function binTableIds(): string[] {
  return Array.from(
    listRegion().querySelectorAll<HTMLAnchorElement>('tbody a[data-bin-id]'),
    (link) => link.dataset.binId ?? '',
  );
}

export function tab(name: '수거 권장' | '전체' | '미확인'): HTMLElement {
  return within(listRegion()).getByRole('tab', { name: new RegExp(`^${name}( |$)`) });
}

/** 원본 bin_latest 행 */
export function latestRowOf(periodStart: string, binId: string): MockLatestRow {
  const row = mockResultSets
    .find((item) => item.period_start === periodStart)
    ?.latest.find((item) => item.bin_id === binId);
  if (!row) throw new Error(`목 원본 행이 없습니다: ${periodStart} ${binId}`);
  return row;
}

/** 영역 안 [용어, 값] 목록(장식 기호 제외) */
export function definitionEntries(container: HTMLElement): [string, string][] {
  return Array.from(container.querySelectorAll('dt'), (dt) => [
    visibleText(dt),
    visibleText(dt.nextElementSibling),
  ]);
}

/** 수거함 상세를 직접 열고 제목(수거함 이름) 또는 안내가 보일 때까지 기다린다. */
export async function openBinDetail(path: string, account: MockAccount) {
  mockDb.signIn(account);
  const app = renderApp(path);
  await screen.findByRole('link', { name: '목록으로' }, { timeout: FIRST_LOAD_TIMEOUT_MS });
  return app;
}

/** 기준 정보(dl)에서 항목 값 */
export function binMetaValue(label: string): string {
  const term = screen.getByText(label, { selector: 'dt' });
  return term.nextElementSibling?.textContent ?? '';
}

/** 로그인한 상태로 수거함 목록을 열고 첫 list 응답의 표·안내가 보일 때까지 기다린다. */
export async function openBinList(path: '/bins' | '/admin/bins', account: MockAccount) {
  mockDb.signIn(account);
  const app = renderApp(path);
  await screen.findByRole('region', { name: '수거함 목록' }, { timeout: FIRST_LOAD_TIMEOUT_MS });
  await within(listRegion()).findByRole('tab', { name: /^수거 권장 \d/ }, { timeout: FIRST_LOAD_TIMEOUT_MS });
  return app;
}

/** 응답이 더 오지 않을 만큼 기다린다(호출 0회 확인용). */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
