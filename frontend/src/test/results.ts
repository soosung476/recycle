/**
 * 전처리 결과 관리 테스트 도우미(S7). 기대값은 화면·목 모듈의 계산 함수를 쓰지 않고 테스트가 따로 적는다.
 */
import { configure, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect } from 'vitest';
import type { MenuNode } from '../api/types';
import { mockBins } from '../mocks/dashboardData';
import { mockDb } from '../mocks/db';
import type { MockAccount } from '../mocks/fixtures';
import { resultsCallKey, type ResultsCallName } from '../mocks/handlers';
import { mockResults } from '../mocks/resultsStore';
import { visibleText } from './bins';
import { FIRST_LOAD_TIMEOUT_MS } from './dashboard';
import { renderApp } from './renderApp';

export const RESULTS_ASYNC_TIMEOUT_MS = 4000;
export const LONG_TEST_TIMEOUT_MS = 30_000;

export function relaxResultsAsyncTimeout(): void {
  configure({ asyncUtilTimeout: RESULTS_ASYNC_TIMEOUT_MS });
}

/**
 * multipart 업로드를 테스트에서 보낼 수 있게 한다. jsdom의 File·Blob·FormData는 Node fetch(undici)가 읽지 못하고,
 * Vitest jsdom 환경의 Request는 jsdom File을 이름 없는 Blob으로 바꿔 파일명이 사라진다. 그래서 이 파일의 테스트 동안만
 * fetch 쪽 객체를 Node 것으로 바꾸고 끝나면 되돌린다(전역으로 바꾸면 user-event 클립보드 등 jsdom Blob을 쓰는 곳이 깨진다).
 * Node Blob을 받는 URL.createObjectURL은 내려받기 테스트에서 vi.spyOn으로 바꿔 쓴다.
 */
export function enableNodeMultipart(): void {
  const original = {
    FormData: globalThis.FormData,
    File: globalThis.File,
    Blob: globalThis.Blob,
    Request: globalThis.Request,
  };
  beforeEach(async () => {
    // Node 쪽 생성자: FormData는 Node Response가 만든 객체에서, Blob·File은 node:buffer에서 얻는다
    // (앱 tsconfig에는 Node 타입이 없어 import 대신 process.getBuiltinModule을 쓴다).
    const nodeProcess = (globalThis as unknown as { process: { getBuiltinModule: (id: string) => unknown } }).process;
    const buffer = nodeProcess.getBuiltinModule('node:buffer') as { Blob: typeof Blob; File: typeof File };
    globalThis.FormData = (await new Response(new URLSearchParams('a=1')).formData()).constructor as typeof FormData;
    globalThis.Blob = buffer.Blob;
    globalThis.File = buffer.File;
    const requestBase: unknown = Object.getPrototypeOf(original.Request);
    if (typeof requestBase === 'function' && requestBase !== Function.prototype) {
      globalThis.Request = requestBase as typeof Request;
    }
  });
  afterEach(() => {
    globalThis.FormData = original.FormData;
    globalThis.File = original.File;
    globalThis.Blob = original.Blob;
    globalThis.Request = original.Request;
  });
}

/* ───── 테스트용 결과 CSV(목이 실제로 검사한다) ───── */

/** 시드 현재 결과(11/28·11/29)와 겹치지 않는 새 기간 */
export const NEW_PERIOD_START = '2026-11-30 00:00:00';
export const NEW_PERIOD_END = '2026-11-30 12:00:00';

export const LATEST_HEADER =
  'period_start,period_end,zone_id,zone_name,bin_id,bin_name,bin_type,measured_at,last_collected_at,fill_pct,threshold_pct,is_over_threshold';
export const HOURLY_HEADER =
  'period_start,period_end,zone_id,zone_name,bin_id,bin_name,hour_start,measurement_count,over_count,avg_fill_pct';

/** 최신 상태 CSV 행 수(미리보기 10행보다 많다) */
export const LATEST_ROW_COUNT = 12;
/** 시간대 집계 CSV: 수거함 6개 × 3시간 */
export const HOURLY_ROW_COUNT = 18;
/** 최신 상태 CSV에서 미확인(fill_pct·is_over_threshold·measured_at 빈칸)인 수거함 */
export const UNKNOWN_BIN_ID = 'B003';

/** 유효한 최신 상태 CSV(앞 12개 수거함). B003은 미확인, B002는 경보 초과 */
export function latestCsv(periodStart = NEW_PERIOD_START, periodEnd = NEW_PERIOD_END): string {
  const lines = [LATEST_HEADER];
  for (const bin of mockBins.slice(0, LATEST_ROW_COUNT)) {
    if (bin.bin_id === UNKNOWN_BIN_ID) {
      lines.push(
        [periodStart, periodEnd, bin.zone_id, bin.zone_name, bin.bin_id, bin.bin_name, bin.bin_type, '', '2026-11-30 11:00:00', '', bin.threshold_pct, ''].join(','),
      );
      continue;
    }
    const fill = bin.bin_id === 'B002' ? 95.5 : 40;
    const over = fill > bin.threshold_pct ? 1 : 0;
    lines.push(
      [
        periodStart,
        periodEnd,
        bin.zone_id,
        bin.zone_name,
        bin.bin_id,
        bin.bin_name,
        bin.bin_type,
        '2026-11-30 11:30:00',
        '2026-11-29 18:00:00',
        fill,
        bin.threshold_pct,
        over,
      ].join(','),
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** 유효한 시간대 집계 CSV(앞 6개 수거함 × 00·01·02시) */
export function hourlyCsv(periodStart = NEW_PERIOD_START, periodEnd = NEW_PERIOD_END): string {
  const lines = [HOURLY_HEADER];
  for (const bin of mockBins.slice(0, 6)) {
    for (const hour of ['00', '01', '02']) {
      lines.push(
        [periodStart, periodEnd, bin.zone_id, bin.zone_name, bin.bin_id, bin.bin_name, `2026-11-30 ${hour}:00:00`, 3, 1, 55.5].join(','),
      );
    }
  }
  return `${lines.join('\r\n')}\r\n`;
}

export function csvFile(content: string, name: string): File {
  return new File([content], name, { type: 'text/csv' });
}

/** 내용 없는 XLSX(목은 파일명 규칙으로 결과를 정한다) */
export function xlsxFile(name: string): File {
  return new File(['xlsx'], name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

/* ───── 호출 기록 ───── */

export function resultCalls(name: ResultsCallName): number {
  return mockDb.callCount(resultsCallKey(name));
}

export function resultBodies(name: ResultsCallName): unknown[] {
  return mockDb.requestBodies(resultsCallKey(name));
}

/* ───── 화면 ───── */

/** 로그인한 상태로 전처리 결과 관리 화면을 열고, 화면 고유 요소(현재 결과 영역)가 보일 때까지 기다린다. */
export async function openResults(account: MockAccount, options: { rateLimit?: boolean } = {}) {
  mockResults.setRateLimitEnabled(options.rateLimit ?? false);
  mockDb.signIn(account);
  const app = renderApp('/admin/results');
  await screen.findByRole('region', { name: '현재 결과' }, { timeout: FIRST_LOAD_TIMEOUT_MS });
  return app;
}

export function region(name: string | RegExp): HTMLElement {
  return screen.getByRole('region', { name });
}

/** 표 본문 행의 칸 글자(상태 배지의 모양 기호처럼 aria-hidden인 글자는 뺀다) */
export function bodyRows(table: HTMLElement): string[][] {
  return Array.from(table.querySelectorAll('tbody tr'), (row) =>
    Array.from(row.querySelectorAll('th, td'), (cell) => visibleText(cell).trim()),
  );
}

/** 메뉴 트리에서 전처리 결과 관리 메뉴의 actions를 바꾼다. */
export function withResultActions(menus: MenuNode[], actions: MenuNode['actions']): MenuNode[] {
  return menus.map((menu) => ({
    ...menu,
    children: menu.children.map((child) => (child.key === 'admin_results' ? { ...child, actions } : child)),
  }));
}

/** 메뉴 트리에서 전처리 결과 관리 메뉴를 뺀다. */
export function withoutResultsMenu(menus: MenuNode[]): MenuNode[] {
  return menus.map((menu) => ({
    ...menu,
    children: menu.children.filter((child) => child.key !== 'admin_results'),
  }));
}

/** 목록 영역이 응답을 받아 그릴 때까지 기다린다. */
export async function waitForIdle(container: HTMLElement): Promise<void> {
  await waitFor(() => expect(container).toHaveAttribute('aria-busy', 'false'));
}
