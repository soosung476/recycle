import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { InspectionRequestStatus, PageSize } from '../../api/types';
import { sessionCleared } from '../auth/authSlice';

/** 한 페이지 행 수 기본값(U7) */
export const DEFAULT_REQUEST_PAGE_SIZE: PageSize = 20;

/**
 * 적용된 조치 요청 목록 조건(S9 R-3). Redux에만 두고 URL에 담지 않는다(F3).
 * 상세에 갔다 와도 유지하고, 세션이 끝나면(sessionCleared) 처음 값으로 돌린다.
 */
export interface RequestListConditions {
  /** null이면 전체 */
  status: InspectionRequestStatus | null;
  /** 앞뒤 공백을 뺀 검색어. ""이면 조건 없음 */
  keyword: string;
  page: number;
  pageSize: PageSize;
}

/** 목록에서 상세로 떠날 때의 위치. 목록으로 돌아오면 이 요청 링크에 초점을 두고 스크롤을 되돌린다. */
export interface RequestListRestore {
  requestId: string;
  scrollY: number;
}

/**
 * 상세의 '목록으로' 링크가 목록 화면에 넘기는 라우터 상태. 목록은 이 상태로 열리거나 브라우저 뒤로 가기(POP)로
 * 돌아왔을 때만 위치를 되돌리고, 그 밖의 길로 열리면 복원 정보를 버린다.
 */
export const REQUEST_LIST_RETURN_STATE = { requestListReturn: true } as const;

export function isRequestListReturnState(state: unknown): boolean {
  return (
    typeof state === 'object' &&
    state !== null &&
    (state as { requestListReturn?: unknown }).requestListReturn === true
  );
}

export interface RequestsState {
  conditions: RequestListConditions;
  restore: RequestListRestore | null;
}

export const DEFAULT_REQUEST_LIST_CONDITIONS: RequestListConditions = {
  status: null,
  keyword: '',
  page: 1,
  pageSize: DEFAULT_REQUEST_PAGE_SIZE,
};

export const initialRequestsState: RequestsState = {
  conditions: DEFAULT_REQUEST_LIST_CONDITIONS,
  restore: null,
};

const requestsSlice = createSlice({
  name: 'requests',
  initialState: initialRequestsState,
  reducers: {
    /** '조회': 상태·검색어를 적용하고 1쪽으로 간다. */
    requestListQueryApplied(state, action: PayloadAction<Pick<RequestListConditions, 'status' | 'keyword'>>) {
      Object.assign(state.conditions, action.payload, { page: 1 });
    },
    requestListPageSelected(state, action: PayloadAction<number>) {
      state.conditions.page = action.payload;
    },
    /** 행 수를 바꾸면 1쪽으로 간다. */
    requestListPageSizeSelected(state, action: PayloadAction<PageSize>) {
      Object.assign(state.conditions, { pageSize: action.payload, page: 1 });
    },
    /** 목록 행에서 일반 클릭으로 상세에 들어갈 때 위치를 기억한다. */
    requestListLeftForDetail(state, action: PayloadAction<RequestListRestore>) {
      state.restore = action.payload;
    },
    /** 목록이 위치를 되돌린 뒤, 또는 '목록으로'·뒤로 가기가 아닌 길로 목록을 열었을 때 복원 정보를 비운다. */
    requestListRestored(state) {
      state.restore = null;
    },
  },
  extraReducers: (builder) => {
    builder.addCase(sessionCleared, () => initialRequestsState);
  },
  selectors: {
    selectRequestListConditions: (state) => state.conditions,
    selectRequestListRestore: (state) => state.restore,
  },
});

export const {
  requestListQueryApplied,
  requestListPageSelected,
  requestListPageSizeSelected,
  requestListLeftForDetail,
  requestListRestored,
} = requestsSlice.actions;
export const { selectRequestListConditions, selectRequestListRestore } = requestsSlice.selectors;
export const requestsReducer = requestsSlice.reducer;
