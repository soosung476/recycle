/**
 * 대시보드 목 서버의 조회·집계(S3). 계약 정의대로 원본 행(dashboardData.ts)에서 계산한다.
 * - 관리자 역할은 전체 구역, 사용자는 담당 구역만 집계한다(K6).
 * - 조회 조건은 POST 본문으로 받는다(F3). 형식 오류는 400 INVALID_DATETIME, 정시가 아니거나
 *   범위 밖 구역·수거함은 400 VALIDATION_ERROR와 field를 준다.
 *
 * 테스트는 이 집계 함수를 그대로 쓰지 않고 원본 행에서 기대값을 따로 계산한다.
 */
import {
  isAdminRole,
  type ApiErrorBody,
  type DashboardBin,
  type DashboardBinHourly,
  type DashboardFilters,
  type DashboardSummary,
  type DashboardZone,
  type DashboardZoneSummary,
} from '../api/types';
import { formatKst, parseKst } from '../lib/kst';
import {
  MOCK_PERIOD_HOURS,
  mockBins,
  mockResultSets,
  mockZones,
  type MockHourlyRow,
  type MockLatestRow,
  type MockResultSet,
} from './dashboardData';
import { mockDb } from './db';
import type { MockAccount } from './fixtures';

export type MockDashboardOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; body: ApiErrorBody };

const HOUR_MS = 60 * 60 * 1000;

const INVALID_DATETIME_MESSAGE = 'YYYY-MM-DD HH:mm:ss 형식으로 입력하세요.';
const NOT_ON_THE_HOUR_MESSAGE = '기간 시작 시각은 정시(00분 00초)로 입력하세요.';
const ZONE_OUT_OF_SCOPE_MESSAGE = '조회할 수 없는 구역입니다.';
const BIN_OUT_OF_SCOPE_MESSAGE = '조회할 수 없는 수거함입니다.';

export function badRequest<T>(code: string, message: string, field: string): MockDashboardOutcome<T> {
  return { ok: false, status: 400, body: { code, message, field } };
}

/** 계정이 조회할 수 있는 구역(zone_id 순). 사용자는 목 서버의 현재 담당 구역 배정을 읽는다(K6). */
export function scopeZonesFor(account: MockAccount): DashboardZone[] {
  if (isAdminRole(account.user.role)) return [...mockZones];
  const assigned = new Set(mockDb.zoneIdsOf(account.user.id));
  return mockZones.filter((zone) => assigned.has(zone.zone_id));
}

export function field(body: unknown, key: string): unknown {
  if (typeof body !== 'object' || body === null) return undefined;
  return (body as Record<string, unknown>)[key];
}

/** period_start 검사: 형식·달력 날짜가 틀리면 INVALID_DATETIME, 정시가 아니면 VALIDATION_ERROR */
export function checkPeriodStart(value: unknown): MockDashboardOutcome<string> {
  if (typeof value !== 'string' || parseKst(value) === null) {
    return badRequest('INVALID_DATETIME', INVALID_DATETIME_MESSAGE, 'period_start');
  }
  if (!value.endsWith(':00:00')) {
    return badRequest('VALIDATION_ERROR', NOT_ON_THE_HOUR_MESSAGE, 'period_start');
  }
  return { ok: true, data: value };
}

export function periodEndOf(periodStart: string): string {
  return formatKst((parseKst(periodStart) ?? 0) + MOCK_PERIOD_HOURS * HOUR_MS);
}

export function resultSetOf(periodStart: string): MockResultSet | undefined {
  return mockResultSets.find((set) => set.period_start === periodStart);
}

function ratePct(overCount: number, measurementCount: number): number | null {
  return measurementCount === 0 ? null : (overCount / measurementCount) * 100;
}

function aggregate(latest: readonly MockLatestRow[], hourly: readonly MockHourlyRow[]) {
  const measurementCount = hourly.reduce((sum, row) => sum + row.measurement_count, 0);
  const overCount = hourly.reduce((sum, row) => sum + row.over_count, 0);
  return {
    bin_count: latest.length,
    over_bin_count: latest.filter((row) => row.is_over_threshold === 1).length,
    unknown_bin_count: latest.filter((row) => row.is_over_threshold === null).length,
    measurement_count: measurementCount,
    over_count: overCount,
    over_rate_pct: ratePct(overCount, measurementCount),
  };
}

const byZoneThenBin = (a: MockLatestRow, b: MockLatestRow) =>
  a.zone_id.localeCompare(b.zone_id) || a.bin_id.localeCompare(b.bin_id);

/** GET .../dashboard/filters */
export function dashboardFiltersFor(account: MockAccount): DashboardFilters {
  const periods = [...mockResultSets]
    .sort((a, b) => b.period_start.localeCompare(a.period_start))
    .map(({ period_start, period_end, uploaded_at }) => ({ period_start, period_end, uploaded_at }));
  // 가장 최근에 반영한(업로드 시각이 가장 늦은) 묶음의 기간(R3)
  const latestUpload = [...mockResultSets].sort((a, b) =>
    b.uploaded_at.localeCompare(a.uploaded_at),
  )[0];
  return {
    scope: isAdminRole(account.user.role) ? 'all' : 'assigned',
    zones: scopeZonesFor(account),
    periods,
    default_period_start: latestUpload?.period_start ?? null,
  };
}

/** POST .../dashboard/summary */
export function dashboardSummaryFor(
  account: MockAccount,
  body: unknown,
): MockDashboardOutcome<DashboardSummary> {
  const periodCheck = checkPeriodStart(field(body, 'period_start'));
  if (!periodCheck.ok) return periodCheck;
  const periodStart = periodCheck.data;

  const scopeZoneIds = new Set(scopeZonesFor(account).map((zone) => zone.zone_id));
  const zoneId = field(body, 'zone_id');
  if (zoneId !== null && (typeof zoneId !== 'string' || !scopeZoneIds.has(zoneId))) {
    return badRequest('VALIDATION_ERROR', ZONE_OUT_OF_SCOPE_MESSAGE, 'zone_id');
  }
  const inCondition = (row: { zone_id: string }) =>
    zoneId === null ? scopeZoneIds.has(row.zone_id) : row.zone_id === zoneId;

  const period = { period_start: periodStart, period_end: periodEndOf(periodStart) };
  const set = resultSetOf(periodStart);
  const latest = (set?.latest ?? []).filter(inCondition).sort(byZoneThenBin);
  if (!set || latest.length === 0) return { ok: true, data: { ...period, result: null } };
  const hourly = set.hourly.filter(inCondition);

  const zoneIds = [...new Set(latest.map((row) => row.zone_id))].sort();
  const zones: DashboardZoneSummary[] = zoneIds.map((id) => {
    const zoneLatest = latest.filter((row) => row.zone_id === id);
    return {
      zone_id: id,
      zone_name: zoneLatest[0].zone_name,
      ...aggregate(
        zoneLatest,
        hourly.filter((row) => row.zone_id === id),
      ),
    };
  });
  const bins: DashboardBin[] = latest.map((row) => ({
    bin_id: row.bin_id,
    bin_name: row.bin_name,
    zone_id: row.zone_id,
    zone_name: row.zone_name,
    threshold_pct: row.threshold_pct,
  }));

  return {
    ok: true,
    data: {
      ...period,
      result: {
        files: set.files.map((file) => ({ ...file })),
        ...aggregate(latest, hourly),
        zones,
        bins,
      },
    },
  };
}

/** POST .../dashboard/bin-hourly */
export function dashboardBinHourlyFor(
  account: MockAccount,
  body: unknown,
): MockDashboardOutcome<DashboardBinHourly> {
  const periodCheck = checkPeriodStart(field(body, 'period_start'));
  if (!periodCheck.ok) return periodCheck;
  const periodStart = periodCheck.data;

  const scopeZoneIds = new Set(scopeZonesFor(account).map((zone) => zone.zone_id));
  const binId = field(body, 'bin_id');
  const master = mockBins.find((bin) => bin.bin_id === binId);
  if (!master || !scopeZoneIds.has(master.zone_id)) {
    return badRequest('VALIDATION_ERROR', BIN_OUT_OF_SCOPE_MESSAGE, 'bin_id');
  }

  const points = (resultSetOf(periodStart)?.hourly ?? [])
    .filter((row) => row.bin_id === master.bin_id)
    .sort((a, b) => a.hour_start.localeCompare(b.hour_start))
    .map(({ hour_start, measurement_count, over_count, avg_fill_pct }) => ({
      hour_start,
      measurement_count,
      over_count,
      avg_fill_pct,
    }));

  return {
    ok: true,
    data: {
      period_start: periodStart,
      period_end: periodEndOf(periodStart),
      bin: {
        bin_id: master.bin_id,
        bin_name: master.bin_name,
        zone_id: master.zone_id,
        zone_name: master.zone_name,
        threshold_pct: master.threshold_pct,
      },
      points,
    },
  };
}
