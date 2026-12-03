/**
 * 대시보드 테스트 도우미.
 * 기대값은 목 핸들러의 집계 함수가 아니라 목 원본 행(dashboardData)에서 여기서 따로 계산한다.
 * 표시 문자열도 화면 모듈(format.ts)을 쓰지 않고 따로 만든다.
 */
import { screen, within } from '@testing-library/react';
import { expect } from 'vitest';
import { mockResultSets, type MockResultSet } from '../mocks/dashboardData';
import { mockDb } from '../mocks/db';
import type { MockAccount } from '../mocks/fixtures';
import { dashboardCallKey } from '../mocks/handlers';
import { renderApp } from './renderApp';

export const DEFAULT_PERIOD = '2026-11-29 00:00:00';
export const OTHER_PERIOD = '2026-11-28 00:00:00';

export interface ExpectedTotals {
  binCount: number;
  overBinCount: number;
  unknownBinCount: number;
  measurementCount: number;
  overCount: number;
  /** 유효 관측이 0건이면 null */
  overRatePct: number | null;
}

export function resultSetOf(periodStart: string): MockResultSet {
  const set = mockResultSets.find((item) => item.period_start === periodStart);
  if (!set) throw new Error(`목 결과 묶음이 없습니다: ${periodStart}`);
  return set;
}

/** 원본 행(is_over_threshold·over_count·measurement_count)에서 KPI를 다시 계산한다. zoneIds가 없으면 전체 */
export function expectedTotals(periodStart: string, zoneIds?: readonly string[]): ExpectedTotals {
  const set = resultSetOf(periodStart);
  const inZones = (row: { zone_id: string }) => !zoneIds || zoneIds.includes(row.zone_id);
  let binCount = 0;
  let overBinCount = 0;
  let unknownBinCount = 0;
  for (const row of set.latest) {
    if (!inZones(row)) continue;
    binCount += 1;
    if (row.is_over_threshold === 1) overBinCount += 1;
    if (row.is_over_threshold === null) unknownBinCount += 1;
  }
  let measurementCount = 0;
  let overCount = 0;
  for (const row of set.hourly) {
    if (!inZones(row)) continue;
    measurementCount += row.measurement_count;
    overCount += row.over_count;
  }
  return {
    binCount,
    overBinCount,
    unknownBinCount,
    measurementCount,
    overCount,
    overRatePct: measurementCount === 0 ? null : (overCount / measurementCount) * 100,
  };
}

/** 독립 표시 문자열: 천 단위 쉼표 */
export const commas = (value: number) => value.toLocaleString('en-US');
/** 독립 표시 문자열: 소수 1자리 % */
export const pct = (value: number) => `${value.toFixed(1)}%`;

const kstClockFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Seoul',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** 독립 표시 문자열: epoch 밀리초 → KST 'HH:mm:ss' */
export const kstClock = (epochMs: number) => kstClockFormatter.format(epochMs);

/** 다시 불러오기 시각을 앞선 성공 시각과 구분하려고 시계를 넘기는 간격(HH:mm:ss가 반드시 달라진다) */
export const CLOCK_JUMP_MS = 7 * 60 * 1000;

export function kpiRegion(name: '현재 기준 초과 수거함' | '기간 내 초과 관측'): HTMLElement {
  return screen.getByRole('region', { name });
}

/** KPI 카드의 큰 숫자 + 단위 글자 */
export function kpiValueText(name: '현재 기준 초과 수거함' | '기간 내 초과 관측'): string {
  return kpiRegion(name).querySelector('.kpi__value')?.textContent ?? '';
}

export function kpiNoteText(name: '현재 기준 초과 수거함' | '기간 내 초과 관측'): string {
  return kpiRegion(name).querySelector('.kpi__note')?.textContent ?? '';
}

/** KPI 두 개가 원본 행에서 계산한 값과 같은지 확인한다. */
export function expectKpis(expected: ExpectedTotals): void {
  expect(kpiValueText('현재 기준 초과 수거함')).toBe(`${commas(expected.overBinCount)}개`);
  expect(kpiNoteText('현재 기준 초과 수거함')).toBe(
    `기간 종료 시점 최신 상태 · 전체 ${commas(expected.binCount)}개 중 · 미확인 ${commas(expected.unknownBinCount)}개 제외`,
  );
  expect(kpiValueText('기간 내 초과 관측')).toBe(`${commas(expected.overCount)}건`);
  expect(kpiNoteText('기간 내 초과 관측')).toBe(
    `유효 관측 ${commas(expected.measurementCount)}건 · 초과 관측률 ${
      expected.overRatePct === null ? '—' : pct(expected.overRatePct)
    }`,
  );
}

/** 기준 정보(dl)에서 항목 값 */
export function metaValue(label: '기준 기간' | '결과 업로드 시각' | '마지막으로 불러온 시각'): string {
  const term = screen.getByText(label, { selector: 'dt' });
  return term.nextElementSibling?.textContent ?? '';
}

export function sectionByTitle(name: string): HTMLElement {
  return screen.getByRole('region', { name });
}

/**
 * 표의 본문 행을 [행 머리글, 값 셀...] 글자 배열로. 행 동작 칸(S4 '수거함 목록 보기' 버튼,
 * `data-table__action`)은 값이 아니므로 뺀다.
 */
export function tableRows(table: HTMLElement): string[][] {
  return Array.from(table.querySelectorAll('tbody tr'), (row) =>
    Array.from(row.querySelectorAll('th, td:not(.data-table__action)'), (cell) => cell.textContent ?? ''),
  );
}

/** 구역·기간 상세 표 */
export function zoneDetailRows(): string[][] {
  return tableRows(within(sectionByTitle('구역·기간 상세')).getByRole('table'));
}

/** 차트 카드의 '표로 보기' 표 */
export function chartTableRows(cardTitle: string): string[][] {
  const card = sectionByTitle(cardTitle);
  const details = card.querySelector('details');
  if (!details) throw new Error(`'표로 보기'가 없습니다: ${cardTitle}`);
  const table = details.querySelector('table');
  if (!table) throw new Error(`'표로 보기' 표가 없습니다: ${cardTitle}`);
  return tableRows(table);
}

export type DashboardAreaKey = 'user' | 'admin';

export function summaryBodies(area: DashboardAreaKey): unknown[] {
  return mockDb.requestBodies(dashboardCallKey(area, 'summary'));
}

export function binHourlyBodies(area: DashboardAreaKey): unknown[] {
  return mockDb.requestBodies(dashboardCallKey(area, 'bin-hourly'));
}

export function dashboardCalls(area: DashboardAreaKey) {
  return {
    filters: mockDb.callCount(dashboardCallKey(area, 'filters')),
    summary: mockDb.callCount(dashboardCallKey(area, 'summary')),
    binHourly: mockDb.callCount(dashboardCallKey(area, 'bin-hourly')),
  };
}

/** 지연 로딩되는 화면 코드(차트 라이브러리 포함)를 처음 받을 때를 고려한 대기 시간 */
export const FIRST_LOAD_TIMEOUT_MS = 5000;

/** 로그인한 상태로 대시보드를 열고 KPI가 보일 때까지 기다린다. */
export async function openDashboard(path: '/admin/dashboard' | '/dashboard', account: MockAccount) {
  mockDb.signIn(account);
  const app = renderApp(path);
  await screen.findByRole(
    'region',
    { name: '현재 기준 초과 수거함' },
    { timeout: FIRST_LOAD_TIMEOUT_MS },
  );
  return app;
}

/** 화면에 '0개'·'0건'(앞에 숫자·쉼표가 없는 0)이 보이는지 */
export function showsZeroCount(container: HTMLElement = document.body): boolean {
  return /(^|[^\d,.])0(개|건)/.test(container.textContent ?? '');
}
