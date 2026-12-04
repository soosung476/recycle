import { describe, expect, it } from 'vitest';
import { DASHBOARD_PATHS } from '../api/config';
import { mockBins, mockResultSets, mockZones } from './dashboardData';
import { mockDb } from './db';
import { mockSuperAdmin, mockUser, mockUserWithoutZones, mockZoneAssignmentSeeds } from './fixtures';
import { apiUrl } from './handlers';

async function post(path: string, body: unknown) {
  const response = await fetch(apiUrl(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function get(path: string) {
  const response = await fetch(apiUrl(path));
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const PERIODS = ['2026-11-28 00:00:00', '2026-11-29 00:00:00'];

describe('대시보드 목 원본 데이터(R-2)', () => {
  it('구역 15개·수거함 120개(구역마다 8개, B001~B120)이고 이름이 같은 구역 쌍이 있다', () => {
    expect(mockZones).toHaveLength(15);
    expect(mockBins).toHaveLength(120);
    expect(mockBins[0]).toMatchObject({
      bin_id: 'B001',
      bin_name: '금촌2동 행정복지센터 실습 1호',
      zone_id: 'PZ001',
      threshold_pct: 80,
    });
    expect(mockBins[119].bin_id).toBe('B120');
    for (const zone of mockZones) {
      expect(mockBins.filter((bin) => bin.zone_id === zone.zone_id)).toHaveLength(8);
    }
    const name = (id: string) => mockZones.find((zone) => zone.zone_id === id)?.zone_name;
    expect(name('PZ002')).toBe(name('PZ005'));
    expect(name('PZ002')).toBe('운정1동 행정복지센터');
    expect(name('PZ004')).toBe(name('PZ015'));
    expect(name('PZ004')).toBe('월롱면 행정복지센터');
    expect(new Set(mockBins.map((bin) => bin.bin_type))).toEqual(new Set(['종이팩', '투명페트병']));
    expect(new Set(mockBins.map((bin) => bin.threshold_pct))).toEqual(new Set([75, 80, 85, 90]));
  });

  it('반영 기간은 11-28·11-29 두 개이고 각각 bin_latest·bin_hourly 행이 있다', () => {
    expect(mockResultSets.map((set) => [set.period_start, set.period_end, set.uploaded_at])).toEqual([
      ['2026-11-28 00:00:00', '2026-11-28 12:00:00', '2026-11-30 09:00:00'],
      ['2026-11-29 00:00:00', '2026-11-29 12:00:00', '2026-11-30 09:30:00'],
    ]);
    for (const set of mockResultSets) {
      expect(set.files.map((file) => file.file_name)).toEqual(['bin_latest.xlsx', 'bin_hourly.xlsx']);
      expect(set.latest).toHaveLength(120);
      expect(set.hourly.length).toBeGreaterThan(0);
      for (const row of set.hourly) {
        expect(row.over_count).toBeLessThanOrEqual(row.measurement_count);
        expect(row.hour_start >= set.period_start && row.hour_start < set.period_end).toBe(true);
        expect(row.hour_start.endsWith(':00:00')).toBe(true);
      }
    }
  });

  it.each(PERIODS)('%s에는 미확인·초과·비초과 수거함이 모두 있다', (periodStart) => {
    const set = mockResultSets.find((item) => item.period_start === periodStart);
    const states = new Set(set?.latest.map((row) => row.is_over_threshold));
    expect(states).toEqual(new Set([0, 1, null]));
    const unknown = set?.latest.find((row) => row.is_over_threshold === null);
    expect(unknown?.fill_pct).toBeNull();
    // 초과 여부는 적재율이 경보 기준보다 클 때만 1이다.
    for (const row of set?.latest ?? []) {
      if (row.fill_pct === null) continue;
      expect(row.is_over_threshold).toBe(row.fill_pct > row.threshold_pct ? 1 : 0);
    }
  });

  it('11-29에는 over_count 합이 0이지만 유효 관측은 있는 구역이 있다', () => {
    const set = mockResultSets.find((item) => item.period_start === '2026-11-29 00:00:00');
    const zonesWithoutOver = mockZones.filter((zone) => {
      const rows = set?.hourly.filter((row) => row.zone_id === zone.zone_id) ?? [];
      return (
        rows.reduce((sum, row) => sum + row.over_count, 0) === 0 &&
        rows.reduce((sum, row) => sum + row.measurement_count, 0) > 0
      );
    });
    expect(zonesWithoutOver.map((zone) => zone.zone_id)).toContain('PZ006');
  });

  it('시간대가 일부 빠진 수거함(B001)이 있다', () => {
    for (const set of mockResultSets) {
      const hours = set.hourly.filter((row) => row.bin_id === 'B001').map((row) => row.hour_start.slice(11, 13));
      expect(hours.length).toBeGreaterThan(0);
      expect(hours.length).toBeLessThan(12);
      expect(hours).not.toContain('02');
    }
  });

  it('담당 구역: mock-user01은 PZ001·PZ002·PZ005, mock-user02는 없음', () => {
    expect(mockZoneAssignmentSeeds[mockUser.user.id]).toEqual(['PZ001', 'PZ002', 'PZ005']);
    expect(mockZoneAssignmentSeeds[mockUserWithoutZones.user.id]).toBeUndefined();
    expect(mockDb.zoneIdsOf(mockUser.user.id)).toEqual(['PZ001', 'PZ002', 'PZ005']);
    expect(mockDb.zoneIdsOf(mockUserWithoutZones.user.id)).toEqual([]);
    expect(mockUserWithoutZones).toMatchObject({
      user: { login_id: 'mock-user02', role: 'user' },
      password: 'mock-user02-pass',
    });
  });
});

describe('대시보드 목 API(R-1·R-2)', () => {
  it('관리자 filters는 전체 구역·두 기간(내림차순)·기본 기간 11-29를 준다', async () => {
    mockDb.signIn(mockSuperAdmin);
    const { status, body } = await get(DASHBOARD_PATHS.admin.filters);
    expect(status).toBe(200);
    expect(body.scope).toBe('all');
    expect((body.zones as unknown[]).length).toBe(15);
    expect((body.periods as { period_start: string }[]).map((period) => period.period_start)).toEqual([
      '2026-11-29 00:00:00',
      '2026-11-28 00:00:00',
    ]);
    expect(body.default_period_start).toBe('2026-11-29 00:00:00');
  });

  it('사용자 filters는 담당 구역만(scope assigned), 담당 구역이 없으면 빈 목록이다', async () => {
    mockDb.signIn(mockUser);
    const user01 = await get(DASHBOARD_PATHS.user.filters);
    expect(user01.body.scope).toBe('assigned');
    expect((user01.body.zones as { zone_id: string }[]).map((zone) => zone.zone_id)).toEqual([
      'PZ001',
      'PZ002',
      'PZ005',
    ]);

    mockDb.signIn(mockUserWithoutZones);
    const user02 = await get(DASHBOARD_PATHS.user.filters);
    expect(user02.body).toMatchObject({ scope: 'assigned', zones: [] });
  });

  it('영역에 맞지 않는 역할은 403, 미인증은 401이다', async () => {
    mockDb.signIn(mockUser);
    expect((await get(DASHBOARD_PATHS.admin.filters)).status).toBe(403);
    mockDb.signIn(mockSuperAdmin);
    expect((await get(DASHBOARD_PATHS.user.filters)).status).toBe(403);
    mockDb.signOut();
    expect((await get(DASHBOARD_PATHS.admin.filters)).status).toBe(401);
  });

  it.each([
    ['날짜만', '2026-11-29'],
    ['T 구분자', '2026-11-29T00:00:00'],
    ['없는 날짜', '2026-02-30 00:00:00'],
    ['문자열이 아님', 20261129],
  ])('period_start 형식 오류(%s)는 400 INVALID_DATETIME field period_start', async (_label, value) => {
    mockDb.signIn(mockSuperAdmin);
    const { status, body } = await post(DASHBOARD_PATHS.admin.summary, {
      period_start: value,
      zone_id: null,
    });
    expect(status).toBe(400);
    expect(body).toMatchObject({ code: 'INVALID_DATETIME', field: 'period_start' });
  });

  it('정시가 아닌 period_start는 400 VALIDATION_ERROR field period_start(summary·bin-hourly)', async () => {
    mockDb.signIn(mockSuperAdmin);
    const summary = await post(DASHBOARD_PATHS.admin.summary, {
      period_start: '2026-11-29 00:30:00',
      zone_id: null,
    });
    expect(summary.status).toBe(400);
    expect(summary.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'period_start' });
    const hourly = await post(DASHBOARD_PATHS.admin.binHourly, {
      period_start: '2026-11-29 00:00:01',
      bin_id: 'B001',
    });
    expect(hourly.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'period_start' });
  });

  it('사용자는 담당 밖 zone_id·bin_id에 400 VALIDATION_ERROR와 field를 받는다', async () => {
    mockDb.signIn(mockUser);
    const zone = await post(DASHBOARD_PATHS.user.summary, {
      period_start: '2026-11-29 00:00:00',
      zone_id: 'PZ003',
    });
    expect(zone.status).toBe(400);
    expect(zone.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'zone_id' });
    const bin = await post(DASHBOARD_PATHS.user.binHourly, {
      period_start: '2026-11-29 00:00:00',
      bin_id: 'B017',
    });
    expect(bin.status).toBe(400);
    expect(bin.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'bin_id' });
    // 담당 구역은 조회된다.
    const ok = await post(DASHBOARD_PATHS.user.summary, {
      period_start: '2026-11-29 00:00:00',
      zone_id: 'PZ005',
    });
    expect(ok.status).toBe(200);
    expect((ok.body.result as { bin_count: number }).bin_count).toBe(8);
  });

  it('반영되지 않은 기간은 result: null이고 기간 종료는 시작 + 12시간이다', async () => {
    mockDb.signIn(mockSuperAdmin);
    const { status, body } = await post(DASHBOARD_PATHS.admin.summary, {
      period_start: '2026-12-31 18:00:00',
      zone_id: null,
    });
    expect(status).toBe(200);
    expect(body).toEqual({
      period_start: '2026-12-31 18:00:00',
      period_end: '2027-01-01 06:00:00',
      result: null,
    });
  });

  it('bin-hourly는 관측이 있는 시간대만 hour_start 순으로 준다', async () => {
    mockDb.signIn(mockSuperAdmin);
    const { body } = await post(DASHBOARD_PATHS.admin.binHourly, {
      period_start: '2026-11-29 00:00:00',
      bin_id: 'B001',
    });
    const points = body.points as { hour_start: string }[];
    expect(points.map((point) => point.hour_start)).toEqual(
      [...points.map((point) => point.hour_start)].sort(),
    );
    expect(points.map((point) => point.hour_start.slice(11, 13))).not.toContain('02');
    expect(body.bin).toMatchObject({ bin_id: 'B001', zone_id: 'PZ001', threshold_pct: 80 });
  });
});
