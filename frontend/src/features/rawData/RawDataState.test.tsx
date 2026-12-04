/**
 * 별도 데이터 관리 탭별 상태 유지(S8 AC-5): 적용한 조건·쪽·쪽 크기는 탭을 바꿨다가 돌아와도 유지하고,
 * '조건 초기화'는 조건 없이 1쪽을 조회한다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import { mockSuperAdmin } from '../../mocks/fixtures';
import {
  bodyRows,
  conditionsRegion,
  lastRawBody,
  openRawData,
  rawBodies,
  relaxRawDataAsyncTimeout,
  resultsRegion,
  resultsTable,
  waitForResults,
} from '../../test/rawData';

beforeAll(() => {
  relaxRawDataAsyncTimeout();
});

function input(label: string): HTMLInputElement {
  return within(conditionsRegion()).getByLabelText(label);
}

describe('탭별 상태 유지(AC-5)', () => {
  it('master에서 조건 적용·2쪽 → 수거 탭 → master로 돌아오면 같은 입력값과 2쪽 결과, 조건 초기화는 조건 없이 1쪽', async () => {
    const { user } = await openRawData(mockSuperAdmin);
    await waitForResults();
    await user.type(input('수거함 유형'), '종이팩');
    await user.type(input('경보 기준 최소'), '80');
    await user.click(within(conditionsRegion()).getByRole('button', { name: '조회' }));
    await waitFor(() => expect(lastRawBody('bins')).toEqual({ bin_type: '종이팩', threshold_min: 80, page: 1, size: 20 }));
    await waitForResults();
    await user.click(within(resultsRegion()).getByRole('button', { name: '2쪽' }));
    await waitFor(() => expect(lastRawBody('bins')).toEqual({ bin_type: '종이팩', threshold_min: 80, page: 2, size: 20 }));
    await waitForResults();
    const secondPage = bodyRows(resultsTable());
    const summary = within(resultsRegion()).getByText(/^총 \d+행 중 21–/).textContent;

    // 수거 탭: 처음 열면 조건 없이 1쪽
    await user.click(screen.getByRole('tab', { name: 'collections.csv(수거)' }));
    await waitFor(() => expect(lastRawBody('collections')).toEqual({ page: 1, size: 20 }));
    await waitForResults();
    // 적용하지 않은 입력은 유지하지 않아도 된다(수거 탭 입력 후 돌아감).
    await user.type(input('수거 ID'), 'CO000001');

    const binsBefore = rawBodies('bins').length;
    await user.click(screen.getByRole('tab', { name: 'master.csv(수거함 기준)' }));
    await waitForResults();
    expect(input('수거함 유형')).toHaveValue('종이팩');
    expect(input('경보 기준 최소')).toHaveValue('80');
    expect(input('수거함 ID')).toHaveValue('');
    expect(bodyRows(resultsTable())).toEqual(secondPage);
    expect(within(resultsRegion()).getByText(/^총 \d+행 중 21–/).textContent).toBe(summary);
    expect(within(resultsRegion()).getByRole('button', { name: '2쪽' })).toHaveAttribute('aria-current', 'page');
    // 돌아온 뒤 나간 요청은 같은 조건·page
    for (const body of rawBodies('bins').slice(binsBefore)) {
      expect(body).toEqual({ bin_type: '종이팩', threshold_min: 80, page: 2, size: 20 });
    }

    // 수거 탭도 적용하지 않은 입력은 비어 있고 1쪽 상태 그대로
    await user.click(screen.getByRole('tab', { name: 'collections.csv(수거)' }));
    await waitForResults();
    expect(input('수거 ID')).toHaveValue('');

    await user.click(screen.getByRole('tab', { name: 'master.csv(수거함 기준)' }));
    await waitForResults();
    await user.click(within(conditionsRegion()).getByRole('button', { name: '조건 초기화' }));
    await waitFor(() => expect(lastRawBody('bins')).toEqual({ page: 1, size: 20 }));
    await waitForResults();
    expect(input('수거함 유형')).toHaveValue('');
    expect(input('경보 기준 최소')).toHaveValue('');
    expect(within(resultsRegion()).getByText('총 120행 중 1–20')).toBeInTheDocument();
  });

  it('쪽 크기도 탭마다 유지한다', async () => {
    const { user } = await openRawData(mockSuperAdmin, '?file=measurements');
    await waitForResults();
    await user.selectOptions(within(resultsRegion()).getByLabelText('한 페이지 행 수'), '50');
    await waitFor(() => expect(lastRawBody('measurements')).toEqual({ page: 1, size: 50 }));
    await waitForResults();
    await user.click(screen.getByRole('tab', { name: 'master.csv(수거함 기준)' }));
    await waitFor(() => expect(lastRawBody('bins')).toEqual({ page: 1, size: 20 }));
    await user.click(screen.getByRole('tab', { name: 'measurements.csv(측정)' }));
    await waitForResults();
    expect(within(resultsRegion()).getByLabelText('한 페이지 행 수')).toHaveValue('50');
    expect(within(resultsRegion()).getByText('총 45행 중 1–45')).toBeInTheDocument();
  });
});
