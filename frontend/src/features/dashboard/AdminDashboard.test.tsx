import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { describe, expect, it } from 'vitest';
import { DASHBOARD_PATHS } from '../../api/config';
import { mockDb } from '../../mocks/db';
import { mockSuperAdmin } from '../../mocks/fixtures';
import { apiUrl } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import {
  commas,
  dashboardCalls,
  DEFAULT_PERIOD,
  expectedTotals,
  expectKpis,
  FIRST_LOAD_TIMEOUT_MS,
  metaValue,
  OTHER_PERIOD,
  pct,
  resultSetOf,
  summaryBodies,
  zoneDetailRows,
} from '../../test/dashboard';
import { renderApp } from '../../test/renderApp';

describe('관리자 대시보드(AC-4, mock-superadmin)', () => {
  it('(①) filters를 불러오는 동안 Spinner를 보이고, 응답 뒤 KPI를 보인다', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // 응답을 붙잡아 두었다가 원래 핸들러로 넘긴다(아무것도 돌려주지 않으면 다음 핸들러가 처리한다).
    server.use(
      http.get(
        apiUrl(DASHBOARD_PATHS.admin.filters),
        async () => {
          await gate;
        },
        { once: true },
      ),
    );
    mockDb.signIn(mockSuperAdmin);
    renderApp('/admin/dashboard');

    // 로그인 복원 스피너가 끝나고 대시보드 제목이 보인 뒤, 응답이 늦으면 대시보드 스피너가 보인다.
    expect(
      await screen.findByRole('heading', { level: 1, name: '대시보드' }, { timeout: FIRST_LOAD_TIMEOUT_MS }),
    ).toBeInTheDocument();
    const spinner = await screen.findByRole('status', {}, { timeout: FIRST_LOAD_TIMEOUT_MS });
    expect(spinner).toHaveTextContent('대시보드를 불러오는 중입니다');
    expect(screen.queryByRole('region', { name: '현재 기준 초과 수거함' })).not.toBeInTheDocument();

    release();

    expect(
      await screen.findByRole('region', { name: '현재 기준 초과 수거함' }, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('(①) 처음 불러오는 스피너는 filters에서 summary 단계로 넘어가도 같은 스피너로 이어진다(깜빡이지 않음)', async () => {
    let releaseFilters: () => void = () => {};
    const filtersGate = new Promise<void>((resolve) => {
      releaseFilters = resolve;
    });
    let releaseSummary: () => void = () => {};
    const summaryGate = new Promise<void>((resolve) => {
      releaseSummary = resolve;
    });
    let heldSummaries = 0;
    server.use(
      http.get(
        apiUrl(DASHBOARD_PATHS.admin.filters),
        async () => {
          await filtersGate;
        },
        { once: true },
      ),
      http.post(apiUrl(DASHBOARD_PATHS.admin.summary), async () => {
        heldSummaries += 1;
        await summaryGate;
      }),
    );
    mockDb.signIn(mockSuperAdmin);
    renderApp('/admin/dashboard');
    await screen.findByRole('heading', { level: 1, name: '대시보드' }, { timeout: FIRST_LOAD_TIMEOUT_MS });

    // filters 단계에서 스피너가 보인다.
    const spinner = await screen.findByRole('status', {}, { timeout: FIRST_LOAD_TIMEOUT_MS });
    expect(spinner).toHaveTextContent('대시보드를 불러오는 중입니다');

    // filters가 오고 summary를 기다리는 단계로 넘어가도, 같은 스피너가 곧바로 그대로 보인다
    // (단계마다 새 스피너가 300ms 지연을 다시 시작하면 이 사이에 사라진다).
    releaseFilters();
    await screen.findByRole('region', { name: '조회 조건' });
    await waitFor(() => expect(heldSummaries).toBeGreaterThanOrEqual(1));
    expect(spinner).toBeInTheDocument();
    expect(screen.getByRole('status')).toBe(spinner);
    expect(screen.queryByRole('region', { name: '현재 기준 초과 수거함' })).not.toBeInTheDocument();

    releaseSummary();
    expect(
      await screen.findByRole('region', { name: '현재 기준 초과 수거함' }, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('(②③④⑤) 기본 기간·업로드 시각, 원본 행에서 다시 계산한 KPI, 15개 구역 표, 관리자 API 호출을 확인한다', async () => {
    mockDb.signIn(mockSuperAdmin);
    renderApp('/admin/dashboard');
    await screen.findByRole(
      'region',
      { name: '현재 기준 초과 수거함' },
      { timeout: FIRST_LOAD_TIMEOUT_MS },
    );

    // ② 기본 기간(가장 최근 반영)과 결과 파일별 업로드 시각
    expect(metaValue('기준 기간')).toBe(
      '2026-11-29 00:00:00 ~ 2026-11-29 12:00:00 (KST, 종료 시각 제외)',
    );
    const upload = metaValue('결과 업로드 시각');
    expect(upload).toContain('최신 상태(bin_latest.xlsx) 2026-11-30 09:30:00');
    expect(upload).toContain('시간대 집계(bin_hourly.xlsx) 2026-11-30 09:30:00');
    expect(metaValue('마지막으로 불러온 시각')).toMatch(/^\d{2}:\d{2}:\d{2}$/);
    expect(screen.getByText('1분마다 자동으로 새로 고칩니다.')).toBeInTheDocument();

    // ③ KPI: 원본 행에서 다시 계산한 값, 단위(개·건), 천 단위 쉼표, 미확인 수, 초과 관측률
    const expected = expectedTotals(DEFAULT_PERIOD);
    expect(expected.binCount).toBe(120);
    expect(expected.unknownBinCount).toBeGreaterThan(0);
    expect(expected.measurementCount).toBeGreaterThanOrEqual(1000);
    expectKpis(expected);
    expect(screen.getByText(`${commas(expected.measurementCount)}건`, { exact: false })).toBeInTheDocument();
    expect(commas(expected.measurementCount)).toContain(',');

    // ④ 구역·기간 상세 표: 15행, 구역 ID 순, 이름이 겹치는 구역에만 ID
    const rows = zoneDetailRows();
    expect(rows).toHaveLength(15);
    const labels = rows.map((row) => row[0]);
    expect(labels[0]).toBe('금촌2동 행정복지센터');
    expect(labels[1]).toBe('운정1동 행정복지센터 · PZ002');
    expect(labels[3]).toBe('월롱면 행정복지센터 · PZ004');
    expect(labels[4]).toBe('운정1동 행정복지센터 · PZ005');
    expect(labels[14]).toBe('월롱면 행정복지센터 · PZ015');
    expect(labels.filter((label) => label.includes(' · '))).toHaveLength(4);
    // 첫 행(PZ001)의 수치도 원본 행에서 다시 계산한 값과 같다.
    const zone1 = expectedTotals(DEFAULT_PERIOD, ['PZ001']);
    expect(rows[0]).toEqual([
      '금촌2동 행정복지센터',
      commas(zone1.binCount),
      commas(zone1.overBinCount),
      commas(zone1.unknownBinCount),
      commas(zone1.measurementCount),
      commas(zone1.overCount),
      zone1.overRatePct === null ? '—' : pct(zone1.overRatePct),
    ]);

    // ⑤ 요청 경로·본문: 관리자 경로만, summary 본문은 POST 본문(쿼리 없음)
    const adminCalls = dashboardCalls('admin');
    expect(adminCalls.filters).toBeGreaterThanOrEqual(1);
    expect(adminCalls.summary).toBeGreaterThanOrEqual(1);
    await expect.poll(() => dashboardCalls('admin').binHourly).toBeGreaterThanOrEqual(1);
    expect(summaryBodies('admin')).toContainEqual({ period_start: DEFAULT_PERIOD, zone_id: null });
    expect(summaryBodies('admin')[0]).toEqual({ period_start: DEFAULT_PERIOD, zone_id: null });
    // 나머지 summary는 기본 비교 기간(같은 조건의 다른 기간)이다.
    expect(new Set(summaryBodies('admin').map((body) => JSON.stringify(body)))).toEqual(
      new Set([
        JSON.stringify({ period_start: DEFAULT_PERIOD, zone_id: null }),
        JSON.stringify({ period_start: OTHER_PERIOD, zone_id: null }),
      ]),
    );
    expect(dashboardCalls('user')).toEqual({ filters: 0, summary: 0, binHourly: 0 });
  });

  it('차트 1의 표로 보기는 구역별 초과 관측 건수(건)를 원본 행 합계로 보인다', async () => {
    mockDb.signIn(mockSuperAdmin);
    renderApp('/admin/dashboard');
    const card = await screen.findByRole(
      'region',
      { name: '구역별 기준 초과 건수' },
      { timeout: FIRST_LOAD_TIMEOUT_MS },
    );

    const chart = within(card).getByRole('img');
    expect(chart.getAttribute('aria-label')).toMatch(/^구역별 기준 초과 건수 가로 막대 차트\. 구역 15개/);
    const table = card.querySelector('details table') as HTMLTableElement;
    const rows = Array.from(table.querySelectorAll('tbody tr'), (row) =>
      Array.from(row.querySelectorAll('th, td'), (cell) => cell.textContent),
    );
    const set = resultSetOf(DEFAULT_PERIOD);
    const zoneIds = [...new Set(set.latest.map((row) => row.zone_id))].sort();
    expect(rows.map((row) => row[1])).toEqual(
      zoneIds.map((zoneId) =>
        commas(
          set.hourly
            .filter((row) => row.zone_id === zoneId)
            .reduce((sum, row) => sum + row.over_count, 0),
        ),
      ),
    );
    expect(within(card).getByText('표로 보기')).toBeInTheDocument();
  });
});
