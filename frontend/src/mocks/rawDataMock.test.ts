/**
 * 별도 데이터 관리 목 계약(S8 AC-7). 백엔드 `app/raw_data` 규칙(readMe '별도 데이터 관리·구역·담당 구역', 명세 7.3)을
 * 흉내 내는지 확인한다. 저장소(mockRawData)를 직접 부르거나, 권한은 목 서버(MSW)에 실제 요청을 보낸다.
 * 기대값은 테스트가 따로 적는다.
 */
import { describe, expect, it } from 'vitest';
import { ADMIN_RAW_DATA_PATHS } from '../api/config';
import type { MenuNode, PageResponse, RawDataFilesResponse } from '../api/types';
import { mockDb } from './db';
import { adminMenusFor, mockAdmin, mockMidAdmin, mockSuperAdmin, mockUser } from './fixtures';
import { apiUrl } from './handlers';
import { mockPermissions } from './permissionsData';
import { mockRawData, type MockRawOutcome } from './rawDataStore';

function data<T>(outcome: MockRawOutcome<T>): T {
  if (!outcome.ok) throw new Error(`실패 응답: ${outcome.status} ${JSON.stringify(outcome.body)}`);
  return outcome.data;
}

function failure<T>(outcome: MockRawOutcome<T>) {
  if (outcome.ok) throw new Error('성공 응답');
  return outcome;
}

function ids<T>(page: PageResponse<T>, key: keyof T): unknown[] {
  return page.items.map((item) => item[key]);
}

const ALL = { page: 1, size: 100 };

describe('파일 목록', () => {
  it('master·measurements·collections 순으로 테이블·헤더·행 수·마지막 적재 시각·적재 기록(최신순)을 준다', () => {
    const { files } = mockRawData.files();
    expect(files.map((file) => [file.kind, file.table, file.headers, file.row_count, file.last_loaded_at])).toEqual([
      ['master', 'raw_bins', ['bin_id', 'bin_name', 'zone_id', 'zone_name', 'bin_type', 'threshold_pct'], 120, '2026-12-04 08:30:00'],
      ['measurements', 'raw_bin_measurements', ['measurement_id', 'bin_id', 'measured_at', 'fill_pct'], 45, '2026-12-01 09:05:00'],
      ['collections', 'raw_bin_collections', ['collection_id', 'bin_id', 'collected_at'], 25, '2026-12-03 14:00:00'],
    ]);
    expect(files[0].loads).toEqual([
      { id: 'mock-raw-load-0005', file_name: 'master_update.csv', loaded_at: '2026-12-04 08:30:00', total_rows: 11, inserted: 8, duplicates: 1, conflicts: 1, errors: 1 },
      { id: 'mock-raw-load-0001', file_name: 'master.csv', loaded_at: '2026-12-01 09:00:00', total_rows: 112, inserted: 112, duplicates: 0, conflicts: 0, errors: 0 },
    ]);
    expect(files[2].loads.map((load) => load.file_name)).toEqual(['collections_update.csv', 'collections.csv']);
  });

  it('master는 기존 목 수거함과 같은 값이고 출처(파일명·행 번호·적재 시각)를 가진다', () => {
    const page = data(mockRawData.searchBins({ page: 1, size: 2 }));
    expect(page.items).toEqual([
      { bin_id: 'B001', bin_name: '금촌2동 행정복지센터 실습 1호', zone_id: 'PZ001', zone_name: '금촌2동 행정복지센터', bin_type: '종이팩', threshold_pct: 80, file_name: 'master.csv', source_row: 2, loaded_at: '2026-12-01 09:00:00' },
      { bin_id: 'B002', bin_name: '금촌2동 행정복지센터 실습 2호', zone_id: 'PZ001', zone_name: '금촌2동 행정복지센터', bin_type: '종이팩', threshold_pct: 80, file_name: 'master.csv', source_row: 3, loaded_at: '2026-12-01 09:00:00' },
    ]);
    const last = data(mockRawData.searchBins({ bin_id: 'B113', ...ALL })).items[0];
    expect(last).toMatchObject({ file_name: 'master_update.csv', source_row: 2, loaded_at: '2026-12-04 08:30:00' });
  });
});

describe('필터 규칙', () => {
  it('ID·코드·분류는 정확히 일치(대소문자 구분)', () => {
    expect(data(mockRawData.searchBins({ bin_id: 'B001', ...ALL })).total).toBe(1);
    expect(data(mockRawData.searchBins({ bin_id: 'b001', ...ALL })).total).toBe(0);
    expect(data(mockRawData.searchBins({ bin_id: 'B00', ...ALL })).total).toBe(0);
    expect(data(mockRawData.searchBins({ zone_id: 'PZ002', ...ALL })).total).toBe(8);
    expect(data(mockRawData.searchBins({ zone_id: 'pz002', ...ALL })).total).toBe(0);
    expect(data(mockRawData.searchBins({ bin_type: '투명페트병', ...ALL })).total).toBe(40);
    expect(data(mockRawData.searchBins({ bin_type: '투명', ...ALL })).total).toBe(0);
    expect(ids(data(mockRawData.searchMeasurements({ measurement_id: 'ME000003', ...ALL })), 'measurement_id')).toEqual(['ME000003']);
    expect(data(mockRawData.searchMeasurements({ measurement_id: 'me000003', ...ALL })).total).toBe(0);
    expect(ids(data(mockRawData.searchCollections({ collection_id: 'CO000007', ...ALL })), 'collection_id')).toEqual(['CO000007']);
    // 측정 B001: 15개 수거함을 돌아가므로 45행 중 3행
    expect(data(mockRawData.searchMeasurements({ bin_id: 'B001', ...ALL })).total).toBe(3);
  });

  it('이름은 부분 일치(대소문자 무시)이고 `%`·`_`는 글자 그대로다', () => {
    expect(data(mockRawData.searchBins({ bin_name: '실습 1호', ...ALL })).total).toBe(15);
    expect(data(mockRawData.searchBins({ zone_name: '산내마을', ...ALL })).total).toBe(16);
    // 시드 이름에는 `%`·`_`가 없다: 와일드카드로 해석하면 모두 맞겠지만 글자 그대로라 0건
    expect(data(mockRawData.searchBins({ zone_name: '%', ...ALL })).total).toBe(0);
    expect(data(mockRawData.searchBins({ bin_name: '_', ...ALL })).total).toBe(0);
    expect(data(mockRawData.searchBins({ bin_name: '실습%호', ...ALL })).total).toBe(0);

    // 영문·기호가 든 이름(시드에는 없어 테스트용 행을 넣는다)
    mockRawData.insertBin({
      bin_id: 'Bx01',
      bin_name: 'Test Box_A%1',
      zone_id: 'PZ999',
      zone_name: 'Zone Alpha',
      bin_type: '종이팩',
      threshold_pct: 80,
      file_name: 'master_extra.csv',
      source_row: 2,
      loaded_at: '2026-12-04 09:00:00',
    });
    for (const name of ['test box', 'TEST BOX', 'box_a%', '_A%1']) {
      expect(ids(data(mockRawData.searchBins({ bin_name: name, ...ALL })), 'bin_id')).toEqual(['Bx01']);
    }
    expect(ids(data(mockRawData.searchBins({ zone_name: 'zone ALPHA', ...ALL })), 'bin_id')).toEqual(['Bx01']);
    expect(data(mockRawData.searchBins({ bin_name: 'Box%1', ...ALL })).total).toBe(0);
    expect(data(mockRawData.searchBins({ bin_name: 'Test_Box', ...ALL })).total).toBe(0);
    // ID는 대소문자 구분
    expect(data(mockRawData.searchBins({ bin_id: 'BX01', ...ALL })).total).toBe(0);
  });

  it('수치 범위는 최소·최대를 포함한다', () => {
    const exact = data(mockRawData.searchBins({ threshold_min: 90, threshold_max: 90, ...ALL }));
    expect(exact.total).toBeGreaterThan(0);
    expect(exact.items.every((item) => item.threshold_pct === 90)).toBe(true);
    const low = data(mockRawData.searchBins({ threshold_max: 75, ...ALL }));
    expect(low.items.every((item) => item.threshold_pct === 75)).toBe(true);
    expect(low.total).toBeGreaterThan(0);
    // 경계값 80·85를 포함하고 75·90은 뺀다.
    const middle = data(mockRawData.searchBins({ threshold_min: 80, threshold_max: 85, ...ALL }));
    expect(new Set(middle.items.map((item) => item.threshold_pct))).toEqual(new Set([80, 85]));
    expect(data(mockRawData.searchBins({ threshold_min: 80.01, threshold_max: 84.99, ...ALL })).total).toBe(0);
    // 측정 ME000001 적재율 37.19(=3719 % 10000 / 100)
    const fill = data(mockRawData.searchMeasurements({ fill_min: 37.19, fill_max: 37.19, ...ALL }));
    expect(ids(fill, 'measurement_id')).toEqual(['ME000001']);
  });

  it('시각은 [시작, 종료)이고 한쪽만 주면 그쪽만 건다', () => {
    // 측정 시각: 2026-11-30 08:00:00에서 53분씩 23가지(ME000001·ME000024가 08:00:00)
    const at = data(mockRawData.searchMeasurements({ measured_from: '2026-11-30 08:00:00', ...ALL }));
    expect(ids(at, 'measurement_id')).toEqual(['ME000001', 'ME000024']);
    const before = data(mockRawData.searchMeasurements({ measured_to: '2026-11-30 08:00:00', ...ALL }));
    expect(before.total).toBe(43);
    const window = data(
      mockRawData.searchMeasurements({ measured_from: '2026-11-30 07:07:00', measured_to: '2026-11-30 08:00:00', ...ALL }),
    );
    expect(ids(window, 'measurement_id')).toEqual(['ME000002', 'ME000025']);
    // master는 적재 시각으로 거른다.
    expect(data(mockRawData.searchBins({ loaded_from: '2026-12-04 08:30:00', ...ALL })).total).toBe(8);
    expect(data(mockRawData.searchBins({ loaded_to: '2026-12-04 08:30:00', ...ALL })).total).toBe(112);
    expect(data(mockRawData.searchCollections({ collected_from: '2026-11-29 18:00:00', collected_to: '2026-11-29 18:00:01', ...ALL })).total).toBe(2);
  });

  it('모든 조건을 함께(AND) 적용한다', () => {
    const page = data(mockRawData.searchBins({ zone_id: 'PZ002', bin_name: '실습 1호', threshold_min: 80, ...ALL }));
    expect(ids(page, 'bin_id')).toEqual(['B009']);
    expect(data(mockRawData.searchBins({ zone_id: 'PZ002', bin_id: 'B001', ...ALL })).total).toBe(0);
  });

  it('문자열 조건은 앞뒤 공백을 지우고 빈 값·공백만·null은 조건 없음이다', () => {
    expect(data(mockRawData.searchBins({ bin_id: '  B001\t', ...ALL })).total).toBe(1);
    expect(data(mockRawData.searchBins({ bin_name: ' 행정 ', zone_id: ' PZ002 ', ...ALL })).total).toBe(8);
    expect(data(mockRawData.searchBins({ bin_id: '   ', zone_name: '', bin_type: null, ...ALL })).total).toBe(120);
  });
});

describe('정렬', () => {
  it('master는 bin_id 오름차순', () => {
    const page = data(mockRawData.searchBins({ page: 1, size: 100 }));
    const binIds = ids(page, 'bin_id') as string[];
    expect(binIds.slice(0, 3)).toEqual(['B001', 'B002', 'B003']);
    expect([...binIds].sort()).toEqual(binIds);
  });

  it('측정은 measured_at 내림차순, 같으면 measurement_id 오름차순', () => {
    const page = data(mockRawData.searchMeasurements({ page: 1, size: 4 }));
    expect(page.items.map((item) => [item.measured_at, item.measurement_id])).toEqual([
      ['2026-11-30 08:00:00', 'ME000001'],
      ['2026-11-30 08:00:00', 'ME000024'],
      ['2026-11-30 07:07:00', 'ME000002'],
      ['2026-11-30 07:07:00', 'ME000025'],
    ]);
  });

  it('수거는 collected_at 내림차순, 같으면 collection_id 오름차순', () => {
    const page = data(mockRawData.searchCollections({ page: 1, size: 3 }));
    expect(page.items.map((item) => [item.collected_at, item.collection_id])).toEqual([
      ['2026-11-29 18:00:00', 'CO000001'],
      ['2026-11-29 18:00:00', 'CO000014'],
      ['2026-11-29 16:23:00', 'CO000002'],
    ]);
  });
});

describe('오류', () => {
  it('시각 형식 위반은 400 INVALID_DATETIME과 그 field', () => {
    for (const value of ['2026-11-28', '2026-11-28T00:00:00', '2026-11-28 00:00:00+09:00', '2026-02-30 00:00:00', 20261128]) {
      expect(failure(mockRawData.searchMeasurements({ measured_from: value, ...ALL }))).toMatchObject({
        status: 400,
        body: { code: 'INVALID_DATETIME', field: 'measured_from' },
      });
    }
    expect(failure(mockRawData.searchBins({ loaded_to: '2026-12-01', ...ALL })).body).toMatchObject({ code: 'INVALID_DATETIME', field: 'loaded_to' });
  });

  it('시작 >= 종료는 400 INVALID_RANGE(field: 종료 쪽)', () => {
    const same = '2026-11-30 00:00:00';
    expect(failure(mockRawData.searchBins({ loaded_from: same, loaded_to: same, ...ALL })).body).toMatchObject({ code: 'INVALID_RANGE', field: 'loaded_to' });
    expect(
      failure(mockRawData.searchMeasurements({ measured_from: '2026-11-30 00:00:01', measured_to: same, ...ALL })).body,
    ).toMatchObject({ code: 'INVALID_RANGE', field: 'measured_to' });
    expect(failure(mockRawData.searchCollections({ collected_from: same, collected_to: same, ...ALL })).body).toMatchObject({
      code: 'INVALID_RANGE',
      field: 'collected_to',
    });
  });

  it('최소 > 최대는 400 INVALID_NUMBER_RANGE(field: 최대 쪽), 같으면 그 값만', () => {
    expect(failure(mockRawData.searchBins({ threshold_min: 90, threshold_max: 80, ...ALL }))).toMatchObject({
      status: 400,
      body: { code: 'INVALID_NUMBER_RANGE', field: 'threshold_max' },
    });
    expect(failure(mockRawData.searchMeasurements({ fill_min: 50.01, fill_max: 50, ...ALL })).body).toMatchObject({
      code: 'INVALID_NUMBER_RANGE',
      field: 'fill_max',
    });
    expect(mockRawData.searchMeasurements({ fill_min: 50, fill_max: 50, ...ALL }).ok).toBe(true);
  });

  it('알 수 없는 필드(다른 파일의 조건 포함)는 400 VALIDATION_ERROR', () => {
    expect(failure(mockRawData.searchBins({ fill_min: 1, ...ALL })).body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'fill_min' });
    expect(failure(mockRawData.searchCollections({ unknown: 'x', ...ALL })).body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'unknown' });
    expect(failure(mockRawData.searchMeasurements({ bin_name: 'x', ...ALL })).body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'bin_name' });
  });

  it('형식·길이 위반(문자열 아님·길이 초과·수 아님)은 400 VALIDATION_ERROR와 그 field', () => {
    expect(failure(mockRawData.searchBins({ bin_id: 1, ...ALL })).body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'bin_id' });
    expect(failure(mockRawData.searchBins({ bin_id: 'B'.repeat(51), ...ALL })).body).toMatchObject({ field: 'bin_id' });
    expect(mockRawData.searchBins({ bin_id: 'B'.repeat(50), ...ALL }).ok).toBe(true);
    expect(failure(mockRawData.searchBins({ bin_name: '가'.repeat(101), ...ALL })).body).toMatchObject({ field: 'bin_name' });
    expect(failure(mockRawData.searchBins({ bin_type: 'x'.repeat(51), ...ALL })).body).toMatchObject({ field: 'bin_type' });
    expect(failure(mockRawData.searchMeasurements({ fill_min: '50', ...ALL })).body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'fill_min' });
  });

  it('page는 1~100000, size는 1~100 정수다(없으면 1·20)', () => {
    for (const page of [0, 100_001, 1.5, '1']) {
      expect(failure(mockRawData.searchBins({ page, size: 20 })).body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'page' });
    }
    for (const size of [0, 101]) {
      expect(failure(mockRawData.searchCollections({ page: 1, size })).body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'size' });
    }
    expect(data(mockRawData.searchBins({}))).toMatchObject({ page: 1, size: 20, total: 120 });
    expect(data(mockRawData.searchBins({ page: 100_000, size: 100 }))).toMatchObject({ items: [], total: 120 });
    const second = data(mockRawData.searchMeasurements({ page: 3, size: 20 }));
    expect(second).toMatchObject({ page: 3, size: 20, total: 45 });
    expect(second.items).toHaveLength(5);
  });
});

describe('권한(목 서버)', () => {
  async function status(path: string, init?: RequestInit): Promise<number> {
    return (await fetch(apiUrl(path), init)).status;
  }

  const search = () => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ page: 1, size: 20 }) });

  it('관리자 3역할은 200, user는 403, 미인증은 401', async () => {
    expect(await status(ADMIN_RAW_DATA_PATHS.files)).toBe(401);
    mockDb.signIn(mockUser);
    expect(await status(ADMIN_RAW_DATA_PATHS.files)).toBe(403);
    expect(await status(ADMIN_RAW_DATA_PATHS.binsSearch, search())).toBe(403);
    for (const account of [mockSuperAdmin, mockMidAdmin, mockAdmin]) {
      mockDb.signIn(account);
      const response = await fetch(apiUrl(ADMIN_RAW_DATA_PATHS.files));
      expect(response.status).toBe(200);
      expect(((await response.json()) as RawDataFilesResponse).files).toHaveLength(3);
      expect(await status(ADMIN_RAW_DATA_PATHS.measurementsSearch, search())).toBe(200);
    }
  });

  it('admin_raw_data read가 없으면 403(권한 저장소 회수·setMenus 재정의)', async () => {
    mockPermissions.setGranted('admin', 'admin_raw_data', 'read', false);
    mockDb.signIn(mockAdmin);
    expect(await status(ADMIN_RAW_DATA_PATHS.files)).toBe(403);
    expect(await status(ADMIN_RAW_DATA_PATHS.collectionsSearch, search())).toBe(403);
    mockDb.signIn(mockMidAdmin);
    expect(await status(ADMIN_RAW_DATA_PATHS.files)).toBe(200);

    const withoutRead: MenuNode[] = adminMenusFor('mid_admin').map((menu) => ({
      ...menu,
      children: menu.children.filter((child) => child.key !== 'admin_raw_data'),
    }));
    mockDb.setMenus('mid_admin', withoutRead);
    expect(await status(ADMIN_RAW_DATA_PATHS.files)).toBe(403);
    expect(await status(ADMIN_RAW_DATA_PATHS.binsSearch, search())).toBe(403);
  });

  it('검색 오류는 목 서버에서도 400과 본문(code·field)이다', async () => {
    mockDb.signIn(mockSuperAdmin);
    const response = await fetch(apiUrl(ADMIN_RAW_DATA_PATHS.measurementsSearch), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fill_min: 90, fill_max: 10, page: 1, size: 20 }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'INVALID_NUMBER_RANGE', field: 'fill_max' });
  });
});

describe('reset', () => {
  it('reset()은 처음 상태(행·적재 기록)로 돌아간다', () => {
    const before = mockRawData.files();
    mockRawData.clear('master');
    mockRawData.clear('collections');
    const cleared = mockRawData.files().files[0];
    expect(cleared).toMatchObject({ row_count: 0, last_loaded_at: null, loads: [] });
    expect(data(mockRawData.searchBins(ALL)).total).toBe(0);
    mockRawData.reset();
    expect(mockRawData.files()).toEqual(before);
    expect(data(mockRawData.searchBins(ALL)).total).toBe(120);
    expect(data(mockRawData.searchCollections(ALL)).total).toBe(25);
  });
});
