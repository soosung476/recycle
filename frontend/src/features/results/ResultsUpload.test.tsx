/**
 * 결과 올리기·검사 결과·반영(S7 AC-2·AC-3·AC-4). 목 서버가 CSV를 실제로 검사한다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_RESULT_PATHS } from '../../api/config';
import type { ResultApplyResponse } from '../../api/types';
import { mockDb } from '../../mocks/db';
import { adminMenusFor, mockMidAdmin, mockSuperAdmin } from '../../mocks/fixtures';
import { apiUrl, resultsCallKey } from '../../mocks/handlers';
import { mockResults } from '../../mocks/resultsStore';
import { server } from '../../mocks/server';
import { fieldErrorOf, type RenderedApp } from '../../test/renderApp';
import {
  bodyRows,
  csvFile,
  hourlyCsv,
  LATEST_ROW_COUNT,
  latestCsv,
  LONG_TEST_TIMEOUT_MS,
  NEW_PERIOD_END,
  NEW_PERIOD_START,
  openResults,
  region,
  relaxResultsAsyncTimeout,
  resultBodies,
  resultCalls,
  enableNodeMultipart,
  withResultActions,
} from '../../test/results';

type User = RenderedApp['user'];

beforeAll(() => {
  relaxResultsAsyncTimeout();
});

enableNodeMultipart();

const NEW_RANGE = `${NEW_PERIOD_START} ~ ${NEW_PERIOD_END}`;

function uploadArea(): HTMLElement {
  return region('결과 올리기·반영');
}

async function fillUpload(user: User, options: { type?: 'bin_latest' | 'bin_hourly'; pin?: string; file?: File }) {
  const area = uploadArea();
  if (options.type) await user.selectOptions(within(area).getByLabelText('결과 종류'), options.type);
  if (options.pin !== undefined) {
    const pin = within(area).getByLabelText(/출력 Pin/);
    await user.clear(pin);
    if (options.pin !== '') await user.type(pin, options.pin);
  }
  if (options.file) await user.upload(within(area).getByLabelText(/결과 파일/), options.file);
}

async function uploadNew(user: User, options: { type?: 'bin_latest' | 'bin_hourly'; pin?: string; file?: File }) {
  await fillUpload(user, options);
  await user.click(within(uploadArea()).getByRole('button', { name: '새 묶음으로 올리기' }));
}

async function uploadIntoSelected(user: User, options: { type?: 'bin_latest' | 'bin_hourly'; pin?: string; file: File }) {
  await fillUpload(user, options);
  await user.click(within(uploadArea()).getByRole('button', { name: '이 묶음에 올리기' }));
}

/** 선택한 묶음 영역(응답을 받아 그릴 때까지 기다린다) */
async function selectedBatch(periodRange = NEW_RANGE): Promise<HTMLElement> {
  const batch = await within(uploadArea()).findByRole('region', { name: '선택한 묶음' });
  await waitFor(() => expect(within(batch).getByText('기준 기간').nextElementSibling).toHaveTextContent(periodRange));
  return batch;
}

function slot(batch: HTMLElement, name: '최신 상태 칸' | '시간대 집계 칸'): HTMLElement {
  return within(batch).getByRole('region', { name });
}

function slotValue(container: HTMLElement, label: string): string {
  return within(container).getByText(label, { selector: 'dt' }).nextElementSibling?.textContent ?? '';
}

async function applyWithConfirm(user: User, range = `${NEW_PERIOD_START}~${NEW_PERIOD_END}`) {
  const batch = await selectedBatch();
  await waitFor(() => expect(within(batch).getByRole('button', { name: '반영' })).toBeEnabled());
  await user.click(within(batch).getByRole('button', { name: '반영' }));
  const confirm = within(batch).getByRole('group', { name: '반영 확인' });
  expect(confirm).toHaveTextContent(`이 기간(${range})의 현재 결과를 바꿉니다.`);
  expect(resultCalls('apply')).toBe(0);
  await user.click(within(confirm).getByRole('button', { name: '반영하기' }));
}

describe('새 묶음으로 올리기(AC-2)', () => {
  it('multipart로 file·result_type·pin_name을 batch_id 없이 보내고, 올리는 중 잠그며, 201 뒤 그 묶음을 보인다', async () => {
    const { user } = await openResults(mockSuperAdmin);
    let releaseUpload: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    const contentTypes: string[] = [];
    // 요청을 붙잡아 두었다가(올리는 중 상태 확인) 기본 목 핸들러로 넘긴다.
    server.use(
      http.post(apiUrl(ADMIN_RESULT_PATHS.uploads), async ({ request }) => {
        contentTypes.push(request.headers.get('Content-Type') ?? '');
        await gate;
        return undefined;
      }),
    );

    await uploadNew(user, { pin: '  pin-a  ', file: csvFile(latestCsv(), 'bin_latest.csv') });
    const area = uploadArea();
    await waitFor(() => expect(within(area).getByRole('button', { name: '새 묶음으로 올리기' })).toBeDisabled());
    expect(within(area).getByRole('status')).toHaveTextContent('파일을 올리고 검사하는 중입니다');
    expect(within(area).getByLabelText(/결과 파일/)).toBeDisabled();
    releaseUpload();

    const batch = await selectedBatch();
    expect(contentTypes[0]).toMatch(/^multipart\/form-data; boundary=/);
    expect(resultBodies('upload')).toEqual([
      { file_name: 'bin_latest.csv', result_type: 'bin_latest', pin_name: 'pin-a', batch_id: null },
    ]);
    expect(within(area).getByRole('button', { name: '새 묶음으로 올리기' })).toBeEnabled();

    const latest = slot(batch, '최신 상태 칸');
    expect(slotValue(latest, '파일명')).toBe('bin_latest.csv');
    expect(slotValue(latest, '형식')).toBe('CSV');
    expect(slotValue(latest, '출력 Pin')).toBe('pin-a');
    expect(slotValue(latest, '내보내기 시각')).toBe('-');
    expect(slotValue(latest, '전체 행 수')).toBe(`${LATEST_ROW_COUNT}행`);
    expect(within(latest).getByText('유효')).toHaveAttribute('data-tone', 'normal');
    const preview = within(latest).getByRole('table', { name: /미리보기/ });
    const headers = within(preview).getAllByRole('columnheader').map((cell) => cell.textContent);
    expect(headers.slice(0, 3)).toEqual(['period_start', 'period_end', 'zone_id']);
    expect(headers.at(-1)).toBe('is_over_threshold');
    const rows = bodyRows(preview);
    expect(rows).toHaveLength(10);
    // 미확인(B003)의 빈 값은 0·빈칸이 아니라 '미확인'
    const unknownRow = rows[2];
    expect(unknownRow[4]).toBe('B003');
    expect(unknownRow[7]).toBe('미확인');
    expect(unknownRow[9]).toBe('미확인');
    expect(unknownRow[11]).toBe('미확인');

    const hourly = slot(batch, '시간대 집계 칸');
    expect(within(hourly).getByText('아직 올리지 않음')).toBeInTheDocument();
    const apply = within(batch).getByRole('button', { name: '반영' });
    expect(apply).toBeDisabled();
    expect(apply).toHaveAccessibleDescription(/아직 올리지 않은 종류: 시간대 집계/);

    // 대기 목록에도 그 묶음이 선택된 상태로 보인다.
    const list = within(area).getByRole('region', { name: '내 대기 묶음' });
    const item = await within(list).findByRole('button', { pressed: true });
    expect(item).toHaveTextContent(NEW_RANGE);
    expect(item).toHaveTextContent('없음: 시간대 집계');
    // 성공하면 파일 입력란을 비운다.
    expect((within(area).getByLabelText(/결과 파일/) as HTMLInputElement).files).toHaveLength(0);
  });
});

describe('같은 묶음에 올리기·반영(AC-3)', () => {
  it('같은 묶음에 시간대 집계를 올리면 batch_id가 실리고 ready가 되며, 확인 뒤 반영하면 applied·현재 결과 갱신·대기 목록에서 빠진다', async () => {
    const { user } = await openResults(mockSuperAdmin);
    await uploadNew(user, { pin: 'pin-a', file: csvFile(latestCsv(), 'bin_latest.csv') });
    const first = await selectedBatch();
    expect(within(first).getByRole('button', { name: '반영' })).toBeDisabled();
    const batchId = mockResults.listBatches(mockSuperAdmin.user.id).batches[0].batch_id;

    // 같은 종류가 이미 있으면 교체됨을 안내한다.
    expect(within(uploadArea()).getByText(/이미 최신 상태 파일이 있어/)).toBeInTheDocument();
    await uploadIntoSelected(user, { type: 'bin_hourly', file: csvFile(hourlyCsv(), 'bin_hourly.csv') });
    await waitFor(() => expect(resultBodies('upload')).toHaveLength(2));
    expect(resultBodies('upload')[1]).toEqual({
      file_name: 'bin_hourly.csv',
      result_type: 'bin_hourly',
      pin_name: 'pin-a',
      batch_id: batchId,
    });
    const batch = await selectedBatch();
    await waitFor(() => expect(within(batch).getByRole('button', { name: '반영' })).toBeEnabled());
    expect(within(slot(batch, '시간대 집계 칸')).getByText('유효')).toBeInTheDocument();

    await applyWithConfirm(user);
    expect(await within(uploadArea()).findByText('반영했습니다.')).toBeInTheDocument();
    expect(mockDb.requestBodies(resultsCallKey('apply'))).toEqual([batchId]);
    const active = region('현재 결과');
    await waitFor(() =>
      expect(within(active).getAllByRole('article')[0]).toHaveAccessibleName(NEW_RANGE),
    );
    const list = within(uploadArea()).getByRole('region', { name: '내 대기 묶음' });
    expect(await within(list).findByText('대기 중인 묶음이 없습니다.')).toBeInTheDocument();
    expect(within(uploadArea()).queryByRole('region', { name: '선택한 묶음' })).not.toBeInTheDocument();
  }, LONG_TEST_TIMEOUT_MS);

  it('같은 내용으로 새 묶음을 만들면 칸에 "현재 결과와 같은 내용"이 보이고, 반영하면 "이미 반영된 내용" 안내', async () => {
    const { user } = await openResults(mockSuperAdmin);
    // 먼저 같은 기간을 반영해 둔다(목 저장소에서 바로).
    const owner = mockSuperAdmin.user.id;
    const seeded = mockResults.upload({ ownerId: owner, file: { name: 'a.csv', text: latestCsv() }, result_type: 'bin_latest', pin_name: 'p', batch_id: null });
    if (!seeded.ok) throw new Error('시드 업로드 실패');
    mockResults.upload({ ownerId: owner, file: { name: 'b.csv', text: hourlyCsv() }, result_type: 'bin_hourly', pin_name: 'p', batch_id: seeded.data.batch_id });
    expect(mockResults.apply(owner, seeded.data.batch_id).ok).toBe(true);

    await uploadNew(user, { pin: 'pin-a', file: csvFile(latestCsv(), 'bin_latest.csv') });
    let batch = await selectedBatch();
    expect(within(slot(batch, '최신 상태 칸')).getByText('현재 결과와 같은 내용(반영하면 집계 행 재사용)')).toBeInTheDocument();
    await uploadIntoSelected(user, { type: 'bin_hourly', file: csvFile(hourlyCsv(), 'bin_hourly.csv') });
    batch = await selectedBatch();
    await waitFor(() =>
      expect(within(slot(batch, '시간대 집계 칸')).getByText('현재 결과와 같은 내용(반영하면 집계 행 재사용)')).toBeInTheDocument(),
    );
    await applyWithConfirm(user);
    expect(await within(uploadArea()).findByText('이미 반영된 내용입니다(파일 정보만 바뀜).')).toBeInTheDocument();
  }, LONG_TEST_TIMEOUT_MS);

  it('superseded 응답이면 "더 최근에 올린 묶음이 이미 반영" 안내', async () => {
    const { user } = await openResults(mockSuperAdmin);
    server.use(
      http.post(apiUrl('/api/v1/admin/results/batches/:batchId/apply'), ({ params }) => {
        const batch = mockResults.getBatch(mockSuperAdmin.user.id, String(params.batchId));
        if (!batch.ok) throw new Error('묶음 없음');
        const body: ResultApplyResponse = { outcome: 'superseded', batch: { ...batch.data, status: 'superseded', ready: false }, files: [] };
        return HttpResponse.json(body);
      }),
    );
    await uploadNew(user, { pin: 'pin-a', file: csvFile(latestCsv(), 'bin_latest.csv') });
    await selectedBatch();
    await uploadIntoSelected(user, { type: 'bin_hourly', file: csvFile(hourlyCsv(), 'bin_hourly.csv') });
    await applyWithConfirm(user);
    expect(
      await within(uploadArea()).findByText('더 최근에 올린 묶음이 이미 반영되어 현재 결과를 바꾸지 않았습니다.'),
    ).toBeInTheDocument();
  }, LONG_TEST_TIMEOUT_MS);
});

describe('업로드 오류 표시(AC-4)', () => {
  function respondUpload(status: number, body: object, headers?: Record<string, string>) {
    server.use(http.post(apiUrl(ADMIN_RESULT_PATHS.uploads), () => HttpResponse.json(body, { status, headers })));
  }

  function fileInput(): HTMLElement {
    return within(uploadArea()).getByLabelText(/결과 파일/);
  }

  it.each([
    ['UNSUPPORTED_FILE_TYPE', '.xlsx 또는 .csv 파일만 올릴 수 있습니다.'],
    ['INVALID_HEADER', '첫 행 헤더가 bin_latest 결과 헤더와 다릅니다. 필요한 헤더(이 순서): period_start,…'],
    ['FILE_TOO_LARGE', '파일이 너무 커서 DB에 저장할 수 없습니다. 관리자에게 MariaDB max_allowed_packet을 늘리도록 요청하세요.'],
  ])('%s는 파일 입력란에 서버 문구', async (code, message) => {
    const { user } = await openResults(mockSuperAdmin);
    respondUpload(400, { code, message, field: 'file' });
    await uploadNew(user, { pin: 'pin-a', file: csvFile(latestCsv(), 'bin_latest.csv') });
    await waitFor(() => expect(fieldErrorOf(fileInput())).toHaveTextContent(message));
    expect(fileInput()).toHaveAttribute('aria-invalid', 'true');
  });

  it('목이 실제로 거르는 파일 수준 오류(확장자)도 파일 입력란에 보인다', async () => {
    const { user } = await openResults(mockSuperAdmin);
    await fillUpload(user, { pin: 'pin-a' });
    // accept 필터를 거치지 않고 .txt 파일을 고른다.
    const input = fileInput() as HTMLInputElement;
    const file = csvFile(latestCsv(), 'bin_latest.txt');
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await user.click(within(uploadArea()).getByRole('button', { name: '새 묶음으로 올리기' }));
    await waitFor(() => expect(fieldErrorOf(fileInput())).toHaveTextContent('.xlsx 또는 .csv 파일만 올릴 수 있습니다.'));
  });

  it("INVALID_PERIOD {row: 2, field: 'period_start'}는 '2행 period_start: …'", async () => {
    const { user } = await openResults(mockSuperAdmin);
    await uploadNew(user, {
      pin: 'pin-a',
      file: csvFile(latestCsv('2026-11-30 00:30:00', '2026-11-30 12:30:00'), 'bin_latest.csv'),
    });
    await waitFor(() =>
      expect(fieldErrorOf(fileInput())).toHaveTextContent('2행 period_start: period_start는 정시(분·초 0)여야 합니다.'),
    );
  });

  it("VALIDATION_ERROR field 'pin_name'은 출력 Pin 입력란에", async () => {
    const { user } = await openResults(mockSuperAdmin);
    respondUpload(400, { code: 'VALIDATION_ERROR', message: '출력 Pin은 100자 이하여야 합니다.', field: 'pin_name' });
    await uploadNew(user, { pin: 'pin-a', file: csvFile(latestCsv(), 'bin_latest.csv') });
    const pin = within(uploadArea()).getByLabelText(/출력 Pin/);
    await waitFor(() => expect(fieldErrorOf(pin)).toHaveTextContent('출력 Pin은 100자 이하여야 합니다.'));
  });

  it('404 BATCH_NOT_FOUND는 만료 안내와 대기 목록 재조회, 선택이 풀린다', async () => {
    const { user } = await openResults(mockSuperAdmin);
    await uploadNew(user, { pin: 'pin-a', file: csvFile(latestCsv(), 'bin_latest.csv') });
    await selectedBatch();
    const listCallsBefore = resultCalls('batches');
    respondUpload(404, { code: 'BATCH_NOT_FOUND', message: '업로드 묶음을 찾을 수 없습니다.' });
    await uploadIntoSelected(user, { type: 'bin_hourly', file: csvFile(hourlyCsv(), 'bin_hourly.csv') });
    expect(await within(uploadArea()).findAllByText(/묶음이 만료되었거나 없습니다/)).not.toHaveLength(0);
    await waitFor(() => expect(resultCalls('batches')).toBeGreaterThan(listCallsBefore));
    expect(within(uploadArea()).queryByRole('region', { name: '선택한 묶음' })).not.toBeInTheDocument();
  });

  it("429 RATE_LIMITED Retry-After: 42는 '42초' 안내, 값이 없으면 일반 문구", async () => {
    const { user } = await openResults(mockSuperAdmin);
    respondUpload(429, { code: 'RATE_LIMITED', message: '업로드 요청이 너무 잦습니다. 잠시 후 다시 시도하세요.' }, { 'Retry-After': '42' });
    await uploadNew(user, { pin: 'pin-a', file: csvFile(latestCsv(), 'bin_latest.csv') });
    expect(await within(uploadArea()).findByText('42초 뒤에 새 묶음을 올릴 수 있습니다.')).toBeInTheDocument();

    respondUpload(429, { code: 'RATE_LIMITED', message: '업로드 요청이 너무 잦습니다. 잠시 후 다시 시도하세요.' });
    await user.upload(fileInput(), csvFile(latestCsv(), 'bin_latest.csv'));
    await user.click(within(uploadArea()).getByRole('button', { name: '새 묶음으로 올리기' }));
    expect(
      await within(uploadArea()).findByText('업로드 요청이 너무 잦습니다. 잠시 뒤에 새 묶음을 올릴 수 있습니다.'),
    ).toBeInTheDocument();
  });

  it('출력 Pin이 공백만이거나 101자면 요청 없이 입력란 오류, 파일이 없어도 요청하지 않는다', async () => {
    const { user } = await openResults(mockSuperAdmin);
    const pin = within(uploadArea()).getByLabelText(/출력 Pin/);
    await uploadNew(user, { pin: '   ', file: csvFile(latestCsv(), 'bin_latest.csv') });
    expect(fieldErrorOf(pin)).toHaveTextContent('출력 Pin을 입력하세요.');
    await uploadNew(user, { pin: 'p'.repeat(101) });
    expect(fieldErrorOf(pin)).toHaveTextContent('출력 Pin은 100자 이하로 입력하세요.');
    expect(resultCalls('upload')).toBe(0);
    // 100자는 통과(앞뒤 공백 제거 뒤 길이)
    await uploadNew(user, { pin: ` ${'p'.repeat(100)} ` });
    await waitFor(() => expect(resultCalls('upload')).toBe(1));
    expect(resultBodies('upload')[0]).toMatchObject({ pin_name: 'p'.repeat(100) });
  });

  it('apply 실행권이 회수되어 서버가 403이면 메뉴를 다시 받고 권한 안내로 바뀐다(G7)', async () => {
    const { user } = await openResults(mockMidAdmin);
    mockDb.setMenus('mid_admin', withResultActions(adminMenusFor('mid_admin'), ['read', 'download']));
    const permissionCalls = mockDb.callCount('permissions');
    await uploadNew(user, { pin: 'pin-a', file: csvFile(latestCsv(), 'bin_latest.csv') });
    expect(await within(uploadArea()).findByText('결과를 올리고 반영할 권한이 없습니다.')).toBeInTheDocument();
    expect(mockDb.callCount('permissions')).toBeGreaterThan(permissionCalls);
    expect(within(uploadArea()).queryByRole('button', { name: '새 묶음으로 올리기' })).not.toBeInTheDocument();
  });

  it('파일을 고르지 않으면 요청 없이 파일 입력란 오류', async () => {
    const { user } = await openResults(mockSuperAdmin);
    await uploadNew(user, { pin: 'pin-a' });
    expect(fieldErrorOf(fileInput())).toHaveTextContent('파일을 선택하세요.');
    expect(resultCalls('upload')).toBe(0);
    expect(screen.queryByRole('region', { name: '선택한 묶음' })).not.toBeInTheDocument();
  });
});
