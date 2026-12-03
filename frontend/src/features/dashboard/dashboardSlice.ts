import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { DashboardPeriod } from '../../api/types';
import type { Area } from '../../routes/paths';
import { sessionCleared } from '../auth/authSlice';

/**
 * 적용된 대시보드 조회 조건(R-7). 영역(user·admin)마다 따로 보관하고 URL에는 담지 않는다(F3).
 * 다른 화면에 갔다 와도 유지하고, 세션이 끝나면(sessionCleared) 비워 다른 계정이 이전 조건을 보지 않게 한다.
 */
export interface DashboardConditions {
  /** 기간 시작(KST `YYYY-MM-DD HH:00:00`) */
  periodStart: string;
  /** null이면 조회 범위 전체 구역 */
  zoneId: string | null;
  /** 차트 2에서 고른 수거함. null이면 목록의 첫 수거함 */
  binId: string | null;
  /** 비교 기간 시작. null이면 비교할 기간이 없다(사용자가 고르게 안내) */
  comparePeriodStart: string | null;
}

export type DashboardState = Record<Area, DashboardConditions | null>;

export const initialDashboardState: DashboardState = { user: null, admin: null };

/** 반영된 기간(period_start 내림차순) 중 기준 기간이 아닌 가장 최근 기간. 없으면 null */
export function defaultComparePeriodStart(
  periods: readonly Pick<DashboardPeriod, 'period_start'>[],
  periodStart: string,
): string | null {
  const candidates = periods
    .map((period) => period.period_start)
    .filter((start) => start !== periodStart)
    .sort((a, b) => b.localeCompare(a));
  return candidates[0] ?? null;
}

interface AreaPayload {
  area: Area;
}

const dashboardSlice = createSlice({
  name: 'dashboard',
  initialState: initialDashboardState,
  reducers: {
    /** 처음 열 때 기본 조건(가장 최근 반영 기간, 전체 구역)을 한 번만 채운다. 이미 있으면 그대로 둔다. */
    conditionsInitialized(
      state,
      action: PayloadAction<AreaPayload & { periodStart: string; comparePeriodStart: string | null }>,
    ) {
      const { area, periodStart, comparePeriodStart } = action.payload;
      if (state[area]) return;
      state[area] = { periodStart, zoneId: null, binId: null, comparePeriodStart };
    },
    /**
     * '조회'로 기간·구역을 적용한다. 선택 수거함은 남겨 두고(새 목록에 없으면 화면이 첫 수거함으로 바꾼다),
     * 비교 기간이 없거나 새 기간과 같아지면 기본 비교 기간으로 바꾼다.
     */
    conditionsApplied(
      state,
      action: PayloadAction<
        AreaPayload & { periodStart: string; zoneId: string | null; defaultComparePeriodStart: string | null }
      >,
    ) {
      const { area, periodStart, zoneId, defaultComparePeriodStart } = action.payload;
      const current = state[area];
      const keepCompare =
        current?.comparePeriodStart != null && current.comparePeriodStart !== periodStart;
      state[area] = {
        periodStart,
        zoneId,
        binId: current?.binId ?? null,
        comparePeriodStart: keepCompare ? current.comparePeriodStart : defaultComparePeriodStart,
      };
    },
    binSelected(state, action: PayloadAction<AreaPayload & { binId: string | null }>) {
      const current = state[action.payload.area];
      if (current) current.binId = action.payload.binId;
    },
    comparePeriodApplied(
      state,
      action: PayloadAction<AreaPayload & { comparePeriodStart: string }>,
    ) {
      const current = state[action.payload.area];
      if (current) current.comparePeriodStart = action.payload.comparePeriodStart;
    },
  },
  extraReducers: (builder) => {
    builder.addCase(sessionCleared, () => initialDashboardState);
  },
  selectors: {
    selectDashboardConditions: (state, area: Area) => state[area],
  },
});

export const { conditionsInitialized, conditionsApplied, binSelected, comparePeriodApplied } =
  dashboardSlice.actions;
export const { selectDashboardConditions } = dashboardSlice.selectors;
export const dashboardReducer = dashboardSlice.reducer;
