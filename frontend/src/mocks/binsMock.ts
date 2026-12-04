/**
 * 수거함 목록·상세·점검 요청 목 서버(S4). S3 목 원본 행(dashboardData.ts의 bin_latest·bin_hourly)을 그대로 쓰고,
 * 담당 구역 범위·탭·정렬·건수·페이지 보정은 계약대로 여기서 계산한다. 점검 요청은 메모리 상태(db.ts)다.
 * - 사용자는 담당 구역, 관리자는 전체 구역만 본다(K6).
 * - 담당 밖이거나 없는 수거함은 등록에서 400 VALIDATION_ERROR(field bin_id), 상세에서 404 BIN_NOT_FOUND로
 *   존재 여부를 드러내지 않는다.
 *
 * 테스트는 이 계산 함수를 그대로 쓰지 않고 원본 행에서 기대값을 따로 계산한다.
 */
import type {
  BinDetail,
  BinFilters,
  BinListCounts,
  BinListResponse,
  BinListTab,
  BinPageSize,
  BinRow,
  BinSort,
  BinSortKey,
  BinStatusFilter,
  InspectionRequest,
  MenuNode,
} from '../api/types';
import { BIN_PAGE_SIZES, checkInspectionReason, checkKeyword } from '../features/bins/binValidation';
import { mockBins, type MockLatestRow } from './dashboardData';
import {
  badRequest,
  checkPeriodStart,
  dashboardFiltersFor,
  field,
  periodEndOf,
  resultSetOf,
  scopeZonesFor,
  type MockDashboardOutcome,
} from './dashboardMock';
import { mockDb } from './db';
import type { MockAccount } from './fixtures';
import type { MockInspectionRequest } from './inspectionData';

export type MockBinsArea = 'user' | 'admin';

const ZONE_OUT_OF_SCOPE_MESSAGE = '조회할 수 없는 구역입니다.';
const BIN_TYPE_INVALID_MESSAGE = '조회할 수 없는 수거함 유형입니다.';
const BIN_OUT_OF_SCOPE_MESSAGE = '조회할 수 없는 수거함입니다.';
const INVALID_VALUE_MESSAGE = '올바른 값을 입력하세요.';
const SORT_NOT_ALLOWED_MESSAGE = '이 목록에서 쓸 수 없는 정렬입니다.';

export const BIN_NOT_FOUND = { code: 'BIN_NOT_FOUND', message: '수거함을 찾을 수 없습니다.' } as const;
export const INSPECTION_REQUEST_OPEN = {
  code: 'INSPECTION_REQUEST_OPEN',
  message: '이 수거함에는 처리 중인 점검 요청이 있습니다.',
} as const;

const TABS: readonly BinListTab[] = ['recommended', 'all', 'unknown'];
const STATUSES: readonly BinStatusFilter[] = ['over', 'normal'];
const SORT_KEYS: readonly BinSortKey[] = [
  'bin_id',
  'bin_name',
  'zone',
  'fill_pct',
  'excess_pct',
  'measured_at',
  'last_collected_at',
];
/** 미확인 탭은 값이 없는 열(적재율·초과 폭·측정 시각)로 정렬하지 않는다. */
const MAX_PAGE = 100_000;
const UNKNOWN_SORT_KEYS: readonly BinSortKey[] = ['bin_id', 'bin_name', 'zone', 'last_collected_at'];

/** 수거함 메뉴 경로(영역별). 이 메뉴의 실행권으로 API 접근을 판정한다. */
const BINS_MENU_PATH: Record<MockBinsArea, string> = { user: '/bins', admin: '/admin/bins' };

/** 메뉴 트리에서 경로가 같은 메뉴의 실행권. 메뉴가 없으면 null */
function menuActions(menus: readonly MenuNode[], path: string): MenuNode['actions'] | null {
  for (const menu of menus) {
    if (menu.path === path) return menu.actions;
    const child = menuActions(menu.children, path);
    if (child) return child;
  }
  return null;
}

/** 계정 역할의 현재 메뉴에서 수거함 메뉴의 실행권에 action이 있는지 */
export function hasBinsAction(account: MockAccount, area: MockBinsArea, action: 'read' | 'create'): boolean {
  const actions = menuActions(mockDb.menusFor(account.user.role), BINS_MENU_PATH[area]);
  return actions?.includes(action) ?? false;
}

function scopeZoneIdsOf(account: MockAccount): Set<string> {
  return new Set(scopeZonesFor(account).map((zone) => zone.zone_id));
}

/** 조회 범위 master의 수거함 유형(가나다순) */
function scopeBinTypesOf(account: MockAccount): string[] {
  const zoneIds = scopeZoneIdsOf(account);
  const types = new Set(mockBins.filter((bin) => zoneIds.has(bin.zone_id)).map((bin) => bin.bin_type));
  return [...types].sort((a, b) => a.localeCompare(b, 'ko'));
}

function openRequestBinIds(): Set<string> {
  return new Set(
    mockDb
      .inspectionRequests()
      .filter((request) => request.status === 'received' || request.status === 'reviewing')
      .map((request) => request.bin_id),
  );
}

const round2 = (value: number) => Math.round(value * 100) / 100;

function toBinRow(row: MockLatestRow, openBins: ReadonlySet<string>): BinRow {
  return {
    bin_id: row.bin_id,
    bin_name: row.bin_name,
    zone_id: row.zone_id,
    zone_name: row.zone_name,
    bin_type: row.bin_type,
    fill_pct: row.fill_pct,
    threshold_pct: row.threshold_pct,
    excess_pct: row.fill_pct === null ? null : round2(row.fill_pct - row.threshold_pct),
    is_over_threshold: row.is_over_threshold,
    measured_at: row.measured_at,
    last_collected_at: row.last_collected_at,
    has_open_request: openBins.has(row.bin_id),
  };
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

type SortValue = string | number | null;

const SORT_VALUE: Record<BinSortKey, (row: BinRow) => SortValue> = {
  bin_id: (row) => row.bin_id,
  bin_name: (row) => row.bin_name,
  /** 구역 이름 → 구역 ID 순(백엔드 ⑦-2). \u0000은 어떤 글자보다 앞이라 이름 비교가 먼저 끝난다 */
  zone: (row) => `${row.zone_name}\u0000${row.zone_id}`,
  fill_pct: (row) => row.fill_pct,
  excess_pct: (row) => row.excess_pct,
  measured_at: (row) => row.measured_at,
  last_collected_at: (row) => row.last_collected_at,
};

/** 값 비교. null은 방향과 관계없이 뒤에 둔다. 같으면 0 */
function compareValues(a: SortValue, b: SortValue, direction: 'asc' | 'desc'): number {
  if (a === null || b === null) {
    if (a === b) return 0;
    return a === null ? 1 : -1;
  }
  const base = typeof a === 'number' && typeof b === 'number' ? a - b : compareText(String(a), String(b));
  return direction === 'asc' ? base : -base;
}

const byBinId = (a: BinRow, b: BinRow) => compareText(a.bin_id, b.bin_id);

/**
 * 탭별 정렬.
 * - recommended: 초과 폭 내림차순 → 적재율 내림차순 → bin_id 오름차순(R1, sort 무시)
 * - all·unknown: sort 기준(null이면 bin_id 오름차순). null 값은 방향과 관계없이 뒤, 동점은 bin_id 오름차순
 */
export function sortBinRows(rows: readonly BinRow[], tab: BinListTab, sort: BinSort | null): BinRow[] {
  if (tab === 'recommended') {
    return [...rows].sort(
      (a, b) =>
        compareValues(a.excess_pct, b.excess_pct, 'desc') ||
        compareValues(a.fill_pct, b.fill_pct, 'desc') ||
        byBinId(a, b),
    );
  }
  if (!sort) return [...rows].sort(byBinId);
  const value = SORT_VALUE[sort.key];
  return [...rows].sort((a, b) => compareValues(value(a), value(b), sort.direction) || byBinId(a, b));
}

/** 탭별 건수(탭·상태 필터·정렬·페이지를 뺀 조건의 행 기준) */
export function countBinTabs(rows: readonly Pick<BinRow, 'is_over_threshold'>[]): BinListCounts {
  return {
    recommended: rows.filter((row) => row.is_over_threshold === 1).length,
    all: rows.filter((row) => row.is_over_threshold !== null).length,
    unknown: rows.filter((row) => row.is_over_threshold === null).length,
  };
}

function rowsOfTab(rows: readonly BinRow[], tab: BinListTab, status: BinStatusFilter | null): BinRow[] {
  switch (tab) {
    case 'recommended':
      return rows.filter((row) => row.is_over_threshold === 1);
    case 'unknown':
      return rows.filter((row) => row.is_over_threshold === null);
    case 'all':
      return rows.filter((row) => {
        if (row.is_over_threshold === null) return false;
        if (status === 'over') return row.is_over_threshold === 1;
        if (status === 'normal') return row.is_over_threshold === 0;
        return true;
      });
  }
}

/** 마지막 쪽을 넘으면 마지막 쪽으로, total 0이면 1로 보정한다. */
export function correctedPage(page: number, total: number, pageSize: number): number {
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  return Math.min(page, lastPage);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseSort(value: unknown): BinSort | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const { key, direction } = value;
  if (!SORT_KEYS.includes(key as BinSortKey)) return undefined;
  if (direction !== 'asc' && direction !== 'desc') return undefined;
  return { key: key as BinSortKey, direction };
}

/** GET .../bins/filters: 대시보드 filters + 조회 범위의 수거함 유형 */
export function binFiltersFor(account: MockAccount): BinFilters {
  return { ...dashboardFiltersFor(account), bin_types: scopeBinTypesOf(account) };
}

/** POST .../bins/list */
export function binListFor(account: MockAccount, body: unknown): MockDashboardOutcome<BinListResponse> {
  const periodCheck = checkPeriodStart(field(body, 'period_start'));
  if (!periodCheck.ok) return periodCheck;
  const periodStart = periodCheck.data;

  const scopeZoneIds = scopeZoneIdsOf(account);
  const zoneId = field(body, 'zone_id');
  if (zoneId !== null && (typeof zoneId !== 'string' || !scopeZoneIds.has(zoneId))) {
    return badRequest('VALIDATION_ERROR', ZONE_OUT_OF_SCOPE_MESSAGE, 'zone_id');
  }
  const binType = field(body, 'bin_type');
  if (binType !== null && (typeof binType !== 'string' || !scopeBinTypesOf(account).includes(binType))) {
    return badRequest('VALIDATION_ERROR', BIN_TYPE_INVALID_MESSAGE, 'bin_type');
  }
  const tab = field(body, 'tab');
  if (!TABS.includes(tab as BinListTab)) {
    return badRequest('VALIDATION_ERROR', INVALID_VALUE_MESSAGE, 'tab');
  }
  const listTab = tab as BinListTab;
  // all 탭이 아니면 status는 무시한다(백엔드 ⑦-2)
  const status = listTab === 'all' ? field(body, 'status') : null;
  if (status !== null && !STATUSES.includes(status as BinStatusFilter)) {
    return badRequest('VALIDATION_ERROR', INVALID_VALUE_MESSAGE, 'status');
  }
  const rawKeyword = field(body, 'keyword');
  if (typeof rawKeyword !== 'string') {
    return badRequest('VALIDATION_ERROR', INVALID_VALUE_MESSAGE, 'keyword');
  }
  const keywordCheck = checkKeyword(rawKeyword);
  if (!keywordCheck.ok) return badRequest('VALIDATION_ERROR', keywordCheck.error, 'keyword');
  const sort = parseSort(field(body, 'sort'));
  if (sort === undefined) return badRequest('VALIDATION_ERROR', INVALID_VALUE_MESSAGE, 'sort');
  if (listTab === 'unknown' && sort && !UNKNOWN_SORT_KEYS.includes(sort.key)) {
    return badRequest('VALIDATION_ERROR', SORT_NOT_ALLOWED_MESSAGE, 'sort');
  }
  const page = field(body, 'page');
  // 상한은 백엔드 MAX_PAGE(100000). 그 아래에서 마지막 쪽을 넘으면 마지막 쪽으로 보정한다
  if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > MAX_PAGE) {
    return badRequest('VALIDATION_ERROR', INVALID_VALUE_MESSAGE, 'page');
  }
  const pageSize = field(body, 'size');
  if (!BIN_PAGE_SIZES.includes(pageSize as BinPageSize)) {
    return badRequest('VALIDATION_ERROR', INVALID_VALUE_MESSAGE, 'size');
  }
  const size = pageSize as BinPageSize;

  const period = { period_start: periodStart, period_end: periodEndOf(periodStart) };
  const set = resultSetOf(periodStart);
  const conditionRows = (set?.latest ?? []).filter(
    (row) =>
      (zoneId === null ? scopeZoneIds.has(row.zone_id) : row.zone_id === zoneId) &&
      (binType === null || row.bin_type === binType),
  );
  if (!set || conditionRows.length === 0) return { ok: true, data: { ...period, result: null } };

  const keyword = keywordCheck.value.toLowerCase();
  const openBins = openRequestBinIds();
  const rows = conditionRows
    .filter(
      (row) =>
        keyword === '' ||
        row.bin_id.toLowerCase().includes(keyword) ||
        row.bin_name.toLowerCase().includes(keyword),
    )
    .map((row) => toBinRow(row, openBins));
  const tabRows = sortBinRows(
    rowsOfTab(rows, listTab, listTab === 'all' ? (status as BinStatusFilter | null) : null),
    listTab,
    listTab === 'recommended' ? null : sort,
  );
  const total = tabRows.length;
  const currentPage = correctedPage(page, total, size);
  const start = (currentPage - 1) * size;

  return {
    ok: true,
    data: {
      ...period,
      result: {
        files: set.files.map((file) => ({ ...file })),
        counts: countBinTabs(rows),
        total,
        page: currentPage,
        size,
        items: tabRows.slice(start, start + size),
      },
    },
  };
}

function toInspectionRequest(request: MockInspectionRequest): InspectionRequest {
  return {
    request_id: request.request_id,
    bin_id: request.bin_id,
    reason: request.reason,
    status: request.status,
    result: request.result,
    result_reason: request.result_reason,
    created_at: request.created_at,
    processed_at: request.processed_at,
  };
}

/** 최신순(등록 시각 내림차순, 같으면 나중에 등록한 것 먼저) */
function newestFirst(a: MockInspectionRequest, b: MockInspectionRequest): number {
  return compareText(b.created_at, a.created_at) || compareText(b.request_id, a.request_id);
}

/** 조회 범위 안의 수거함 master. 없거나 담당 밖이면 null */
function scopeBinOf(account: MockAccount, binId: unknown) {
  const master = mockBins.find((bin) => bin.bin_id === binId);
  if (!master || !scopeZoneIdsOf(account).has(master.zone_id)) return null;
  return master;
}

/** POST .../bins/detail */
export function binDetailFor(
  account: MockAccount,
  area: MockBinsArea,
  body: unknown,
): MockDashboardOutcome<BinDetail> {
  const periodCheck = checkPeriodStart(field(body, 'period_start'));
  if (!periodCheck.ok) return periodCheck;
  const periodStart = periodCheck.data;
  const master = scopeBinOf(account, field(body, 'bin_id'));
  if (!master) return { ok: false, status: 404, body: { ...BIN_NOT_FOUND } };

  const set = resultSetOf(periodStart);
  const latestRow = set?.latest.find((row) => row.bin_id === master.bin_id) ?? null;
  const requests = mockDb.inspectionRequests().filter((request) => request.bin_id === master.bin_id);
  const points = (set?.hourly ?? [])
    .filter((row) => row.bin_id === master.bin_id)
    .sort((a, b) => compareText(a.hour_start, b.hour_start))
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
        bin_type: master.bin_type,
        threshold_pct: master.threshold_pct,
      },
      latest: latestRow
        ? {
            fill_pct: latestRow.fill_pct,
            excess_pct:
              latestRow.fill_pct === null ? null : round2(latestRow.fill_pct - latestRow.threshold_pct),
            is_over_threshold: latestRow.is_over_threshold,
            measured_at: latestRow.measured_at,
            last_collected_at: latestRow.last_collected_at,
          }
        : null,
      files: set ? set.files.map((file) => ({ ...file })) : [],
      points,
      inspection: {
        has_open_request: requests.some(
          (request) => request.status === 'received' || request.status === 'reviewing',
        ),
        my_requests:
          area === 'user'
            ? requests
                .filter((request) => request.owner_id === account.user.id)
                .sort(newestFirst)
                .map(toInspectionRequest)
            : [],
      },
    },
  };
}

/** POST /api/v1/bins/inspection-requests(사용자, bins create) → 201 */
export function createInspectionFor(
  account: MockAccount,
  body: unknown,
): MockDashboardOutcome<InspectionRequest> {
  const master = scopeBinOf(account, field(body, 'bin_id'));
  if (!master) return badRequest('VALIDATION_ERROR', BIN_OUT_OF_SCOPE_MESSAGE, 'bin_id');
  const rawReason = field(body, 'reason');
  const reasonCheck = checkInspectionReason(typeof rawReason === 'string' ? rawReason : '');
  if (!reasonCheck.ok) return badRequest('VALIDATION_ERROR', reasonCheck.error, 'reason');
  if (openRequestBinIds().has(master.bin_id)) {
    return { ok: false, status: 409, body: { ...INSPECTION_REQUEST_OPEN } };
  }
  const created = mockDb.createInspectionRequest(account.user.id, master.bin_id, reasonCheck.value);
  return { ok: true, data: toInspectionRequest(created) };
}
