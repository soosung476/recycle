import { describe, expect, it } from 'vitest';
import { BIN_PATHS, INSPECTION_REQUESTS_PATH } from '../api/config';
import type { BinListRequest, BinRow } from '../api/types';
import { correctedPage, countBinTabs, sortBinRows } from './binsMock';
import { mockDb } from './db';
import { mockAdmin, mockSuperAdmin, mockUser } from './fixtures';
import { apiUrl } from './handlers';

function row(binId: string, values: Partial<BinRow> = {}): BinRow {
  return {
    bin_id: binId,
    bin_name: `수거함 ${binId}`,
    zone_id: 'Z1',
    zone_name: '구역',
    bin_type: '종이팩',
    fill_pct: 50,
    threshold_pct: 80,
    excess_pct: -30,
    is_over_threshold: 0,
    measured_at: '2026-11-29 10:00:00',
    last_collected_at: '2026-11-28 10:00:00',
    has_open_request: false,
    ...values,
  };
}

const ids = (rows: readonly BinRow[]) => rows.map((item) => item.bin_id);

describe('목 정렬·건수 함수(AC-10)', () => {
  it('수거 권장: 초과 폭 내림차순 → 같으면 적재율 내림차순 → 그다음 bin_id 오름차순(sort 무시)', () => {
    const rows = [
      row('B005', { excess_pct: 5, fill_pct: 85, is_over_threshold: 1 }),
      row('B004', { excess_pct: 10, fill_pct: 90, is_over_threshold: 1 }),
      row('B003', { excess_pct: 10, fill_pct: 95, threshold_pct: 85, is_over_threshold: 1 }),
      row('B002', { excess_pct: 10, fill_pct: 90, is_over_threshold: 1 }),
      row('B001', { excess_pct: 2.5, fill_pct: 82.5, is_over_threshold: 1 }),
    ];
    const expected = ['B003', 'B002', 'B004', 'B005', 'B001'];
    expect(ids(sortBinRows(rows, 'recommended', null))).toEqual(expected);
    expect(ids(sortBinRows(rows, 'recommended', { key: 'bin_id', direction: 'desc' }))).toEqual(expected);
    // 입력 배열은 바꾸지 않는다.
    expect(ids(rows)).toEqual(['B005', 'B004', 'B003', 'B002', 'B001']);
  });

  it('전체·미확인: sort가 null이면 bin_id 오름차순', () => {
    const rows = [row('B010'), row('B002'), row('B007')];
    expect(ids(sortBinRows(rows, 'all', null))).toEqual(['B002', 'B007', 'B010']);
    expect(ids(sortBinRows(rows, 'unknown', null))).toEqual(['B002', 'B007', 'B010']);
  });

  it('null 값은 방향과 관계없이 항상 뒤이고, 동점은 bin_id 오름차순이다', () => {
    const rows = [
      row('B006', { fill_pct: null, excess_pct: null, is_over_threshold: null, measured_at: null }),
      row('B005', { fill_pct: 40 }),
      row('B004', { fill_pct: null, excess_pct: null, is_over_threshold: null, measured_at: null }),
      row('B003', { fill_pct: 70 }),
      row('B002', { fill_pct: 40 }),
      row('B001', { fill_pct: 70 }),
    ];
    expect(ids(sortBinRows(rows, 'all', { key: 'fill_pct', direction: 'asc' }))).toEqual([
      'B002', 'B005', 'B001', 'B003', 'B004', 'B006',
    ]);
    expect(ids(sortBinRows(rows, 'all', { key: 'fill_pct', direction: 'desc' }))).toEqual([
      'B001', 'B003', 'B002', 'B005', 'B004', 'B006',
    ]);
    expect(ids(sortBinRows(rows, 'all', { key: 'measured_at', direction: 'desc' })).slice(-2)).toEqual([
      'B004', 'B006',
    ]);
  });

  it('최근 수거 시각·구역(이름→ID)·이름 정렬도 null은 뒤, 동점은 bin_id 오름차순이다', () => {
    const rows = [
      row('B004', { last_collected_at: null, zone_id: 'PZ005', zone_name: '가', bin_name: '나' }),
      row('B003', { last_collected_at: '2026-11-28 09:00:00', zone_id: 'PZ001', zone_name: '나', bin_name: '가' }),
      row('B002', { last_collected_at: '2026-11-28 12:00:00', zone_id: 'PZ002', zone_name: '가', bin_name: '가' }),
      row('B001', { last_collected_at: '2026-11-28 09:00:00', zone_id: 'PZ001', zone_name: '나', bin_name: '다' }),
    ];
    expect(ids(sortBinRows(rows, 'unknown', { key: 'last_collected_at', direction: 'desc' }))).toEqual([
      'B002', 'B001', 'B003', 'B004',
    ]);
    expect(ids(sortBinRows(rows, 'unknown', { key: 'last_collected_at', direction: 'asc' }))).toEqual([
      'B001', 'B003', 'B002', 'B004',
    ]);
    // 구역은 이름이 먼저이고, 이름이 같으면 구역 ID다(PZ002·PZ005가 같은 이름)
    expect(ids(sortBinRows(rows, 'all', { key: 'zone', direction: 'asc' }))).toEqual(['B002', 'B004', 'B001', 'B003']);
    expect(ids(sortBinRows(rows, 'all', { key: 'zone', direction: 'desc' }))).toEqual(['B001', 'B003', 'B004', 'B002']);
    expect(ids(sortBinRows(rows, 'all', { key: 'bin_name', direction: 'asc' }))).toEqual(['B002', 'B003', 'B004', 'B001']);
  });

  it('탭 건수: 수거 권장=초과, 전체=초과+정상, 미확인=null', () => {
    expect(
      countBinTabs([
        { is_over_threshold: 1 },
        { is_over_threshold: 1 },
        { is_over_threshold: 0 },
        { is_over_threshold: null },
      ]),
    ).toEqual({ recommended: 2, all: 3, unknown: 1 });
    expect(countBinTabs([])).toEqual({ recommended: 0, all: 0, unknown: 0 });
  });

  it('쪽 보정: 마지막 쪽을 넘으면 마지막 쪽, total 0이면 1', () => {
    expect(correctedPage(1, 0, 20)).toBe(1);
    expect(correctedPage(5, 0, 20)).toBe(1);
    expect(correctedPage(3, 21, 10)).toBe(3);
    expect(correctedPage(4, 21, 10)).toBe(3);
    expect(correctedPage(2, 20, 10)).toBe(2);
  });
});

const BASE: BinListRequest = {
  period_start: '2026-11-29 00:00:00',
  zone_id: null,
  bin_type: null,
  tab: 'recommended',
  status: null,
  keyword: '',
  sort: null,
  page: 1,
  size: 20,
};

async function post(path: string, body: unknown) {
  const response = await fetch(apiUrl(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe('수거함 목 API 계약(R-2)', () => {
  it.each([
    ['정시가 아닌 기간', { period_start: '2026-11-29 00:30:00' }, 'period_start'],
    ['담당 밖 구역', { zone_id: 'PZ003' }, 'zone_id'],
    ['범위에 없는 유형', { bin_type: '투명페트병' }, 'bin_type'],
    ['없는 탭', { tab: 'over' }, 'tab'],
    ['전체 탭의 없는 상태', { tab: 'all', status: 'hidden' }, 'status'],
    ['51자 검색어', { keyword: 'a'.repeat(51) }, 'keyword'],
    ['미확인 탭의 적재율 정렬', { tab: 'unknown', sort: { key: 'fill_pct', direction: 'asc' } }, 'sort'],
    ['없는 정렬 key', { tab: 'all', sort: { key: 'threshold', direction: 'asc' } }, 'sort'],
    ['0쪽', { page: 0 }, 'page'],
    ['상한(100000)을 넘는 쪽', { page: 100_001 }, 'page'],
    ['행 수 30', { size: 30 }, 'size'],
  ])('사용자 list: %s는 400 field가 맞다', async (_label, patch, field) => {
    mockDb.signIn(mockUser);
    const { status, body } = await post(BIN_PATHS.user.list, { ...BASE, ...patch });
    expect(status).toBe(400);
    expect(body).toMatchObject({ code: 'VALIDATION_ERROR', field });
  });

  it('all 탭이 아니면 status를 무시한다(백엔드 ⑦-2)', async () => {
    mockDb.signIn(mockUser);
    const withStatus = await post(BIN_PATHS.user.list, { ...BASE, status: 'over' });
    const withoutStatus = await post(BIN_PATHS.user.list, BASE);
    expect(withStatus.status).toBe(200);
    expect(withStatus.body).toEqual(withoutStatus.body);
  });

  it('형식이 틀린 기간은 400 INVALID_DATETIME field period_start', async () => {
    mockDb.signIn(mockUser);
    const { status, body } = await post(BIN_PATHS.user.list, { ...BASE, period_start: '2026/11/29' });
    expect(status).toBe(400);
    expect(body).toMatchObject({ code: 'INVALID_DATETIME', field: 'period_start' });
  });

  it('반영되지 않은 기간·조건에 맞는 행이 없으면 result: null', async () => {
    mockDb.signIn(mockSuperAdmin);
    const { status, body } = await post(BIN_PATHS.admin.list, { ...BASE, period_start: '2026-11-01 00:00:00' });
    expect(status).toBe(200);
    expect(body).toEqual({
      period_start: '2026-11-01 00:00:00',
      period_end: '2026-11-01 12:00:00',
      result: null,
    });
  });

  it('마지막 쪽을 넘는 page는 마지막 쪽으로 보정하고, 미확인 탭은 허용된 정렬을 쓴다', async () => {
    mockDb.signIn(mockSuperAdmin);
    const { status, body } = await post(BIN_PATHS.admin.list, { ...BASE, tab: 'all', page: 99, size: 50 });
    expect(status).toBe(200);
    const result = body.result as { total: number; page: number; items: unknown[] };
    expect(result.page).toBe(Math.ceil(result.total / 50));
    expect(result.items).toHaveLength(result.total - (result.page - 1) * 50);

    const unknown = await post(BIN_PATHS.admin.list, {
      ...BASE,
      tab: 'unknown',
      sort: { key: 'last_collected_at', direction: 'desc' },
    });
    expect(unknown.status).toBe(200);
  });

  it('사용자 detail: 담당 밖·없는 수거함은 404 BIN_NOT_FOUND, 관리자 detail의 my_requests는 []', async () => {
    mockDb.signIn(mockUser);
    for (const binId of ['B017', 'B999']) {
      const { status, body } = await post(BIN_PATHS.user.detail, { period_start: BASE.period_start, bin_id: binId });
      expect(status).toBe(404);
      expect(body).toEqual({ code: 'BIN_NOT_FOUND', message: '수거함을 찾을 수 없습니다.' });
    }
    const mine = await post(BIN_PATHS.user.detail, { period_start: BASE.period_start, bin_id: 'B009' });
    expect((mine.body.inspection as { my_requests: unknown[] }).my_requests).toHaveLength(2);

    mockDb.signIn(mockSuperAdmin);
    const admin = await post(BIN_PATHS.admin.detail, { period_start: BASE.period_start, bin_id: 'B009' });
    expect(admin.status).toBe(200);
    expect(admin.body.inspection).toEqual({ has_open_request: false, my_requests: [] });
    const open = await post(BIN_PATHS.admin.detail, { period_start: BASE.period_start, bin_id: 'B002' });
    expect(open.body.inspection).toEqual({ has_open_request: true, my_requests: [] });
  });

  it('점검 요청: 201 접수, 같은 수거함 다시 요청은 409, 담당 밖은 400 bin_id, 빈 사유는 400 reason, 관리자는 403', async () => {
    mockDb.signIn(mockUser);
    const created = await post(INSPECTION_REQUESTS_PATH, { bin_id: 'B001', reason: '  확인 부탁드립니다  ' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      bin_id: 'B001',
      reason: '확인 부탁드립니다',
      status: 'received',
      result: null,
      result_reason: null,
      processed_at: null,
    });
    const again = await post(INSPECTION_REQUESTS_PATH, { bin_id: 'B001', reason: '다시' });
    expect(again.status).toBe(409);
    expect(again.body).toEqual({
      code: 'INSPECTION_REQUEST_OPEN',
      message: '이 수거함에는 처리 중인 점검 요청이 있습니다.',
    });
    expect((await post(INSPECTION_REQUESTS_PATH, { bin_id: 'B017', reason: '사유' })).body).toMatchObject({
      code: 'VALIDATION_ERROR',
      field: 'bin_id',
    });
    expect((await post(INSPECTION_REQUESTS_PATH, { bin_id: 'B003', reason: '   ' })).body).toMatchObject({
      code: 'VALIDATION_ERROR',
      field: 'reason',
    });

    mockDb.signIn(mockAdmin);
    expect((await post(INSPECTION_REQUESTS_PATH, { bin_id: 'B003', reason: '사유' })).status).toBe(403);
  });
});
