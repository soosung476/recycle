/**
 * 묶음 검사 결과·오류 행 CSV·취소·반영 오류·캐시 무효화(S7 AC-5·AC-6·AC-7).
 */
import { waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ADMIN_RESULT_PATHS } from '../../api/config';
import { mockDb } from '../../mocks/db';
import { adminMenusFor, mockSuperAdmin } from '../../mocks/fixtures';
import { apiUrl, binsCallKey, dashboardCallKey } from '../../mocks/handlers';
import { mockResults } from '../../mocks/resultsStore';
import { server } from '../../mocks/server';
import type { RenderedApp } from '../../test/renderApp';
import {
  bodyRows,
  csvFile,
  hourlyCsv,
  latestCsv,
  LONG_TEST_TIMEOUT_MS,
  openResults,
  region,
  relaxResultsAsyncTimeout,
  resultCalls,
  enableNodeMultipart,
  withResultActions,
  xlsxFile,
} from '../../test/results';
import { binsApi } from '../bins/binsApi';
import { dashboardApi } from '../dashboard/dashboardApi';

type User = RenderedApp['user'];

beforeAll(() => {
  relaxResultsAsyncTimeout();
});

enableNodeMultipart();

const SAMPLE_RANGE = '2026-11-28 00:00:00 ~ 2026-11-28 12:00:00';
const APPLY_PATH = '/api/v1/admin/results/batches/:batchId/apply';

function uploadArea(): HTMLElement {
  return region('결과 올리기·반영');
}

async function upload(user: User, file: File, options: { type?: 'bin_latest' | 'bin_hourly'; into?: boolean } = {}) {
  const area = uploadArea();
  await user.selectOptions(within(area).getByLabelText('결과 종류'), options.type ?? 'bin_latest');
  const pin = within(area).getByLabelText(/출력 Pin/);
  await user.clear(pin);
  await user.type(pin, 'pin-a');
  await user.upload(within(area).getByLabelText(/결과 파일/), file);
  const before = resultCalls('upload');
  await user.click(within(area).getByRole('button', { name: options.into ? '이 묶음에 올리기' : '새 묶음으로 올리기' }));
  await waitFor(() => expect(resultCalls('upload')).toBe(before + 1));
}

async function selectedBatch(range: string): Promise<HTMLElement> {
  const batch = await within(uploadArea()).findByRole('region', { name: '선택한 묶음' });
  await waitFor(() => expect(within(batch).getByText('기준 기간').nextElementSibling).toHaveTextContent(range));
  return batch;
}

/** 11/28 기간에 오류 있는 최신 상태(120건) + 유효한 시간대 집계 묶음 */
async function erroredBatch(user: User): Promise<HTMLElement> {
  await upload(user, xlsxFile('bin_latest_error.xlsx'));
  await selectedBatch(SAMPLE_RANGE);
  await upload(user, xlsxFile('bin_hourly.xlsx'), { type: 'bin_hourly', into: true });
  const batch = await selectedBatch(SAMPLE_RANGE);
  await within(batch).findByText('유효');
  return batch;
}

/** 새 기간의 ready 묶음 */
async function readyBatch(user: User): Promise<HTMLElement> {
  await upload(user, csvFile(latestCsv(), 'bin_latest.csv'));
  await selectedBatch('2026-11-30 00:00:00');
  await upload(user, csvFile(hourlyCsv(), 'bin_hourly.csv'), { type: 'bin_hourly', into: true });
  const batch = await selectedBatch('2026-11-30 00:00:00');
  await waitFor(() => expect(within(batch).getByRole('button', { name: '반영' })).toBeEnabled());
  return batch;
}

async function confirmApply(user: User, batch: HTMLElement) {
  await user.click(within(batch).getByRole('button', { name: '반영' }));
  await user.click(within(within(batch).getByRole('group', { name: '반영 확인' })).getByRole('button', { name: '반영하기' }));
}

describe('행 오류가 있는 칸과 오류 행 CSV(AC-5)', () => {
  it("'오류 120건'(색+텍스트)·오류 표 100행·'처음 100건만 표시'이고 반영은 비활성(오류가 있는 종류)", async () => {
    const { user } = await openResults(mockSuperAdmin);
    const batch = await erroredBatch(user);
    const latest = within(batch).getByRole('region', { name: '최신 상태 칸' });
    const badge = within(latest).getByText('오류 120건');
    expect(badge).toHaveAttribute('data-tone', 'warning');
    expect(within(latest).getByText('처음 100건만 표시, 전체는 오류 행 CSV')).toBeInTheDocument();
    const rows = bodyRows(within(latest).getByRole('table', { name: '최신 상태 오류 행' }));
    expect(rows).toHaveLength(100);
    expect(rows[0]).toEqual(['2', 'fill_pct', '0~100 범위를 벗어났습니다.']);
    const apply = within(batch).getByRole('button', { name: '반영' });
    expect(apply).toBeDisabled();
    expect(apply).toHaveAccessibleDescription('반영할 수 없습니다(오류가 있는 종류: 최신 상태).');
    // 유효한 칸에는 내려받기 버튼이 없다.
    const hourly = within(batch).getByRole('region', { name: '시간대 집계 칸' });
    expect(within(hourly).queryByRole('button', { name: /오류 행 CSV/ })).not.toBeInTheDocument();
  }, LONG_TEST_TIMEOUT_MS);

  it('내려받기: 쿠키를 싣는 GET errors.csv, 받는 중 잠금, Content-Disposition 파일명으로 Blob 저장(임시 링크 click)', async () => {
    const { user } = await openResults(mockSuperAdmin);
    const batch = await erroredBatch(user);
    const latest = within(batch).getByRole('region', { name: '최신 상태 칸' });
    const uploadId = mockResults.listBatches(mockSuperAdmin.user.id).batches[0]
      .files.bin_latest?.upload_id;
    expect(uploadId).toBeTruthy();

    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.get(apiUrl('/api/v1/admin/results/uploads/:uploadId/errors.csv'), async () => {
        await gate;
        return undefined;
      }),
    );
    // 실제로 나가는 요청 객체(쿠키 포함 여부)를 본다. MSW는 요청을 다시 만들어 credentials를 잃으므로 fetch에서 확인한다.
    const realFetch = globalThis.fetch;
    const seen: { url: string; credentials: RequestCredentials; method: string }[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      if (input instanceof Request && input.url.includes('/errors.csv')) {
        seen.push({ url: input.url, credentials: input.credentials, method: input.method });
      }
      return realFetch(input, init);
    });
    const blobs: Blob[] = [];
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      blobs.push(blob as Blob);
      return 'blob:mock-errors';
    });
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const clicked: { href: string; download: string }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ href: this.href, download: this.download });
    });
    const open = vi.spyOn(window, 'open');

    const button = within(latest).getByRole('button', { name: '오류 행 CSV 내려받기' });
    await user.click(button);
    await waitFor(() => expect(within(latest).getByRole('button', { name: /오류 행 CSV/ })).toBeDisabled());
    release();
    await waitFor(() => expect(clicked).toHaveLength(1));

    expect(seen).toEqual([
      { url: apiUrl(ADMIN_RESULT_PATHS.errorsCsv(uploadId ?? '')), credentials: 'include', method: 'GET' },
    ]);
    expect(clicked[0]).toEqual({ href: 'blob:mock-errors', download: `bin_latest_errors_${uploadId}.csv` });
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    // 내용(BOM·CRLF)은 서버 그대로
    const bytes = new Uint8Array(await blobs[0].arrayBuffer());
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder().decode(bytes)).toContain('row,field,reason,value\r\n');
    await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-errors'));
    expect(open).not.toHaveBeenCalled();
    expect(within(latest).getByRole('button', { name: '오류 행 CSV 내려받기' })).toBeEnabled();
    // 임시 링크는 남기지 않는다.
    expect(document.querySelector('a[download]')).toBeNull();
  }, LONG_TEST_TIMEOUT_MS);

  it('Content-Disposition이 없으면 같은 규칙의 파일명으로 저장한다', async () => {
    const { user } = await openResults(mockSuperAdmin);
    const batch = await erroredBatch(user);
    server.use(
      http.get(apiUrl('/api/v1/admin/results/uploads/:uploadId/errors.csv'), () =>
        new HttpResponse('﻿row,field,reason,value\r\n', { headers: { 'Content-Type': 'text/csv; charset=utf-8' } }),
      ),
    );
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    const latest = within(batch).getByRole('region', { name: '최신 상태 칸' });
    await user.click(within(latest).getByRole('button', { name: '오류 행 CSV 내려받기' }));
    await waitFor(() => expect(names).toHaveLength(1));
    expect(names[0]).toMatch(/^bin_latest_errors_[0-9a-f-]{36}\.csv$/);
  }, LONG_TEST_TIMEOUT_MS);

  it('404면 버튼 옆에 안내하고 저장하지 않는다', async () => {
    const { user } = await openResults(mockSuperAdmin);
    const batch = await erroredBatch(user);
    server.use(
      http.get(apiUrl('/api/v1/admin/results/uploads/:uploadId/errors.csv'), () =>
        HttpResponse.json({ code: 'NOT_FOUND', message: '업로드를 찾을 수 없습니다.' }, { status: 404 }),
      ),
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const latest = within(batch).getByRole('region', { name: '최신 상태 칸' });
    const button = within(latest).getByRole('button', { name: '오류 행 CSV 내려받기' });
    await user.click(button);
    const alert = await within(latest).findByRole('alert');
    expect(alert).toHaveTextContent('오류 행 CSV를 찾을 수 없습니다. 묶음이 만료되었을 수 있습니다.');
    expect(button).toHaveAccessibleDescription('오류 행 CSV를 찾을 수 없습니다. 묶음이 만료되었을 수 있습니다.');
    expect(click).not.toHaveBeenCalled();
  }, LONG_TEST_TIMEOUT_MS);

  it('download 실행권이 없으면 내려받기 버튼이 없다', async () => {
    mockDb.setMenus('super_admin', withResultActions(adminMenusFor('super_admin'), ['read', 'apply']));
    const { user } = await openResults(mockSuperAdmin);
    const batch = await erroredBatch(user);
    expect(within(batch).getByText('오류 120건')).toBeInTheDocument();
    expect(within(batch).queryByRole('button', { name: /오류 행 CSV/ })).not.toBeInTheDocument();
  }, LONG_TEST_TIMEOUT_MS);
});

describe('묶음 취소·반영 오류(AC-6)', () => {
  it('묶음 취소: 화면 안 확인 단계 뒤 POST cancel, 대기 목록에서 사라지고 선택이 풀린다', async () => {
    const { user } = await openResults(mockSuperAdmin);
    await upload(user, csvFile(latestCsv(), 'bin_latest.csv'));
    const batch = await selectedBatch('2026-11-30 00:00:00');
    const list = within(uploadArea()).getByRole('region', { name: '내 대기 묶음' });
    await within(list).findByRole('button', { pressed: true });

    const confirmSpy = vi.spyOn(window, 'confirm');
    await user.click(within(batch).getByRole('button', { name: '묶음 취소' }));
    const confirm = within(batch).getByRole('group', { name: '묶음 취소 확인' });
    expect(resultCalls('cancel')).toBe(0);
    await user.click(within(confirm).getByRole('button', { name: '묶음 취소하기' }));
    expect(await within(uploadArea()).findByText('묶음을 취소했습니다.')).toBeInTheDocument();
    expect(resultCalls('cancel')).toBe(1);
    expect(await within(list).findByText('대기 중인 묶음이 없습니다.')).toBeInTheDocument();
    expect(within(uploadArea()).queryByRole('region', { name: '선택한 묶음' })).not.toBeInTheDocument();
    expect(confirmSpy).not.toHaveBeenCalled();
  }, LONG_TEST_TIMEOUT_MS);

  it('확인 단계에서 취소하면 요청하지 않는다', async () => {
    const { user } = await openResults(mockSuperAdmin);
    const batch = await readyBatch(user);
    await user.click(within(batch).getByRole('button', { name: '반영' }));
    await user.click(within(within(batch).getByRole('group', { name: '반영 확인' })).getByRole('button', { name: '취소' }));
    expect(within(batch).queryByRole('group', { name: '반영 확인' })).not.toBeInTheDocument();
    expect(within(batch).getByRole('button', { name: '반영' })).toHaveFocus();
    expect(resultCalls('apply')).toBe(0);
  }, LONG_TEST_TIMEOUT_MS);

  it('반영 400 BATCH_NOT_READY는 서버 문구와 묶음 재조회', async () => {
    const { user } = await openResults(mockSuperAdmin);
    const batch = await readyBatch(user);
    const message = '묶음을 반영할 수 없습니다(오류가 있는 결과 종류: bin_latest). 두 결과 파일을 모두 올리고 오류를 고친 뒤 다시 반영하세요.';
    server.use(http.post(apiUrl(APPLY_PATH), () => HttpResponse.json({ code: 'BATCH_NOT_READY', message }, { status: 400 })));
    const before = resultCalls('batch');
    await confirmApply(user, batch);
    expect(await within(batch).findByRole('alert')).toHaveTextContent(message);
    await waitFor(() => expect(resultCalls('batch')).toBeGreaterThan(before));
  }, LONG_TEST_TIMEOUT_MS);

  it('반영 409 CONCURRENT_UPDATE는 다시 시도 안내', async () => {
    const { user } = await openResults(mockSuperAdmin);
    const batch = await readyBatch(user);
    server.use(
      http.post(apiUrl(APPLY_PATH), () =>
        HttpResponse.json(
          { code: 'CONCURRENT_UPDATE', message: '다른 요청이 같은 정보를 동시에 바꾸고 있어 처리하지 못했습니다. 다시 시도하세요.' },
          { status: 409 },
        ),
      ),
    );
    await confirmApply(user, batch);
    expect(await within(batch).findByRole('alert')).toHaveTextContent('다른 반영과 겹쳐 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.');
    expect(within(batch).getByRole('button', { name: '반영' })).toBeEnabled();
  }, LONG_TEST_TIMEOUT_MS);

  it('반영 404 BATCH_NOT_FOUND는 만료 안내와 목록 재조회', async () => {
    const { user } = await openResults(mockSuperAdmin);
    const batch = await readyBatch(user);
    server.use(
      http.post(apiUrl(APPLY_PATH), () =>
        HttpResponse.json({ code: 'BATCH_NOT_FOUND', message: '업로드 묶음을 찾을 수 없습니다.' }, { status: 404 }),
      ),
    );
    const before = resultCalls('batches');
    await confirmApply(user, batch);
    expect(await within(uploadArea()).findByText(/묶음이 만료되었거나 없습니다/)).toBeInTheDocument();
    await waitFor(() => expect(resultCalls('batches')).toBeGreaterThan(before));
    expect(within(uploadArea()).queryByRole('region', { name: '선택한 묶음' })).not.toBeInTheDocument();
  }, LONG_TEST_TIMEOUT_MS);
});

/** 목 저장소에 바로 올린다(화면을 열기 전 시드). 실패하면 테스트를 멈춘다. */
function seedUpload(file: { name: string; text: string }, resultType: 'bin_latest' | 'bin_hourly', batchId: string | null): string {
  // 새 묶음 연속 생성 제한(429)은 시드에서 끈다(openResults도 끈다).
  mockResults.setRateLimitEnabled(false);
  const outcome = mockResults.upload({
    ownerId: mockSuperAdmin.user.id,
    file,
    result_type: resultType,
    pin_name: 'pin-seed',
    batch_id: batchId,
  });
  if (!outcome.ok) throw new Error(`시드 업로드 실패: ${file.name}`);
  return outcome.data.batch_id;
}

function batchList(): HTMLElement {
  return within(uploadArea()).getByRole('region', { name: '내 대기 묶음' });
}

/** 대기 목록 항목(생성 최신순)의 준비 표시 글자와 색 */
function readinessBadges(): { label: string; tone: string | null }[] {
  return within(batchList())
    .getAllByRole('button')
    .map((item) => {
      const badge = item.querySelector('[data-tone]');
      const symbol = badge?.querySelector('[aria-hidden="true"]')?.textContent ?? '';
      return { label: (badge?.textContent ?? '').slice(symbol.length), tone: badge?.getAttribute('data-tone') ?? null };
    });
}

describe('선택한 대기 묶음의 404(C2 R-1)', () => {
  it('고른 묶음 상세가 404면 대기 목록을 다시 받고 선택을 풀며 안내하고, 목록에서 그 묶음이 사라진다', async () => {
    const other = seedUpload({ name: 'bin_latest.xlsx', text: '' }, 'bin_latest', null);
    const gone = seedUpload({ name: 'bin_latest.csv', text: latestCsv() }, 'bin_latest', null);
    const { user } = await openResults(mockSuperAdmin);
    const list = batchList();
    await waitFor(() => expect(within(list).getAllByRole('button')).toHaveLength(2));
    const target = within(list).getByRole('button', { name: /2026-11-30 00:00:00/ });

    // 그 묶음이 화면 밖에서 만료되었다: 목 목록에서 빠지고(대기 아님) 상세는 404다. 화면의 목록 캐시에는 아직 남아 있다.
    expect(mockResults.cancel(mockSuperAdmin.user.id, gone).ok).toBe(true);
    const detailRequests: string[] = [];
    server.use(
      http.get(apiUrl('/api/v1/admin/results/batches/:batchId'), ({ params }) => {
        if (params.batchId !== gone) return undefined;
        detailRequests.push(gone);
        return HttpResponse.json({ code: 'BATCH_NOT_FOUND', message: '업로드 묶음을 찾을 수 없습니다.' }, { status: 404 });
      }),
    );
    const batchesBefore = resultCalls('batches');
    await user.click(target);

    expect(await within(uploadArea()).findByText('묶음이 만료되었거나 없습니다. 대기 묶음 목록을 다시 불러왔습니다.')).toHaveAttribute(
      'role',
      'status',
    );
    expect(detailRequests).toEqual([gone]);
    await waitFor(() => expect(resultCalls('batches')).toBe(batchesBefore + 1));
    await waitFor(() => expect(within(list).getAllByRole('button')).toHaveLength(1));
    expect(within(list).queryByRole('button', { name: /2026-11-30 00:00:00/ })).not.toBeInTheDocument();
    expect(within(list).getByRole('button', { name: /2026-11-28 00:00:00/ })).toHaveAttribute('aria-pressed', 'false');
    expect(within(uploadArea()).queryByRole('region', { name: '선택한 묶음' })).not.toBeInTheDocument();
    // 남은 묶음은 그대로 고를 수 있다.
    expect(mockResults.getBatch(mockSuperAdmin.user.id, other).ok).toBe(true);
  }, LONG_TEST_TIMEOUT_MS);
});

describe('대기 목록 준비 표시(C2 R-2)', () => {
  it('오류 칸과 빈 칸이 함께 있으면 둘 다 보이고, 오류만·빈 칸만·준비됨은 기존 표시 그대로다', async () => {
    // 생성 순서: 오류+빈 칸 → 오류만 → 빈 칸만 → 준비됨(목록은 최신순)
    seedUpload({ name: 'bin_latest_error.xlsx', text: '' }, 'bin_latest', null);
    const errorOnly = seedUpload({ name: 'bin_latest_error_2026-11-29.xlsx', text: '' }, 'bin_latest', null);
    seedUpload({ name: 'bin_hourly_2026-11-29.xlsx', text: '' }, 'bin_hourly', errorOnly);
    seedUpload({ name: 'missing.csv', text: latestCsv() }, 'bin_latest', null);
    const ready = seedUpload({ name: 'ready.csv', text: latestCsv() }, 'bin_latest', null);
    seedUpload({ name: 'ready_hourly.csv', text: hourlyCsv() }, 'bin_hourly', ready);

    await openResults(mockSuperAdmin);
    await waitFor(() => expect(within(batchList()).getAllByRole('button')).toHaveLength(4));
    expect(readinessBadges()).toEqual([
      { label: '반영 준비됨', tone: 'normal' },
      { label: '없음: 시간대 집계', tone: 'unknown' },
      { label: '오류 있음: 최신 상태', tone: 'warning' },
      { label: '오류 있음: 최신 상태 · 없음: 시간대 집계', tone: 'warning' },
    ]);
  }, LONG_TEST_TIMEOUT_MS);
});

describe('반영 뒤 캐시 무효화(AC-7)', () => {
  it('반영에 성공하면 구독 중인 대시보드 요약·수거함 목록을 다시 요청한다', async () => {
    const { user, store } = await openResults(mockSuperAdmin);
    const summary = store.dispatch(
      dashboardApi.endpoints.dashboardSummary.initiate({ area: 'admin', period_start: '2026-11-29 00:00:00', zone_id: null }),
    );
    const filters = store.dispatch(binsApi.endpoints.binFilters.initiate('admin'));
    await summary;
    await filters;
    const summaryCalls = mockDb.callCount(dashboardCallKey('admin', 'summary'));
    const filterCalls = mockDb.callCount(binsCallKey('admin', 'filters'));
    const activeCalls = resultCalls('active');

    const batch = await readyBatch(user);
    // 업로드만으로는 다시 요청하지 않는다.
    expect(mockDb.callCount(dashboardCallKey('admin', 'summary'))).toBe(summaryCalls);
    await confirmApply(user, batch);
    await within(uploadArea()).findByText('반영했습니다.');
    await waitFor(() => expect(mockDb.callCount(dashboardCallKey('admin', 'summary'))).toBe(summaryCalls + 1));
    await waitFor(() => expect(mockDb.callCount(binsCallKey('admin', 'filters'))).toBe(filterCalls + 1));
    await waitFor(() => expect(resultCalls('active')).toBeGreaterThan(activeCalls));
    summary.unsubscribe();
    filters.unsubscribe();
  }, LONG_TEST_TIMEOUT_MS);

  it('반영이 실패하면(409) 대시보드를 다시 요청하지 않는다', async () => {
    const { user, store } = await openResults(mockSuperAdmin);
    const summary = store.dispatch(
      dashboardApi.endpoints.dashboardSummary.initiate({ area: 'admin', period_start: '2026-11-29 00:00:00', zone_id: null }),
    );
    await summary;
    const summaryCalls = mockDb.callCount(dashboardCallKey('admin', 'summary'));
    const batch = await readyBatch(user);
    server.use(
      http.post(apiUrl(APPLY_PATH), () =>
        HttpResponse.json({ code: 'CONCURRENT_UPDATE', message: '충돌' }, { status: 409 }),
      ),
    );
    await confirmApply(user, batch);
    await within(batch).findByRole('alert');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(mockDb.callCount(dashboardCallKey('admin', 'summary'))).toBe(summaryCalls);
    summary.unsubscribe();
  }, LONG_TEST_TIMEOUT_MS);
});
