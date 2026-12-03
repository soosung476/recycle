/**
 * 대시보드 MSW 목 원본 데이터(S3). 개발 서버와 테스트에서만 쓰며 프로덕션 번들에는 들어가지 않는다.
 *
 * - 구역 15개·수거함 120개(구역마다 8개)는 `재활용_수거_우선순위/샘플 CSV/master.csv`를 옮겼다.
 *   이름이 같은 구역 쌍(PZ002·PZ005, PZ004·PZ015)이 있다.
 * - 반영된 결과 묶음은 두 기간(2026-11-28·2026-11-29 00:00~12:00)이며 묶음마다
 *   `bin_latest`(최신 상태)·`bin_hourly`(시간대 집계) 행이 있다(명세 2절 헤더와 같은 항목).
 * - 값은 시드를 고정한 의사 난수 생성기(mulberry32)로 만든다. 같은 코드면 항상 같은 값이다.
 *
 * 반드시 포함하는 경우(테스트가 기대한다):
 * - 기간마다 미확인 수거함(fill_pct·is_over_threshold 빈 값)이 있다.
 * - 2026-11-29에 over_count 합이 0이지만 measurement_count는 0보다 큰 구역(PZ006)이 있다.
 * - 시간대가 일부 빠진 수거함(B001: 02·03·07시 없음)이 있다.
 * - 초과 수거함과 비초과 수거함이 모두 있다.
 */
import type { DashboardZone } from '../api/types';
import { formatKst, parseKst } from '../lib/kst';

export type MockBinType = '종이팩' | '투명페트병';

export interface MockBinMaster {
  bin_id: string;
  bin_name: string;
  zone_id: string;
  zone_name: string;
  bin_type: MockBinType;
  threshold_pct: number;
}

/** bin_latest 행: 기간 종료 시점의 수거함 상태. 미확인이면 fill_pct·is_over_threshold·measured_at이 null이다. */
export interface MockLatestRow {
  period_start: string;
  period_end: string;
  zone_id: string;
  zone_name: string;
  bin_id: string;
  bin_name: string;
  bin_type: MockBinType;
  measured_at: string | null;
  last_collected_at: string | null;
  fill_pct: number | null;
  threshold_pct: number;
  is_over_threshold: 0 | 1 | null;
}

/** bin_hourly 행: 구역 내 수거함·시간대 1개. 관측이 없는 시간대는 행이 없다. */
export interface MockHourlyRow {
  period_start: string;
  period_end: string;
  zone_id: string;
  zone_name: string;
  bin_id: string;
  bin_name: string;
  hour_start: string;
  measurement_count: number;
  over_count: number;
  avg_fill_pct: number;
}

export interface MockResultFile {
  result_type: 'bin_latest' | 'bin_hourly';
  file_name: string;
  uploaded_at: string;
}

/** 반영된 결과 묶음 하나(같은 기간의 최신 상태·시간대 집계) */
export interface MockResultSet {
  period_start: string;
  period_end: string;
  uploaded_at: string;
  files: MockResultFile[];
  latest: MockLatestRow[];
  hourly: MockHourlyRow[];
}

export const MOCK_PERIOD_HOURS = 12;
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

export const mockZones: readonly DashboardZone[] = [
  { zone_id: 'PZ001', zone_name: '금촌2동 행정복지센터' },
  { zone_id: 'PZ002', zone_name: '운정1동 행정복지센터' },
  { zone_id: 'PZ003', zone_name: '문산 행정복지센터' },
  { zone_id: 'PZ004', zone_name: '월롱면 행정복지센터' },
  { zone_id: 'PZ005', zone_name: '운정1동 행정복지센터' },
  { zone_id: 'PZ006', zone_name: '중앙도서관' },
  { zone_id: 'PZ007', zone_name: '운정3동 행정복지센터' },
  { zone_id: 'PZ008', zone_name: '금촌3동 행정복지센터' },
  { zone_id: 'PZ009', zone_name: '산내마을 9단지(908동 분리수거장)' },
  { zone_id: 'PZ010', zone_name: '산내마을 9단지(912동 분리수거장)' },
  { zone_id: 'PZ011', zone_name: '파주시 자원봉사센터' },
  { zone_id: 'PZ012', zone_name: '파주중앙도서관' },
  { zone_id: 'PZ013', zone_name: '운정5동행정복지센터' },
  { zone_id: 'PZ014', zone_name: '파주읍행정복지센터' },
  { zone_id: 'PZ015', zone_name: '월롱면 행정복지센터' },
];

/** master.csv의 경보 기준(B001~B120 순서) */
const MASTER_THRESHOLDS = [
  80, 80, 80, 90, 85, 90, 80, 75, 80, 75, 85, 80, 75, 75, 80, 75, 80, 75, 90, 80, 90, 90, 75, 75,
  85, 80, 90, 90, 90, 75, 90, 80, 75, 75, 75, 80, 90, 90, 85, 85, 75, 90, 90, 80, 75, 85, 85, 75,
  75, 90, 90, 75, 85, 75, 80, 90, 85, 80, 75, 85, 90, 85, 75, 85, 80, 90, 80, 85, 85, 85, 75, 90,
  90, 75, 90, 90, 90, 90, 75, 75, 75, 90, 75, 90, 90, 75, 90, 80, 85, 85, 75, 90, 75, 75, 80, 90,
  90, 75, 80, 90, 80, 90, 75, 75, 90, 80, 90, 75, 80, 85, 80, 90, 85, 80, 85, 85, 90, 75, 80, 85,
] as const;

/**
 * master.csv의 120개 수거함은 모두 '종이팩'이다. 유형 표시를 확인할 수 있도록 목에서는
 * B081부터 가상 유형 '투명페트병'을 둔다(원본 자료와 다르다).
 */
const FIRST_PET_BIN_INDEX = 80;
const BINS_PER_ZONE = 8;

export const mockBins: readonly MockBinMaster[] = mockZones.flatMap((zone, zoneIndex) =>
  Array.from({ length: BINS_PER_ZONE }, (_unused, slot) => {
    const index = zoneIndex * BINS_PER_ZONE + slot;
    return {
      bin_id: `B${String(index + 1).padStart(3, '0')}`,
      bin_name: `${zone.zone_name} 실습 ${slot + 1}호`,
      zone_id: zone.zone_id,
      zone_name: zone.zone_name,
      bin_type: index >= FIRST_PET_BIN_INDEX ? '투명페트병' : '종이팩',
      threshold_pct: MASTER_THRESHOLDS[index],
    } satisfies MockBinMaster;
  }),
);

/** 시드 고정 의사 난수(mulberry32). 0 이상 1 미만 */
function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const round2 = (value: number) => Math.round(value * 100) / 100;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

interface PeriodSpec {
  periodStart: string;
  uploadedAt: string;
  seed: number;
  /** 최신 상태가 미확인인 수거함 */
  unknownBins: readonly string[];
  /** 시간대 집계의 over_count를 모두 0으로 두는 구역(관측은 있음) */
  noOverZones: readonly string[];
}

/** 시간대 일부가 빠진 수거함과 빠진 시각(기간 시작 기준 시) */
const HOUR_GAPS: Readonly<Record<string, readonly number[]>> = {
  B001: [2, 3, 7],
};

function hourlyRowsFor(
  bin: MockBinMaster,
  base: Pick<MockHourlyRow, 'period_start' | 'period_end'>,
  startMs: number,
  random: () => number,
  noOver: boolean,
): MockHourlyRow[] {
  const rows: MockHourlyRow[] = [];
  const gaps = HOUR_GAPS[bin.bin_id];
  // 시작 적재율과 시간당 증가 폭: 일부 수거함은 기간 중 경보 기준을 넘는다.
  const start = random() * 70;
  const slope = random() * 6;
  for (let hour = 0; hour < MOCK_PERIOD_HOURS; hour += 1) {
    const observed = gaps ? !gaps.includes(hour) : random() < 0.8;
    if (!observed) continue;
    const measurementCount = 1 + Math.floor(random() * 4);
    let avg = clamp(start + slope * hour + (random() - 0.5) * 8, 0, 100);
    if (noOver) avg = Math.min(avg, bin.threshold_pct - 12);
    let overCount = 0;
    if (!noOver && avg > bin.threshold_pct) {
      overCount = 1 + Math.floor(random() * measurementCount);
    } else if (!noOver && avg > bin.threshold_pct - 8) {
      overCount = random() < 0.4 ? 1 : 0;
    }
    rows.push({
      ...base,
      zone_id: bin.zone_id,
      zone_name: bin.zone_name,
      bin_id: bin.bin_id,
      bin_name: bin.bin_name,
      hour_start: formatKst(startMs + hour * HOUR_MS),
      measurement_count: measurementCount,
      over_count: Math.min(overCount, measurementCount),
      avg_fill_pct: round2(Math.max(avg, 0)),
    });
  }
  return rows;
}

function buildResultSet(spec: PeriodSpec): MockResultSet {
  const startMs = parseKst(spec.periodStart);
  if (startMs === null) throw new Error(`잘못된 목 기간입니다: ${spec.periodStart}`);
  const endMs = startMs + MOCK_PERIOD_HOURS * HOUR_MS;
  const period = { period_start: spec.periodStart, period_end: formatKst(endMs) };
  const random = createRandom(spec.seed);
  const latest: MockLatestRow[] = [];
  const hourly: MockHourlyRow[] = [];

  for (const bin of mockBins) {
    const noOver = spec.noOverZones.includes(bin.zone_id);
    const unknown = spec.unknownBins.includes(bin.bin_id);
    // 기간 종료 전 마지막 측정(분 단위)과 그보다 이른 마지막 수거
    const measuredMs = endMs - (1 + Math.floor(random() * 90)) * MINUTE_MS;
    const collectedMs = startMs - (1 + Math.floor(random() * 72)) * HOUR_MS;
    const hasCollection = random() < 0.7;
    let fill = round2(random() < 0.25 ? 70 + random() * 30 : random() * 85);
    if (noOver) fill = Math.min(fill, bin.threshold_pct - 5);

    latest.push({
      ...period,
      zone_id: bin.zone_id,
      zone_name: bin.zone_name,
      bin_id: bin.bin_id,
      bin_name: bin.bin_name,
      bin_type: bin.bin_type,
      // 미확인: 마지막 수거 이후 측정이 없다.
      measured_at: unknown ? null : formatKst(measuredMs),
      last_collected_at: unknown
        ? formatKst(endMs - 20 * MINUTE_MS)
        : hasCollection
          ? formatKst(collectedMs)
          : null,
      fill_pct: unknown ? null : fill,
      threshold_pct: bin.threshold_pct,
      is_over_threshold: unknown ? null : fill > bin.threshold_pct ? 1 : 0,
    });
    hourly.push(...hourlyRowsFor(bin, period, startMs, random, noOver));
  }

  return {
    ...period,
    uploaded_at: spec.uploadedAt,
    files: [
      { result_type: 'bin_latest', file_name: 'bin_latest.xlsx', uploaded_at: spec.uploadedAt },
      { result_type: 'bin_hourly', file_name: 'bin_hourly.xlsx', uploaded_at: spec.uploadedAt },
    ],
    latest,
    hourly,
  };
}

/** 반영된 결과 묶음(반영 순서). 나중에 반영한 2026-11-29가 기본 기간이다(R3). */
export const mockResultSets: readonly MockResultSet[] = [
  buildResultSet({
    periodStart: '2026-11-28 00:00:00',
    uploadedAt: '2026-11-30 09:00:00',
    seed: 20261128,
    unknownBins: ['B035', 'B050'],
    noOverZones: [],
  }),
  buildResultSet({
    periodStart: '2026-11-29 00:00:00',
    uploadedAt: '2026-11-30 09:30:00',
    seed: 20261129,
    unknownBins: ['B003', 'B090'],
    noOverZones: ['PZ006'],
  }),
];

/**
 * 사용자 계정(id)별 담당 구역. 목록에 없는 사용자는 담당 구역이 없다.
 * 관리자 역할은 담당 구역과 무관하게 전체를 본다.
 */
export const mockZoneAssignments: Readonly<Record<string, readonly string[]>> = {
  'mock-user-0002': ['PZ001', 'PZ002', 'PZ005'],
};
