/**
 * 전처리 결과 관리 목 계약(S7 AC-9). 백엔드 `app/results` 규칙(readMe '전처리 결과 업로드'·'반영·현재 결과')을 흉내 내는지
 * 확인한다. 저장소(mockResults)를 직접 부르거나, 권한·헤더·CSV 형식은 목 서버(MSW)에 실제 요청을 보낸다.
 * 기대값은 테스트가 따로 적는다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_RESULT_PATHS } from '../api/config';
import type { ResultBatchView } from '../api/types';
import {
  csvFile,
  HOURLY_HEADER,
  HOURLY_ROW_COUNT,
  hourlyCsv,
  LATEST_HEADER,
  LATEST_ROW_COUNT,
  latestCsv,
  NEW_PERIOD_END,
  NEW_PERIOD_START,
  enableNodeMultipart,
  withResultActions,
} from '../test/results';
import { mockResultSets } from './dashboardData';
import { mockDb } from './db';
import { adminMenusFor, mockAdmin, mockMidAdmin, mockSuperAdmin, mockUser } from './fixtures';
import { apiUrl } from './handlers';
import { mockResults, type MockResultsOutcome, type MockUploadInput } from './resultsStore';

const OWNER = mockSuperAdmin.user.id;
const OTHER = mockMidAdmin.user.id;

function input(overrides: Partial<MockUploadInput> & { text?: string; name?: string } = {}): MockUploadInput {
  const { text = latestCsv(), name = 'bin_latest.csv', ...rest } = overrides;
  return {
    ownerId: OWNER,
    file: { name, text },
    result_type: 'bin_latest',
    pin_name: 'pin-a',
    batch_id: null,
    ...rest,
  };
}

function data<T>(outcome: MockResultsOutcome<T>): T {
  if (!outcome.ok) throw new Error(`실패 응답: ${outcome.status} ${JSON.stringify(outcome.body)}`);
  return outcome.data;
}

function failure<T>(outcome: MockResultsOutcome<T>) {
  if (outcome.ok) throw new Error('성공 응답');
  return outcome;
}

/** 새 기간의 두 파일로 ready 묶음을 만든다. */
function readyBatch(ownerId = OWNER, latest = latestCsv(), hourly = hourlyCsv()): ResultBatchView {
  const first = data(mockResults.upload(input({ ownerId, text: latest })));
  return data(
    mockResults.upload(
      input({ ownerId, text: hourly, name: 'bin_hourly.csv', result_type: 'bin_hourly', batch_id: first.batch_id }),
    ),
  );
}

beforeEach(() => {
  mockResults.setRateLimitEnabled(false);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('CSV 검사', () => {
  it('유효한 CSV는 파일에서 읽은 기간·행 수·미리보기 10행·valid를 준다(새 묶음, 시간대 집계 칸은 비어 있음)', () => {
    const batch = data(mockResults.upload(input()));
    expect(batch).toMatchObject({
      status: 'pending',
      period_start: NEW_PERIOD_START,
      period_end: NEW_PERIOD_END,
      ready: false,
      missing: ['bin_hourly'],
    });
    expect(batch.files.bin_hourly).toBeNull();
    const slot = batch.files.bin_latest;
    expect(slot).toMatchObject({
      result_type: 'bin_latest',
      pin_name: 'pin-a',
      file_name: 'bin_latest.csv',
      file_format: 'csv',
      exported_at: null,
      row_count: LATEST_ROW_COUNT,
      valid: true,
      error_count: 0,
      errors: [],
      same_as_active: null,
    });
    expect(slot?.preview_rows).toHaveLength(10);
    expect(Object.keys(slot?.preview_rows[0] ?? {})).toEqual(LATEST_HEADER.split(','));
    // 미확인 수거함(B003)의 값은 null 그대로(0으로 바꾸지 않음), 수치는 십진 표기
    expect(slot?.preview_rows[2]).toMatchObject({ bin_id: 'B003', fill_pct: null, is_over_threshold: null, measured_at: null });
    expect(slot?.preview_rows[1]).toMatchObject({ bin_id: 'B002', fill_pct: '95.5', is_over_threshold: '1' });
  });

  it('헤더 순서가 다르면 400 INVALID_HEADER(field file, 필요한 헤더 안내)', () => {
    const swapped = latestCsv().replace('zone_id,zone_name', 'zone_name,zone_id');
    const outcome = failure(mockResults.upload(input({ text: swapped })));
    expect(outcome.status).toBe(400);
    expect(outcome.body).toMatchObject({ code: 'INVALID_HEADER', field: 'file' });
    expect(outcome.body.message).toContain(LATEST_HEADER);
  });

  it('헤더 아래 데이터 행이 없으면(빈 행만 있어도) 400 EMPTY_FILE', () => {
    expect(failure(mockResults.upload(input({ text: `${LATEST_HEADER}\r\n,,,\r\n` }))).body).toMatchObject({
      code: 'EMPTY_FILE',
      field: 'file',
    });
  });

  it('확장자가 .xlsx·.csv가 아니면(대소문자 무시) 400 UNSUPPORTED_FILE_TYPE, .CSV는 받는다', () => {
    expect(failure(mockResults.upload(input({ name: 'bin_latest.txt' }))).body).toMatchObject({
      code: 'UNSUPPORTED_FILE_TYPE',
      field: 'file',
    });
    expect(data(mockResults.upload(input({ name: 'BIN_LATEST.CSV' }))).files.bin_latest?.file_format).toBe('csv');
  });

  it('기간: 첫 행이 정시가 아니면 row 2 period_start, 12시간이 아니면 period_end, 다른 행의 기간이 다르면 그 행', () => {
    const notOnHour = latestCsv('2026-11-30 00:30:00', '2026-11-30 12:30:00');
    expect(failure(mockResults.upload(input({ text: notOnHour }))).body).toMatchObject({
      code: 'INVALID_PERIOD',
      row: 2,
      field: 'period_start',
    });
    const elevenHours = latestCsv(NEW_PERIOD_START, '2026-11-30 11:00:00');
    expect(failure(mockResults.upload(input({ text: elevenHours }))).body).toMatchObject({
      code: 'INVALID_PERIOD',
      row: 2,
      field: 'period_end',
    });
    const lines = latestCsv().split('\r\n');
    lines[4] = lines[4].replace(NEW_PERIOD_START, '2026-11-30 01:00:00');
    expect(failure(mockResults.upload(input({ text: lines.join('\r\n') }))).body).toMatchObject({
      code: 'INVALID_PERIOD',
      row: 5,
      field: 'period_start',
    });
    const blank = latestCsv().split('\r\n');
    blank[1] = blank[1].replace(NEW_PERIOD_END, '');
    expect(failure(mockResults.upload(input({ text: blank.join('\r\n') }))).body).toMatchObject({
      code: 'INVALID_PERIOD',
      row: 2,
      field: 'period_end',
    });
  });

  it('행 오류는 모두 세고(valid false, 묶음은 저장) 응답은 처음 100건만 준다', () => {
    const rows = [HOURLY_HEADER];
    for (let index = 0; index < 120; index += 1) {
      // 필수값 빈칸(zone_name) 1건 + 범위 밖(avg_fill_pct 101) 1건
      rows.push([NEW_PERIOD_START, NEW_PERIOD_END, 'PZ001', '', 'B001', 'x', '2026-11-30 00:00:00', 1, 0, 101].join(','));
    }
    const batch = data(mockResults.upload(input({ text: rows.join('\r\n'), name: 'bin_hourly.csv', result_type: 'bin_hourly' })));
    const slot = batch.files.bin_hourly;
    expect(slot).toMatchObject({ valid: false, error_count: 240, row_count: 120, same_as_active: null });
    expect(slot?.errors).toHaveLength(100);
    expect(slot?.errors[0]).toEqual({ row: 2, field: 'zone_name', reason: '필수값이 비어 있습니다.' });
    expect(slot?.errors[1]).toEqual({ row: 2, field: 'avg_fill_pct', reason: '0~100 범위를 벗어났습니다.' });
    expect(batch.ready).toBe(false);
  });

  it('열 개수가 헤더와 다른 행은 field null 오류 1건이고, master에 없는 수거함·수치 형식도 오류다', () => {
    const lines = latestCsv().split('\r\n');
    lines[1] = `${lines[1]},extra`;
    lines[2] = lines[2].replace(',B002,', ',B999,');
    lines[4] = lines[4].replace(',40,', ',4O,');
    const slot = data(mockResults.upload(input({ text: lines.join('\r\n') }))).files.bin_latest;
    expect(slot?.errors).toEqual([
      { row: 2, field: null, reason: '열 개수가 헤더와 다릅니다(헤더 12개, 이 행 13개).' },
      { row: 3, field: 'bin_id', reason: '기준(master)에 없는 수거함입니다.' },
      { row: 5, field: 'fill_pct', reason: '숫자가 아닙니다(천 단위 쉼표·단위 기호·지수 표기는 쓸 수 없음).' },
    ]);
  });

  it('입력값: pin_name 공백만·101자, result_type, batch_id 형식은 400 VALIDATION_ERROR와 field', () => {
    expect(failure(mockResults.upload(input({ pin_name: '   ' }))).body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'pin_name' });
    expect(failure(mockResults.upload(input({ pin_name: 'p'.repeat(101) }))).body).toMatchObject({ field: 'pin_name' });
    expect(data(mockResults.upload(input({ pin_name: ` ${'p'.repeat(100)} ` }))).files.bin_latest?.pin_name).toBe('p'.repeat(100));
    expect(failure(mockResults.upload(input({ result_type: 'bin_daily' }))).body).toMatchObject({ field: 'result_type' });
    expect(failure(mockResults.upload(input({ batch_id: 'not-a-uuid' }))).body).toMatchObject({ field: 'batch_id' });
    expect(failure(mockResults.upload(input({ file: null }))).body).toMatchObject({ field: 'file' });
  });
});

describe('XLSX 파일명 규칙', () => {
  const sample = mockResultSets.find((set) => set.period_start === '2026-11-28 00:00:00');

  it('이름에 결과 종류가 있으면 11/28 기간의 유효한 결과이고, 시드 현재 결과와 같은 내용이다', () => {
    const batch = data(mockResults.upload(input({ name: 'bin_latest.xlsx', text: '' })));
    expect(batch).toMatchObject({ period_start: '2026-11-28 00:00:00', period_end: '2026-11-28 12:00:00' });
    expect(batch.files.bin_latest).toMatchObject({
      file_format: 'xlsx',
      exported_at: '2026-11-30 08:10:00',
      row_count: sample?.latest.length,
      valid: true,
      same_as_active: true,
    });
  });

  it('bad_header·다른 종류 이름은 INVALID_HEADER, error는 행 오류 120건(처음 100건)', () => {
    expect(failure(mockResults.upload(input({ name: 'bin_latest_bad_header.xlsx' }))).body.code).toBe('INVALID_HEADER');
    expect(failure(mockResults.upload(input({ name: 'bin_hourly.xlsx' }))).body.code).toBe('INVALID_HEADER');
    const slot = data(mockResults.upload(input({ name: 'bin_latest_error.xlsx' }))).files.bin_latest;
    expect(slot).toMatchObject({ valid: false, error_count: 120 });
    expect(slot?.errors).toHaveLength(100);
  });
});

describe('묶음', () => {
  it('다른 관리자의 묶음·만료된 묶음은 조회·업로드·취소·반영이 404 BATCH_NOT_FOUND이고 목록에 없다', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
    const batch = data(mockResults.upload(input()));
    const notFound = { code: 'BATCH_NOT_FOUND' };
    expect(failure(mockResults.getBatch(OTHER, batch.batch_id)).body).toMatchObject(notFound);
    expect(failure(mockResults.cancel(OTHER, batch.batch_id)).status).toBe(404);
    expect(failure(mockResults.apply(OTHER, batch.batch_id)).status).toBe(404);
    expect(failure(mockResults.upload(input({ ownerId: OTHER, batch_id: batch.batch_id }))).status).toBe(404);
    expect(mockResults.listBatches(OTHER).batches).toEqual([]);
    expect(batch.expires_at).toBe('2026-12-02 09:00:00');

    // 만료 시각(생성 + 24시간) 직전에는 보이고, 지나면 404
    vi.setSystemTime(new Date('2026-12-01T23:59:59Z'));
    expect(data(mockResults.getBatch(OWNER, batch.batch_id)).batch_id).toBe(batch.batch_id);
    vi.setSystemTime(new Date('2026-12-02T00:00:00Z'));
    expect(failure(mockResults.getBatch(OWNER, batch.batch_id)).body).toMatchObject(notFound);
    expect(failure(mockResults.upload(input({ batch_id: batch.batch_id }))).status).toBe(404);
    expect(mockResults.listBatches(OWNER).batches).toEqual([]);
  });

  it('같은 종류를 다시 올리면 칸을 교체하고, 대기 목록은 생성 최신순이다', () => {
    const first = data(mockResults.upload(input()));
    const replaced = data(mockResults.upload(input({ batch_id: first.batch_id, name: 'again.csv', pin_name: 'pin-b' })));
    expect(replaced.batch_id).toBe(first.batch_id);
    expect(replaced.files.bin_latest).toMatchObject({ file_name: 'again.csv', pin_name: 'pin-b' });
    expect(replaced.files.bin_latest?.upload_id).not.toBe(first.files.bin_latest?.upload_id);
    const second = data(mockResults.upload(input()));
    expect(mockResults.listBatches(OWNER).batches.map((batch) => batch.batch_id)).toEqual([second.batch_id, first.batch_id]);
  });

  it('묶음과 기간이 다른 파일은 400 PERIOD_MISMATCH(row 2, 시작이 같으면 period_end)이고 묶음은 그대로다', () => {
    const batch = data(mockResults.upload(input()));
    const other = hourlyCsv('2026-11-29 00:00:00', '2026-11-29 12:00:00');
    expect(
      failure(mockResults.upload(input({ text: other, result_type: 'bin_hourly', name: 'h.csv', batch_id: batch.batch_id }))).body,
    ).toMatchObject({ code: 'PERIOD_MISMATCH', row: 2, field: 'period_start' });
    expect(data(mockResults.getBatch(OWNER, batch.batch_id)).files.bin_hourly).toBeNull();
  });

  it('두 칸이 모두 유효하면 ready, 한 칸이라도 오류면 ready가 아니고 반영은 400 BATCH_NOT_READY', () => {
    expect(readyBatch()).toMatchObject({ ready: true, missing: [] });
    const half = data(mockResults.upload(input()));
    expect(failure(mockResults.apply(OWNER, half.batch_id)).body.code).toBe('BATCH_NOT_READY');
    const lines = hourlyCsv().split('\r\n');
    lines[1] = lines[1].replace(',55.5', ',155.5');
    const broken = data(
      mockResults.upload(input({ text: lines.join('\r\n'), name: 'h.csv', result_type: 'bin_hourly', batch_id: half.batch_id })),
    );
    expect(broken.ready).toBe(false);
    expect(failure(mockResults.apply(OWNER, half.batch_id))).toMatchObject({ status: 400, body: { code: 'BATCH_NOT_READY' } });
  });

  it('취소하면 cancelled이고 이후 업로드·취소·반영은 404, 목록에서 빠진다', () => {
    const batch = data(mockResults.upload(input()));
    expect(data(mockResults.cancel(OWNER, batch.batch_id)).status).toBe('cancelled');
    expect(failure(mockResults.cancel(OWNER, batch.batch_id)).status).toBe(404);
    expect(failure(mockResults.upload(input({ batch_id: batch.batch_id }))).status).toBe(404);
    expect(failure(mockResults.apply(OWNER, batch.batch_id)).status).toBe(404);
    expect(mockResults.listBatches(OWNER).batches).toEqual([]);
  });
});

describe('반영', () => {
  it('applied: 새 기간이 현재 결과가 되고 묶음은 applied(대기 목록에서 빠짐)', () => {
    const batch = readyBatch();
    const response = data(mockResults.apply(OWNER, batch.batch_id));
    expect(response.outcome).toBe('applied');
    expect(response.files).toEqual([
      { result_type: 'bin_latest', reused: false },
      { result_type: 'bin_hourly', reused: false },
    ]);
    expect(response.batch.status).toBe('applied');
    expect(mockResults.listBatches(OWNER).batches).toEqual([]);
    const periods = mockResults.activeResults().periods;
    expect(periods.map((period) => period.period_start)).toEqual([
      NEW_PERIOD_START,
      '2026-11-29 00:00:00',
      '2026-11-28 00:00:00',
    ]);
    expect(periods[0].files).toEqual([
      expect.objectContaining({ result_type: 'bin_latest', file_name: 'bin_latest.csv', file_format: 'csv', row_count: LATEST_ROW_COUNT, pin_name: 'pin-a' }),
      expect.objectContaining({ result_type: 'bin_hourly', file_name: 'bin_hourly.csv', row_count: HOURLY_ROW_COUNT }),
    ]);
    // 반영 뒤에도 만료 전에는 묶음을 볼 수 있다.
    expect(data(mockResults.getBatch(OWNER, batch.batch_id)).status).toBe('applied');
  });

  it('already_applied: 같은 내용(행 순서·파일명이 달라도)이면 두 칸 same_as_active true, 두 종류 모두 재사용', () => {
    data(mockResults.apply(OWNER, readyBatch().batch_id));
    const [header, ...rows] = latestCsv().trim().split('\r\n');
    const reordered = [header, ...rows.reverse()].join('\r\n');
    const again = readyBatch(OWNER, reordered);
    expect(again.files.bin_latest?.same_as_active).toBe(true);
    expect(again.files.bin_hourly?.same_as_active).toBe(true);
    const response = data(mockResults.apply(OWNER, again.batch_id));
    expect(response.outcome).toBe('already_applied');
    expect(response.files.every((file) => file.reused)).toBe(true);
  });

  it('한 종류만 내용이 다르면 applied(그 종류만 새로 저장)', () => {
    data(mockResults.apply(OWNER, readyBatch().batch_id));
    const changed = hourlyCsv().replace(/,55\.5/g, ',60');
    const response = data(mockResults.apply(OWNER, readyBatch(OWNER, latestCsv(), changed).batch_id));
    expect(response.outcome).toBe('applied');
    expect(response.files).toEqual([
      { result_type: 'bin_latest', reused: true },
      { result_type: 'bin_hourly', reused: false },
    ]);
  });

  it('superseded: 같은 기간에 더 나중에 준비된 묶음이 이미 반영되어 있으면 현재 결과를 바꾸지 않는다', () => {
    const older = readyBatch();
    const newer = readyBatch(OWNER, latestCsv(), hourlyCsv().replace(/,55\.5/g, ',70'));
    expect(data(mockResults.apply(OWNER, newer.batch_id)).outcome).toBe('applied');
    const response = data(mockResults.apply(OWNER, older.batch_id));
    expect(response).toMatchObject({ outcome: 'superseded', files: [], batch: { status: 'superseded' } });
    const hourly = data(mockResults.searchRows('bin_hourly', { period_start: NEW_PERIOD_START, page: 1, size: 1 }));
    expect(hourly.items[0].avg_fill_pct).toBe(70);
  });
});

describe('새 묶음 60초 제한', () => {
  it('켜져 있으면 새 묶음 업로드는 60초에 1번(429 Retry-After), 같은 묶음 업로드와 400 업로드는 세지 않는다', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
    mockResults.setRateLimitEnabled(true);
    expect(failure(mockResults.upload(input({ name: 'x.txt' }))).status).toBe(400);
    const batch = data(mockResults.upload(input()));
    vi.setSystemTime(new Date('2026-12-01T00:00:18Z'));
    expect(failure(mockResults.upload(input()))).toMatchObject({
      status: 429,
      body: { code: 'RATE_LIMITED' },
      headers: { 'Retry-After': '42' },
    });
    expect(data(mockResults.upload(input({ batch_id: batch.batch_id }))).batch_id).toBe(batch.batch_id);
    vi.setSystemTime(new Date('2026-12-01T00:01:00Z'));
    expect(mockResults.upload(input()).ok).toBe(true);
    mockResults.setRateLimitEnabled(false);
    expect(mockResults.upload(input()).ok).toBe(true);
  });
});

describe('반영된 행 검색', () => {
  it('zone_id → bin_id(→ hour_start) 순, 쪽 나눔, 정확히 일치(앞뒤 공백 제거), 미확인 값은 null', () => {
    const period = '2026-11-28 00:00:00';
    const set = mockResultSets.find((item) => item.period_start === period);
    const all = data(mockResults.searchRows('bin_latest', { period_start: period, page: 1, size: 100 }));
    expect(all.total).toBe(set?.latest.length);
    const keys = all.items.map((item) => `${item.zone_id}/${item.bin_id}`);
    expect(keys).toEqual([...keys].sort());
    const second = data(mockResults.searchRows('bin_latest', { period_start: period, page: 2, size: 10 }));
    expect(second).toMatchObject({ page: 2, size: 10, total: set?.latest.length });
    expect(second.items.map((item) => item.bin_id)).toEqual(all.items.slice(10, 20).map((item) => item.bin_id));
    const zone = data(mockResults.searchRows('bin_latest', { period_start: period, zone_id: ' PZ005 ', page: 1, size: 20 }));
    expect(zone.items.every((item) => item.zone_id === 'PZ005')).toBe(true);
    expect(zone.total).toBe(8);
    expect(all.items.find((item) => item.bin_id === 'B035')).toMatchObject({ fill_pct: null, is_over_threshold: null, measured_at: null });

    const hourly = data(mockResults.searchRows('bin_hourly', { period_start: period, bin_id: 'B004', page: 1, size: 50 }));
    const hours = hourly.items.map((item) => item.hour_start);
    expect(hours).toEqual([...hours].sort());
    expect(hourly.items.every((item) => item.bin_id === 'B004')).toBe(true);
  });

  it('현재 결과가 없는 기간은 빈 목록, 형식·정시·알 수 없는 필드는 400', () => {
    expect(data(mockResults.searchRows('bin_latest', { period_start: '2026-01-01 00:00:00', page: 1, size: 20 }))).toEqual({
      items: [],
      total: 0,
      page: 1,
      size: 20,
    });
    expect(failure(mockResults.searchRows('bin_latest', { period_start: '2026-11-28T00:00:00' })).body).toMatchObject({
      code: 'INVALID_DATETIME',
      field: 'period_start',
    });
    expect(failure(mockResults.searchRows('bin_latest', { period_start: '2026-11-28 00:30:00' })).body).toMatchObject({
      code: 'VALIDATION_ERROR',
      field: 'period_start',
    });
    expect(failure(mockResults.searchRows('bin_hourly', { period_start: '2026-11-28 00:00:00', sort: 'x' })).body).toMatchObject({
      field: 'sort',
    });
  });
});

describe('reset', () => {
  it('reset()이면 묶음·반영·제한 설정이 처음 상태로 돌아간다', () => {
    data(mockResults.apply(OWNER, readyBatch().batch_id));
    data(mockResults.upload(input()));
    mockResults.reset();
    expect(mockResults.listBatches(OWNER).batches).toEqual([]);
    expect(mockResults.activeResults().periods.map((period) => period.period_start)).toEqual([
      '2026-11-29 00:00:00',
      '2026-11-28 00:00:00',
    ]);
    // 제한이 다시 켜진다.
    expect(mockResults.upload(input()).ok).toBe(true);
    expect(failure(mockResults.upload(input())).status).toBe(429);
  });
});

describe('HTTP: 권한·오류 행 CSV', () => {
  enableNodeMultipart();

  async function upload(fields: { file: File; result_type: string; pin_name: string; batch_id?: string }) {
    const form = new FormData();
    form.append('file', fields.file);
    form.append('result_type', fields.result_type);
    form.append('pin_name', fields.pin_name);
    if (fields.batch_id) form.append('batch_id', fields.batch_id);
    const response = await fetch(new Request(apiUrl(ADMIN_RESULT_PATHS.uploads), { method: 'POST', body: form }));
    return { status: response.status, headers: response.headers, body: (await response.json()) as Record<string, unknown> };
  }

  it('관리자 3역할만(user 403), 일반 관리자는 업로드 403이지만 조회는 된다', async () => {
    mockDb.signIn(mockUser);
    expect((await fetch(apiUrl(ADMIN_RESULT_PATHS.active))).status).toBe(403);
    mockDb.signIn(mockAdmin);
    expect((await fetch(apiUrl(ADMIN_RESULT_PATHS.active))).status).toBe(200);
    const denied = await upload({ file: csvFile(latestCsv(), 'bin_latest.csv'), result_type: 'bin_latest', pin_name: 'p' });
    expect(denied.status).toBe(403);
    mockDb.signIn(mockMidAdmin);
    const created = await upload({ file: csvFile(latestCsv(), 'bin_latest.csv'), result_type: 'bin_latest', pin_name: 'p' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ period_start: NEW_PERIOD_START });
  });

  it('429에는 Retry-After 헤더가 붙는다', async () => {
    mockResults.setRateLimitEnabled(true);
    mockDb.signIn(mockSuperAdmin);
    const file = () => csvFile(latestCsv(), 'bin_latest.csv');
    expect((await upload({ file: file(), result_type: 'bin_latest', pin_name: 'p' })).status).toBe(201);
    const limited = await upload({ file: file(), result_type: 'bin_latest', pin_name: 'p' });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThanOrEqual(59);
  });

  it('오류 행 CSV: UTF-8 BOM·CRLF·헤더 row,field,reason,value, 모든 오류, 수식 주입 방지 \', 파일명', async () => {
    mockDb.signIn(mockSuperAdmin);
    const created = await upload({ file: new File(['x'], 'bin_latest_error.xlsx'), result_type: 'bin_latest', pin_name: 'p' });
    const uploadId = (created.body.files as ResultBatchView['files']).bin_latest?.upload_id ?? '';
    const response = await fetch(apiUrl(ADMIN_RESULT_PATHS.errorsCsv(uploadId)));
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
    expect(response.headers.get('Content-Disposition')).toBe(`attachment; filename="bin_latest_errors_${uploadId}.csv"`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
    const lines = text.slice(1).split('\r\n');
    expect(lines[0]).toBe('row,field,reason,value');
    expect(lines[1]).toBe("2,fill_pct,0~100 범위를 벗어났습니다.,'=1+1");
    expect(lines).toHaveLength(1 + 120 + 1);
    expect(lines.at(-1)).toBe('');
    expect(text.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('download 실행권이 없으면 오류 행 CSV 403, 다른 관리자의 업로드는 404', async () => {
    mockDb.signIn(mockSuperAdmin);
    const created = await upload({ file: new File(['x'], 'bin_latest_error.xlsx'), result_type: 'bin_latest', pin_name: 'p' });
    const uploadId = (created.body.files as ResultBatchView['files']).bin_latest?.upload_id ?? '';
    mockDb.signIn(mockMidAdmin);
    expect((await fetch(apiUrl(ADMIN_RESULT_PATHS.errorsCsv(uploadId)))).status).toBe(404);
    mockDb.setMenus('mid_admin', withResultActions(adminMenusFor('mid_admin'), ['read', 'apply']));
    const forbidden = await fetch(apiUrl(ADMIN_RESULT_PATHS.errorsCsv(uploadId)));
    expect(forbidden.status).toBe(403);
  });
});
