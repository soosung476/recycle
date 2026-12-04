/**
 * 별도 데이터 관리 조회 조건(S8 AC-2·AC-3): 검색 본문, 화면 검사(요청하지 않음), 서버 field 오류 표시.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_RAW_DATA_PATHS } from '../../api/config';
import { mockSuperAdmin } from '../../mocks/fixtures';
import { apiUrl } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import {
  bodyRows,
  conditionsRegion,
  lastRawBody,
  openRawData,
  rawCalls,
  relaxRawDataAsyncTimeout,
  resultsRegion,
  resultsTable,
  waitForResults,
} from '../../test/rawData';
import { fieldErrorOf, type RenderedApp } from '../../test/renderApp';

beforeAll(() => {
  relaxRawDataAsyncTimeout();
});

function input(label: string): HTMLElement {
  return within(conditionsRegion()).getByLabelText(label);
}

async function submit(user: RenderedApp['user']): Promise<void> {
  await user.click(within(conditionsRegion()).getByRole('button', { name: '조회' }));
}

describe('master 조회 조건(AC-2)', () => {
  it('이름(공백 제거)·구역 ID·경보 기준·적재일로 조회하면 본문에 그 조건만 실리고 결과 건수가 목 필터와 같다', async () => {
    const { user } = await openRawData(mockSuperAdmin);
    await waitForResults();
    await user.type(input('수거함 이름'), ' 행정 ');
    await user.type(input('구역 ID'), 'PZ002');
    await user.type(input('경보 기준 최소'), '70');
    await user.type(input('경보 기준 최대'), '90');
    await user.type(input('적재일 시작'), '2026-12-01');
    await user.type(input('적재일 종료'), '2026-12-03');
    await submit(user);

    await waitFor(() =>
      expect(lastRawBody('bins')).toEqual({
        bin_name: '행정',
        zone_id: 'PZ002',
        threshold_min: 70,
        threshold_max: 90,
        loaded_from: '2026-12-01 00:00:00',
        loaded_to: '2026-12-04 00:00:00',
        page: 1,
        size: 20,
      }),
    );
    await waitForResults();
    // PZ002(운정1동 행정복지센터) 수거함 B009~B016 8개: 이름에 '행정', 경보 기준 75~85, 12/01 적재
    const rows = bodyRows(resultsTable());
    expect(rows.map((row) => row[0])).toEqual(['B009', 'B010', 'B011', 'B012', 'B013', 'B014', 'B015', 'B016']);
    expect(within(resultsRegion()).getByText('총 8행 중 1–8')).toBeInTheDocument();
  });

  it('입력란에 일치 방식 안내와 길이 상한(ID 50·이름 100·유형 50)이 있다', async () => {
    await openRawData(mockSuperAdmin);
    expect(input('수거함 ID')).toHaveAttribute('maxlength', '50');
    expect(input('수거함 ID')).toHaveAccessibleDescription('정확히 일치(대소문자 구분)');
    expect(input('수거함 이름')).toHaveAttribute('maxlength', '100');
    expect(input('수거함 이름')).toHaveAccessibleDescription('부분 일치(대소문자 무시)');
    expect(input('구역 이름')).toHaveAttribute('maxlength', '100');
    expect(input('수거함 유형')).toHaveAttribute('maxlength', '50');
    expect(input('경보 기준 최소')).toHaveAccessibleDescription('이 값 이상(범위 포함)');
    expect(input('적재일 종료')).toHaveAccessibleDescription('이 날 24:00까지(KST, 종료일 포함)');
    expect(within(conditionsRegion()).getByText(/master에는 업무 날짜가 없어 적재 시각으로 기간을 거릅니다/)).toBeInTheDocument();
  });

  it('한쪽 날짜만 넣을 수 있다(종료일만 → loaded_to만)', async () => {
    const { user } = await openRawData(mockSuperAdmin);
    await waitForResults();
    await user.type(input('적재일 종료'), '2026-12-03');
    await submit(user);
    await waitFor(() => expect(lastRawBody('bins')).toEqual({ loaded_to: '2026-12-04 00:00:00', page: 1, size: 20 }));
    await waitForResults();
    // 12/04 갱신 파일로 넣은 B113~B120은 빠진다.
    expect(within(resultsRegion()).getByText('총 112행 중 1–20')).toBeInTheDocument();
  });
});

describe('측정 조회 조건 검사(AC-3)', () => {
  it('측정일 시작 > 종료면 종료일 입력란 오류이고 요청하지 않는다', async () => {
    const { user } = await openRawData(mockSuperAdmin, '?file=measurements');
    await waitForResults();
    const before = rawCalls('measurements');
    await user.type(input('측정일 시작'), '2026-11-30');
    await user.type(input('측정일 종료'), '2026-11-29');
    await submit(user);
    expect(fieldErrorOf(input('측정일 종료'))).toHaveTextContent('종료일은 시작일과 같거나 뒤여야 합니다.');
    expect(fieldErrorOf(input('측정일 시작'))).toBeNull();
    expect(input('측정일 종료')).toHaveFocus();
    expect(rawCalls('measurements')).toBe(before);
  });

  it('적재율 최소 > 최대면 최대 입력란 오류이고 요청하지 않는다', async () => {
    const { user } = await openRawData(mockSuperAdmin, '?file=measurements');
    await waitForResults();
    const before = rawCalls('measurements');
    await user.type(input('적재율 최소'), '60.5');
    await user.type(input('적재율 최대'), '60.25');
    await submit(user);
    expect(fieldErrorOf(input('적재율 최대'))).toHaveTextContent('최대는 최소보다 작을 수 없습니다.');
    expect(rawCalls('measurements')).toBe(before);
  });

  it.each(['abc', '1e2', 'Infinity', '12.3.4', '0x10'])('적재율 최소에 숫자가 아닌 값(%s)이면 그 입력란 오류이고 요청하지 않는다', async (value) => {
    const { user } = await openRawData(mockSuperAdmin, '?file=measurements');
    await waitForResults();
    const before = rawCalls('measurements');
    await user.type(input('적재율 최소'), value);
    await submit(user);
    expect(fieldErrorOf(input('적재율 최소'))).toHaveTextContent('숫자(십진수)로 입력하세요.');
    expect(screen.getByRole('alert')).toHaveTextContent('입력값을 확인해 주세요.');
    expect(rawCalls('measurements')).toBe(before);
  });

  it('서버 400 INVALID_NUMBER_RANGE(fill_max)는 적재율 최대, INVALID_DATETIME(measured_from)은 측정일 시작 입력란에 보인다', async () => {
    const { user } = await openRawData(mockSuperAdmin, '?file=measurements');
    await waitForResults();
    server.use(
      http.post(apiUrl(ADMIN_RAW_DATA_PATHS.measurementsSearch), () =>
        HttpResponse.json(
          { code: 'INVALID_NUMBER_RANGE', message: '최솟값은 최댓값보다 클 수 없습니다.', field: 'fill_max' },
          { status: 400 },
        ),
      ),
    );
    await user.type(input('적재율 최소'), '10');
    await submit(user);
    await waitFor(() => expect(fieldErrorOf(input('적재율 최대'))).toHaveTextContent('최솟값은 최댓값보다 클 수 없습니다.'));
    expect(within(resultsRegion()).getByText('조회 조건을 확인하세요.')).toBeInTheDocument();

    server.use(
      http.post(apiUrl(ADMIN_RAW_DATA_PATHS.measurementsSearch), () =>
        HttpResponse.json(
          { code: 'INVALID_DATETIME', message: 'YYYY-MM-DD HH:mm:ss 형식으로 입력하세요.', field: 'measured_from' },
          { status: 400 },
        ),
      ),
    );
    await user.type(input('측정 ID'), 'ME000001');
    await submit(user);
    await waitFor(() => expect(fieldErrorOf(input('측정일 시작'))).toHaveTextContent('YYYY-MM-DD HH:mm:ss 형식으로 입력하세요.'));
    expect(fieldErrorOf(input('적재율 최대'))).toBeNull();
  });

  it('입력란에 맞출 수 없는 서버 오류(field 없음·page)는 조건 영역 위에 보인다', async () => {
    const { user } = await openRawData(mockSuperAdmin, '?file=measurements');
    await waitForResults();
    server.use(
      http.post(apiUrl(ADMIN_RAW_DATA_PATHS.measurementsSearch), () =>
        HttpResponse.json({ code: 'VALIDATION_ERROR', message: '페이지 번호가 올바르지 않습니다.', field: 'page' }, { status: 400 }),
      ),
    );
    await user.type(input('수거함 ID'), 'B001');
    await submit(user);
    const alert = await within(conditionsRegion()).findByRole('alert');
    expect(alert).toHaveTextContent('페이지 번호가 올바르지 않습니다.');
  });
});
