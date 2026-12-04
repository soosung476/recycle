import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { BinListTab, BinPageSize, BinSort, BinStatusFilter } from '../../api/types';
import type { Area } from '../../routes/paths';
import { sessionCleared } from '../auth/authSlice';

/** 한 페이지 행 수 기본값(U7) */
export const DEFAULT_BIN_PAGE_SIZE: BinPageSize = 20;

/**
 * 적용된 수거함 목록 조건(R-6). 영역(user·admin)마다 따로 보관하고 URL에는 담지 않는다(F3).
 * 상세에 갔다 와도 유지하고, 세션이 끝나면(sessionCleared) 비워 다른 계정이 이전 조건을 보지 않게 한다.
 */
export interface BinListConditions {
  /** 기간 시작(KST `YYYY-MM-DD HH:00:00`) */
  periodStart: string;
  /** null이면 조회 범위 전체 구역 */
  zoneId: string | null;
  /** null이면 전체 유형 */
  binType: string | null;
  /** 앞뒤 공백을 뺀 검색어. ""이면 조건 없음 */
  keyword: string;
  tab: BinListTab;
  /** 전체 탭의 상태 필터. null이면 전체 */
  status: BinStatusFilter | null;
  /** 전체·미확인 탭의 정렬. null이면 서버 기본(bin_id 오름차순) */
  sort: BinSort | null;
  page: number;
  pageSize: BinPageSize;
}

/** 목록에서 상세로 떠날 때의 위치(명세 7.4). 목록으로 돌아오면 이 수거함 링크에 초점을 두고 스크롤을 되돌린다. */
export interface BinListRestore {
  binId: string;
  scrollY: number;
}

/**
 * 상세의 '목록으로' 링크가 목록 화면에 넘기는 라우터 상태. 목록은 이 상태로 열리거나 브라우저 뒤로 가기(POP)로
 * 돌아왔을 때만 위치를 되돌리고, 메뉴 등 다른 길로 열리면 복원 정보를 버린다(R-8).
 */
export const BIN_LIST_RETURN_STATE = { binListReturn: true } as const;

export function isBinListReturnState(state: unknown): boolean {
  return (
    typeof state === 'object' &&
    state !== null &&
    (state as { binListReturn?: unknown }).binListReturn === true
  );
}

export interface BinsAreaState {
  conditions: BinListConditions | null;
  restore: BinListRestore | null;
}

export type BinsState = Record<Area, BinsAreaState>;

export const initialBinsState: BinsState = {
  user: { conditions: null, restore: null },
  admin: { conditions: null, restore: null },
};

interface AreaPayload {
  area: Area;
}

/** 기간·구역만 정하고 나머지 필터를 처음 값으로 둔 조건 */
function freshConditions(
  periodStart: string,
  zoneId: string | null,
  tab: BinListTab,
  pageSize: BinPageSize,
): BinListConditions {
  return {
    periodStart,
    zoneId,
    binType: null,
    keyword: '',
    tab,
    status: null,
    sort: null,
    page: 1,
    pageSize,
  };
}

const binsSlice = createSlice({
  name: 'bins',
  initialState: initialBinsState,
  reducers: {
    /**
     * 처음 열 때 한 번만 채운다(같은 영역 대시보드의 적용 기간·구역, 없으면 기본 기간·전체 구역).
     * 이미 있으면 그대로 둔다.
     */
    binListInitialized(
      state,
      action: PayloadAction<AreaPayload & { periodStart: string; zoneId: string | null }>,
    ) {
      const { area, periodStart, zoneId } = action.payload;
      if (state[area].conditions) return;
      state[area].conditions = freshConditions(periodStart, zoneId, 'recommended', DEFAULT_BIN_PAGE_SIZE);
    },
    /** '조회': 기간·구역·유형·검색어를 적용하고 1쪽으로 간다. */
    binListQueryApplied(
      state,
      action: PayloadAction<
        AreaPayload & { periodStart: string; zoneId: string | null; binType: string | null; keyword: string }
      >,
    ) {
      const { area, periodStart, zoneId, binType, keyword } = action.payload;
      const current = state[area].conditions;
      if (!current) return;
      Object.assign(current, { periodStart, zoneId, binType, keyword, page: 1 });
    },
    /** 탭을 바꾸면 상태 필터·정렬을 처음 값으로 두고 1쪽으로 간다(탭마다 쓸 수 있는 정렬이 다르다). */
    binListTabSelected(state, action: PayloadAction<AreaPayload & { tab: BinListTab }>) {
      const current = state[action.payload.area].conditions;
      if (!current) return;
      Object.assign(current, { tab: action.payload.tab, status: null, sort: null, page: 1 });
    },
    binListStatusSelected(
      state,
      action: PayloadAction<AreaPayload & { status: BinStatusFilter | null }>,
    ) {
      const current = state[action.payload.area].conditions;
      if (!current) return;
      Object.assign(current, { status: action.payload.status, page: 1 });
    },
    binListSortSelected(state, action: PayloadAction<AreaPayload & { sort: BinSort | null }>) {
      const current = state[action.payload.area].conditions;
      if (!current) return;
      Object.assign(current, { sort: action.payload.sort, page: 1 });
    },
    binListPageSelected(state, action: PayloadAction<AreaPayload & { page: number }>) {
      const current = state[action.payload.area].conditions;
      if (current) current.page = action.payload.page;
    },
    binListPageSizeSelected(state, action: PayloadAction<AreaPayload & { pageSize: BinPageSize }>) {
      const current = state[action.payload.area].conditions;
      if (!current) return;
      Object.assign(current, { pageSize: action.payload.pageSize, page: 1 });
    },
    /**
     * 대시보드에서 목록·상세로 갈 때(결과 탐색): 대시보드의 적용 기간과 그 구역, '전체' 탭, 1쪽으로 맞추고
     * 나머지 필터는 처음 값으로 둔다. 한 페이지 행 수는 유지한다. 이전 위치 복원 정보는 버린다.
     */
    binListSetFromDashboard(
      state,
      action: PayloadAction<AreaPayload & { periodStart: string; zoneId: string }>,
    ) {
      const { area, periodStart, zoneId } = action.payload;
      const pageSize = state[area].conditions?.pageSize ?? DEFAULT_BIN_PAGE_SIZE;
      state[area] = { conditions: freshConditions(periodStart, zoneId, 'all', pageSize), restore: null };
    },
    /** 목록 행에서 상세로 떠날 때 위치를 기억한다. */
    binListLeftForDetail(state, action: PayloadAction<AreaPayload & BinListRestore>) {
      const { area, binId, scrollY } = action.payload;
      state[area].restore = { binId, scrollY };
    },
    /** 목록이 위치를 되돌린 뒤, 또는 '목록으로'·뒤로 가기가 아닌 길로 목록을 열었을 때 복원 정보를 비운다. */
    binListRestored(state, action: PayloadAction<AreaPayload>) {
      state[action.payload.area].restore = null;
    },
  },
  extraReducers: (builder) => {
    builder.addCase(sessionCleared, () => initialBinsState);
  },
  selectors: {
    selectBinListConditions: (state, area: Area) => state[area].conditions,
    selectBinListRestore: (state, area: Area) => state[area].restore,
  },
});

export const {
  binListInitialized,
  binListQueryApplied,
  binListTabSelected,
  binListStatusSelected,
  binListSortSelected,
  binListPageSelected,
  binListPageSizeSelected,
  binListSetFromDashboard,
  binListLeftForDetail,
  binListRestored,
} = binsSlice.actions;
export const { selectBinListConditions, selectBinListRestore } = binsSlice.selectors;
export const binsReducer = binsSlice.reducer;
