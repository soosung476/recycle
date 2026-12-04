/**
 * 전처리 결과 관리 화면 접근·권한(S7 AC-1). 지연 로딩 화면은 h1(대체 화면에도 있음)이 아니라 화면 고유 요소를 기다린다.
 */
import { screen, within } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import { mockDb } from '../../mocks/db';
import { adminMenusFor, mockAdmin, mockMidAdmin, mockSuperAdmin } from '../../mocks/fixtures';
import { FIRST_LOAD_TIMEOUT_MS } from '../../test/dashboard';
import { renderApp } from '../../test/renderApp';
import { bodyRows, openResults, region, relaxResultsAsyncTimeout, resultCalls, withoutResultsMenu } from '../../test/results';

beforeAll(() => {
  relaxResultsAsyncTimeout();
});

describe('전처리 결과 관리 접근(AC-1)', () => {
  it('최고관리자: 현재 결과(기간·반영 시각·현재 파일 두 개)와 결과 올리기 영역이 보인다', async () => {
    await openResults(mockSuperAdmin);
    const active = region('현재 결과');
    // 시드 현재 결과: 11/29가 먼저(시작 최신순), 11/28
    const periods = await within(active).findAllByRole('article');
    expect(periods.map((period) => within(period).getByRole('heading').textContent)).toEqual([
      '2026-11-29 00:00:00 ~ 2026-11-29 12:00:00',
      '2026-11-28 00:00:00 ~ 2026-11-28 12:00:00',
    ]);
    const first = periods[0];
    expect(within(first).getByText('반영 시각', { selector: 'dt' }).nextElementSibling).toHaveTextContent('2026-11-30 09:30:00');
    expect(within(first).getByText('업로드 시각', { selector: 'dt' }).nextElementSibling).toHaveTextContent('2026-11-30 09:30:00');
    const rows = bodyRows(within(first).getByRole('table'));
    expect(rows.map((row) => row.slice(0, 5))).toEqual([
      ['최신 상태', 'bin_latest.xlsx', 'XLSX', 'latest-pin', '2026-11-30 09:30:00'],
      ['시간대 집계', 'bin_hourly.xlsx', 'XLSX', 'hourly-pin', '2026-11-30 09:30:00'],
    ]);
    // 이전 업로드 목록·파일 다운로드는 없다.
    expect(within(active).queryByRole('link')).not.toBeInTheDocument();
    expect(within(active).queryByRole('button')).not.toBeInTheDocument();

    const upload = region('결과 올리기·반영');
    expect(within(upload).getByLabelText('결과 종류')).toBeInTheDocument();
    expect(within(upload).getByLabelText(/출력 Pin/)).toBeInTheDocument();
    expect(within(upload).getByLabelText(/결과 파일/)).toHaveAttribute('accept', '.xlsx,.csv');
    expect(within(upload).getByRole('button', { name: '새 묶음으로 올리기' })).toBeEnabled();
    expect(within(upload).queryByText('결과를 올리고 반영할 권한이 없습니다.')).not.toBeInTheDocument();
    // 기간 입력은 없다(서버가 파일에서 읽음).
    expect(within(upload).queryByLabelText(/기간/)).not.toBeInTheDocument();
    expect(region('반영된 결과 행')).toBeInTheDocument();
    // 더는 '준비 중' 화면이 아니다.
    expect(screen.queryByText('준비 중인 화면입니다.')).not.toBeInTheDocument();
  });

  it('중간관리자도 기본 권한(read·apply·download)으로 결과 올리기 컨트롤이 보인다', async () => {
    await openResults(mockMidAdmin);
    expect(within(region('결과 올리기·반영')).getByRole('button', { name: '새 묶음으로 올리기' })).toBeInTheDocument();
  });

  it('일반 관리자(read·download): 현재 결과·반영 행은 보이지만 올리기·취소·반영 컨트롤 대신 권한 안내가 보인다', async () => {
    await openResults(mockAdmin);
    expect(await within(region('현재 결과')).findAllByRole('article')).toHaveLength(2);
    const upload = region('결과 올리기·반영');
    expect(within(upload).getByText('결과를 올리고 반영할 권한이 없습니다.')).toBeInTheDocument();
    expect(within(upload).queryByRole('button', { name: /올리기/ })).not.toBeInTheDocument();
    expect(within(upload).queryByLabelText(/결과 파일/)).not.toBeInTheDocument();
    expect(within(upload).queryByRole('button', { name: '반영' })).not.toBeInTheDocument();
    expect(within(upload).queryByRole('button', { name: '묶음 취소' })).not.toBeInTheDocument();
    const rows = region('반영된 결과 행');
    expect(await within(rows).findByRole('region', { name: '최신 상태 행' })).toBeInTheDocument();
    expect(resultCalls('upload')).toBe(0);
  });

  it('admin_results 메뉴가 없는 관리자는 403 화면이고 결과 API를 부르지 않는다', async () => {
    mockDb.setMenus('mid_admin', withoutResultsMenu(adminMenusFor('mid_admin')));
    mockDb.signIn(mockMidAdmin);
    renderApp('/admin/results');
    expect(await screen.findByRole('heading', { name: '권한 없음' }, { timeout: FIRST_LOAD_TIMEOUT_MS })).toBeInTheDocument();
    expect(screen.getByText('이 화면을 볼 권한이 없습니다. (403)')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '현재 결과' })).not.toBeInTheDocument();
    expect(resultCalls('active')).toBe(0);
  });
});
