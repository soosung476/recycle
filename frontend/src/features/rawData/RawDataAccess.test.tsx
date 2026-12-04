/**
 * 별도 데이터 관리 화면 접근·파일 탭(S8 AC-1). 지연 로딩 화면은 h1(대체 화면에도 있음)이 아니라 화면 고유 요소를 기다린다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import { mockDb } from '../../mocks/db';
import { adminMenusFor, mockAdmin, mockMidAdmin, mockSuperAdmin } from '../../mocks/fixtures';
import { FIRST_LOAD_TIMEOUT_MS } from '../../test/dashboard';
import {
  bodyRows,
  definitionValue,
  lastRawBody,
  openRawData,
  rawCalls,
  region,
  relaxRawDataAsyncTimeout,
  resultsRegion,
  resultsTable,
  waitForResults,
} from '../../test/rawData';
import { renderApp } from '../../test/renderApp';

beforeAll(() => {
  relaxRawDataAsyncTimeout();
});

const TAB_NAMES = ['master.csv(수거함 기준)', 'measurements.csv(측정)', 'collections.csv(수거)'];

describe('별도 데이터 관리 접근·파일 탭(AC-1)', () => {
  it('최고관리자: 파일 탭 3개, master 선택, 파일 정보와 첫 쪽 행이 보인다', async () => {
    await openRawData(mockSuperAdmin);
    const tabs = within(screen.getByRole('tablist', { name: '원본 파일' })).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(TAB_NAMES);
    expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
    const panel = screen.getByRole('tabpanel');
    expect(tabs[0]).toHaveAttribute('aria-controls', panel.id);
    expect(panel).toHaveAttribute('aria-labelledby', tabs[0].id);
    expect(panel).toHaveAccessibleName('master.csv(수거함 기준)');

    const info = region('파일 정보');
    await waitFor(() => expect(definitionValue(info, '테이블')).toBe('raw_bins'));
    expect(definitionValue(info, '원본 행 수')).toBe('120');
    expect(definitionValue(info, '마지막 적재 시각')).toBe('2026-12-04 08:30:00');
    expect(definitionValue(info, 'CSV 헤더')).toBe('bin_id, bin_name, zone_id, zone_name, bin_type, threshold_pct');

    await waitForResults();
    const rows = bodyRows(resultsTable());
    expect(rows).toHaveLength(20);
    expect(rows[0]).toEqual([
      'B001',
      '금촌2동 행정복지센터 실습 1호',
      'PZ001',
      '금촌2동 행정복지센터',
      '종이팩',
      '80',
      'master.csv',
      '2',
      '2026-12-01 09:00:00',
    ]);
    expect(rows[19][0]).toBe('B020');
    expect(within(resultsRegion()).getByText('총 120행 중 1–20')).toBeInTheDocument();
    expect(rawCalls('files')).toBeGreaterThanOrEqual(1);
    expect(rawCalls('bins')).toBeGreaterThanOrEqual(1);
    expect(lastRawBody('bins')).toEqual({ page: 1, size: 20 });
    expect(rawCalls('measurements')).toBe(0);
    expect(rawCalls('collections')).toBe(0);

    // 조회 전용: 등록·수정·삭제 컨트롤이 없고 '준비 중' 화면이 아니다.
    expect(screen.queryByRole('button', { name: /등록|수정|삭제|적재/ })).not.toBeInTheDocument();
    expect(screen.queryByText('준비 중인 화면입니다.')).not.toBeInTheDocument();
  });

  it('?file=measurements로 열면 측정 탭이 선택되고, 탭을 바꾸면 URL file이 바뀐다(클릭·화살표)', async () => {
    const { router, user } = await openRawData(mockSuperAdmin, '?file=measurements');
    expect(screen.getByRole('tab', { name: 'measurements.csv(측정)' })).toHaveAttribute('aria-selected', 'true');
    await waitForResults();
    expect(rawCalls('bins')).toBe(0);
    expect(lastRawBody('measurements')).toEqual({ page: 1, size: 20 });
    expect(definitionValue(region('파일 정보'), '테이블')).toBe('raw_bin_measurements');

    await user.click(screen.getByRole('tab', { name: 'collections.csv(수거)' }));
    await waitFor(() => expect(router.state.location.search).toBe('?file=collections'));
    expect(screen.getByRole('tab', { name: 'collections.csv(수거)' })).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(lastRawBody('collections')).toEqual({ page: 1, size: 20 }));

    // 오른쪽 화살표는 처음(master)으로 돈다.
    await user.keyboard('{ArrowRight}');
    await waitFor(() => expect(router.state.location.search).toBe('?file=master'));
    expect(screen.getByRole('tab', { name: 'master.csv(수거함 기준)' })).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    await waitFor(() => expect(router.state.location.search).toBe('?file=collections'));
  });

  it('모르는 file 값은 master 탭이다', async () => {
    await openRawData(mockSuperAdmin, '?file=unknown');
    expect(screen.getByRole('tab', { name: 'master.csv(수거함 기준)' })).toHaveAttribute('aria-selected', 'true');
  });

  it.each([
    ['일반 관리자', mockAdmin],
    ['중간관리자', mockMidAdmin],
  ])('%s도 조회할 수 있다', async (_label, account) => {
    await openRawData(account);
    await waitForResults();
    expect(bodyRows(resultsTable())[0][0]).toBe('B001');
  });

  it('admin_raw_data 메뉴가 없는 관리자는 403 화면이고 원본 API를 부르지 않는다', async () => {
    mockDb.setMenus(
      'admin',
      adminMenusFor('admin').map((menu) => ({
        ...menu,
        children: menu.children.filter((child) => child.key !== 'admin_raw_data'),
      })),
    );
    mockDb.signIn(mockAdmin);
    renderApp('/admin/raw-data');
    expect(await screen.findByRole('heading', { name: '권한 없음' }, { timeout: FIRST_LOAD_TIMEOUT_MS })).toBeInTheDocument();
    expect(screen.queryByRole('tablist', { name: '원본 파일' })).not.toBeInTheDocument();
    expect(rawCalls('files')).toBe(0);
    expect(rawCalls('bins')).toBe(0);
  });
});
