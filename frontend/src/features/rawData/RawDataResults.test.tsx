/**
 * 별도 데이터 관리 결과 표·파일 정보(S8 AC-4·AC-6): 열 순서·정렬 설명·건수·페이지 이동·쪽 크기·빈 결과·조회 실패,
 * 적재 기록(최신순)과 적재 전 파일 안내.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_RAW_DATA_PATHS } from '../../api/config';
import type { RawDataFilesResponse } from '../../api/types';
import { mockSuperAdmin } from '../../mocks/fixtures';
import { apiUrl } from '../../mocks/handlers';
import { mockRawData } from '../../mocks/rawDataStore';
import { server } from '../../mocks/server';
import {
  bodyRows,
  conditionsRegion,
  definitionValue,
  headerCells,
  lastRawBody,
  openRawData,
  rawCalls,
  region,
  relaxRawDataAsyncTimeout,
  resultsRegion,
  resultsTable,
  waitForResults,
} from '../../test/rawData';

beforeAll(() => {
  relaxRawDataAsyncTimeout();
});

describe('결과 표·페이지 이동(AC-4)', () => {
  it('측정 탭: 열은 measurements 헤더 순서 + 출처 + 적재 시각이고, 정렬 설명·총 건수가 보이며 값은 서버 값 그대로다', async () => {
    await openRawData(mockSuperAdmin, '?file=measurements');
    await waitForResults();
    expect(headerCells(resultsTable())).toEqual([
      'measurement_id',
      'bin_id',
      'measured_at',
      'fill_pct',
      '출처 파일명',
      '출처 행 번호',
      '적재 시각',
    ]);
    expect(
      within(resultsRegion()).getByText('측정 시각(measured_at) 최신순, 같으면 측정 ID(measurement_id) 오름차순으로 정렬합니다.'),
    ).toBeInTheDocument();
    expect(within(resultsRegion()).getByText('총 45행 중 1–20')).toBeInTheDocument();
    const rows = bodyRows(resultsTable());
    // 같은 측정 시각이면 ID 오름차순. ME000001 적재율 37.19, ME000024 적재율 92.56(=24×3719 % 10000 / 100)
    expect(rows.slice(0, 3)).toEqual([
      ['ME000001', 'B001', '2026-11-30 08:00:00', '37.19', 'measurements.csv', '2', '2026-12-01 09:05:00'],
      ['ME000024', 'B009', '2026-11-30 08:00:00', '92.56', 'measurements.csv', '25', '2026-12-01 09:05:00'],
      ['ME000002', 'B002', '2026-11-30 07:07:00', '74.38', 'measurements.csv', '3', '2026-12-01 09:05:00'],
    ]);
  });

  it('2쪽으로 가면 본문 page 2, 쪽 크기를 바꾸면 page 1과 그 size로 조회한다', async () => {
    const { user } = await openRawData(mockSuperAdmin, '?file=measurements');
    await waitForResults();
    await user.click(within(resultsRegion()).getByRole('button', { name: '2쪽' }));
    await waitFor(() => expect(lastRawBody('measurements')).toEqual({ page: 2, size: 20 }));
    await waitForResults();
    expect(within(resultsRegion()).getByText('총 45행 중 21–40')).toBeInTheDocument();

    await user.selectOptions(within(resultsRegion()).getByLabelText('한 페이지 행 수'), '10');
    await waitFor(() => expect(lastRawBody('measurements')).toEqual({ page: 1, size: 10 }));
    await waitForResults();
    expect(within(resultsRegion()).getByText('총 45행 중 1–10')).toBeInTheDocument();
    expect(bodyRows(resultsTable())).toHaveLength(10);
  });

  it('결과가 없으면 빈 안내를 보인다', async () => {
    const { user } = await openRawData(mockSuperAdmin, '?file=measurements');
    await waitForResults();
    await user.type(within(conditionsRegion()).getByLabelText('측정 ID'), 'me000001');
    await user.click(within(conditionsRegion()).getByRole('button', { name: '조회' }));
    expect(await within(resultsRegion()).findByText('조건에 맞는 원본 행이 없습니다.')).toBeInTheDocument();
    expect(within(resultsRegion()).queryByRole('table')).not.toBeInTheDocument();
    expect(lastRawBody('measurements')).toEqual({ measurement_id: 'me000001', page: 1, size: 20 });
  });

  it('조회 실패(500)는 ErrorNotice이고 다시 시도 중에는 버튼이 비활성, 성공하면 표가 보인다', async () => {
    server.use(
      http.post(apiUrl(ADMIN_RAW_DATA_PATHS.measurementsSearch), () =>
        HttpResponse.json({ code: 'INTERNAL_ERROR', message: '서버 오류', trace_id: 't-1' }, { status: 500 }),
      ),
    );
    const { user } = await openRawData(mockSuperAdmin, '?file=measurements');
    const alert = await within(resultsRegion()).findByRole('alert');
    expect(alert).toHaveTextContent('데이터를 불러오지 못했습니다');

    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.post(apiUrl(ADMIN_RAW_DATA_PATHS.measurementsSearch), async ({ request }) => {
        await gate;
        const body: unknown = await request.json();
        const outcome = mockRawData.searchMeasurements(body);
        return outcome.ok ? HttpResponse.json(outcome.data) : HttpResponse.json(outcome.body, { status: outcome.status });
      }),
    );
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(within(resultsRegion()).getByRole('button', { name: '다시 시도' })).toBeDisabled());
    release();
    await waitForResults();
    expect(bodyRows(resultsTable())[0][0]).toBe('ME000001');
  });

  it('수거 탭도 조회·페이지 이동이 된다', async () => {
    const { user } = await openRawData(mockSuperAdmin, '?file=collections');
    await waitForResults();
    expect(headerCells(resultsTable())).toEqual(['collection_id', 'bin_id', 'collected_at', '출처 파일명', '출처 행 번호', '적재 시각']);
    expect(
      within(resultsRegion()).getByText('수거 시각(collected_at) 최신순, 같으면 수거 ID(collection_id) 오름차순으로 정렬합니다.'),
    ).toBeInTheDocument();
    expect(within(resultsRegion()).getByText('총 25행 중 1–20')).toBeInTheDocument();
    expect(bodyRows(resultsTable())[0]).toEqual(['CO000001', 'B001', '2026-11-29 18:00:00', 'collections.csv', '2', '2026-12-01 09:10:00']);
    await user.click(within(resultsRegion()).getByRole('button', { name: '2쪽' }));
    await waitFor(() => expect(lastRawBody('collections')).toEqual({ page: 2, size: 20 }));
    await waitForResults();
    expect(within(resultsRegion()).getByText('총 25행 중 21–25')).toBeInTheDocument();
    expect(bodyRows(resultsTable())).toHaveLength(5);
  });

  it('master 탭의 정렬 설명', async () => {
    await openRawData(mockSuperAdmin);
    expect(within(resultsRegion()).getByText('수거함 ID(bin_id) 오름차순으로 정렬합니다.')).toBeInTheDocument();
  });
});

describe('파일 정보·적재 기록(AC-6)', () => {
  it('master 적재 기록을 펼치면 최신순으로 파일명·적재 시각·전체·적재·중복·충돌·오류가 보인다', async () => {
    const { user } = await openRawData(mockSuperAdmin);
    const info = region('파일 정보');
    const summary = await within(info).findByText(/적재 기록 \(2건/);
    const details = summary.closest('details');
    expect(details).not.toHaveAttribute('open');
    await user.click(summary);
    expect(details).toHaveAttribute('open');
    const table = within(info).getByRole('table', { name: '적재 기록' });
    expect(headerCells(table)).toEqual(['파일명', '적재 시각', '전체 행', '적재', '중복 건너뜀', '충돌(기존 행 유지)', '오류']);
    expect(bodyRows(table)).toEqual([
      ['master_update.csv', '2026-12-04 08:30:00', '11', '8', '1', '1', '1'],
      ['master.csv', '2026-12-01 09:00:00', '112', '112', '0', '0', '0'],
    ]);
  });

  it('적재 전 파일은 \'적재 전\'과 적재 안내, 빈 결과 안내가 보인다', async () => {
    server.use(
      http.get(apiUrl(ADMIN_RAW_DATA_PATHS.files), () => {
        const files: RawDataFilesResponse = {
          files: mockRawData.files().files.map((file) =>
            file.kind === 'master' ? { ...file, row_count: 0, last_loaded_at: null, loads: [] } : file,
          ),
        };
        return HttpResponse.json(files);
      }),
      http.post(apiUrl(ADMIN_RAW_DATA_PATHS.binsSearch), () => HttpResponse.json({ items: [], total: 0, page: 1, size: 20 })),
    );
    await openRawData(mockSuperAdmin);
    const info = region('파일 정보');
    await waitFor(() => expect(definitionValue(info, '마지막 적재 시각')).toBe('적재 전'));
    expect(definitionValue(info, '원본 행 수')).toBe('0');
    expect(
      within(info).getByText('원본을 아직 적재하지 않았습니다. 콘솔 적재 명령(readMe의 샘플 CSV 적재)으로 적재하세요.'),
    ).toBeInTheDocument();
    expect(within(info).getByText('적재 기록이 없습니다.')).toBeInTheDocument();
    expect(await within(resultsRegion()).findByText('조건에 맞는 원본 행이 없습니다.')).toBeInTheDocument();
    expect(rawCalls('bins')).toBe(0);
    expect(screen.queryByText('준비 중인 화면입니다.')).not.toBeInTheDocument();
  });

  it('파일 정보 조회가 실패하면 파일 정보 영역에 ErrorNotice, 결과 표는 그대로 조회된다', async () => {
    server.use(
      http.get(apiUrl(ADMIN_RAW_DATA_PATHS.files), () => HttpResponse.json({ code: 'INTERNAL_ERROR', message: '서버 오류' }, { status: 500 })),
    );
    await openRawData(mockSuperAdmin);
    expect(await within(region('파일 정보')).findByRole('alert')).toHaveTextContent('데이터를 불러오지 못했습니다');
    await waitForResults();
    // files 응답이 없어도 백엔드와 같은 헤더 순서로 열을 그린다.
    expect(headerCells(resultsTable()).slice(0, 6)).toEqual(['bin_id', 'bin_name', 'zone_id', 'zone_name', 'bin_type', 'threshold_pct']);
  });
});
