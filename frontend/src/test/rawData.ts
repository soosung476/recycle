/**
 * 별도 데이터 관리 테스트 도우미(S8). 기대값은 화면·목 모듈의 계산 함수를 쓰지 않고 테스트가 따로 적는다.
 */
import { configure, screen, waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';
import { mockDb } from '../mocks/db';
import type { MockAccount } from '../mocks/fixtures';
import { rawDataCallKey, type RawDataCallName } from '../mocks/handlers';
import { FIRST_LOAD_TIMEOUT_MS } from './dashboard';
import { renderApp } from './renderApp';

export const RAW_DATA_ASYNC_TIMEOUT_MS = 4000;

export function relaxRawDataAsyncTimeout(): void {
  configure({ asyncUtilTimeout: RAW_DATA_ASYNC_TIMEOUT_MS });
}

export function rawCalls(name: RawDataCallName): number {
  return mockDb.callCount(rawDataCallKey(name));
}

export function rawBodies(name: RawDataCallName): unknown[] {
  return mockDb.requestBodies(rawDataCallKey(name));
}

export function lastRawBody(name: RawDataCallName): unknown {
  return rawBodies(name).at(-1);
}

/**
 * 로그인한 상태로 별도 데이터 관리 화면을 열고, 화면 고유 요소(파일 탭 목록)가 보일 때까지 기다린다
 * (h1은 지연 로딩 대체 화면에도 있다).
 */
export async function openRawData(account: MockAccount, search = '') {
  mockDb.signIn(account);
  const app = renderApp(`/admin/raw-data${search}`);
  await screen.findByRole('tablist', { name: '원본 파일' }, { timeout: FIRST_LOAD_TIMEOUT_MS });
  return app;
}

export function region(name: string | RegExp): HTMLElement {
  return screen.getByRole('region', { name });
}

export function resultsRegion(): HTMLElement {
  return region('조회 결과');
}

export function conditionsRegion(): HTMLElement {
  return region('조회 조건');
}

/** 결과 표가 응답을 받아 그릴 때까지 기다린다. */
export async function waitForResults(): Promise<void> {
  await waitFor(() => expect(resultsRegion()).toHaveAttribute('aria-busy', 'false'));
}

/** 결과 표의 머리글 글자 */
export function headerCells(table: HTMLElement): string[] {
  return Array.from(table.querySelectorAll('thead th'), (cell) => (cell.textContent ?? '').trim());
}

/** 표 본문 행의 칸 글자 */
export function bodyRows(table: HTMLElement): string[][] {
  return Array.from(table.querySelectorAll('tbody tr'), (row) =>
    Array.from(row.querySelectorAll('th, td'), (cell) => (cell.textContent ?? '').trim()),
  );
}

export function resultsTable(): HTMLElement {
  return within(resultsRegion()).getByRole('table');
}

/** 정의 목록(dt 이름)의 값 */
export function definitionValue(container: HTMLElement, term: string): string {
  const dt = within(container).getByText(term, { selector: 'dt' });
  return (dt.nextElementSibling?.textContent ?? '').trim();
}
