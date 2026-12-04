import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { AccountStatus, PageSize, Role } from '../../api/types';
import { sessionCleared } from '../auth/authSlice';

/** 한 페이지 행 수 기본값(U7) */
export const DEFAULT_MEMBER_PAGE_SIZE: PageSize = 20;

/**
 * 적용된 회원 목록 조건(R-4). Redux에만 두고 URL에 담지 않는다(F3).
 * 상세에 갔다 와도 유지하고(명세 7.1 '관리자 회원 검색'), 세션이 끝나면(sessionCleared) 처음 값으로 돌린다.
 */
export interface MemberListConditions {
  /** 앞뒤 공백을 뺀 검색어. ""이면 조건 없음 */
  keyword: string;
  role: Role | null;
  status: AccountStatus | null;
  page: number;
  pageSize: PageSize;
}

/** 목록에서 상세로 떠날 때의 위치. 목록으로 돌아오면 이 회원 링크에 초점을 두고 스크롤을 되돌린다. */
export interface MemberListRestore {
  memberId: string;
  scrollY: number;
}

/**
 * 상세의 '회원 목록으로' 링크가 목록 화면에 넘기는 라우터 상태. 목록은 이 상태로 열리거나 브라우저 뒤로 가기(POP)로
 * 돌아왔을 때만 위치를 되돌리고, 그 밖의 길로 열리면 복원 정보를 버린다.
 */
export const MEMBER_LIST_RETURN_STATE = { memberListReturn: true } as const;

export function isMemberListReturnState(state: unknown): boolean {
  return (
    typeof state === 'object' &&
    state !== null &&
    (state as { memberListReturn?: unknown }).memberListReturn === true
  );
}

/** 등록·삭제 뒤 이동한 화면이 보일 완료 안내(라우터 상태로 넘긴다) */
export type MemberNotice = 'created' | 'deleted';

export function memberNoticeState(notice: MemberNotice) {
  return { memberNotice: notice };
}

export function memberNoticeOf(state: unknown): MemberNotice | null {
  if (typeof state !== 'object' || state === null) return null;
  const notice = (state as { memberNotice?: unknown }).memberNotice;
  return notice === 'created' || notice === 'deleted' ? notice : null;
}

/**
 * 라우터 state에서 완료 안내만 뺀 값(목록 복원용 등 다른 값은 그대로). 남는 값이 없으면 null이다.
 * 안내를 한 번 보인 뒤 history state를 이 값으로 바꿔 뒤로·앞으로 가기 때 안내가 다시 보이지 않게 한다.
 */
export function withoutMemberNotice(state: unknown): Record<string, unknown> | null {
  if (typeof state !== 'object' || state === null) return null;
  const rest = Object.fromEntries(
    Object.entries(state as Record<string, unknown>).filter(([key]) => key !== 'memberNotice'),
  );
  return Object.keys(rest).length > 0 ? rest : null;
}

export interface MembersState {
  conditions: MemberListConditions;
  restore: MemberListRestore | null;
}

export const DEFAULT_MEMBER_LIST_CONDITIONS: MemberListConditions = {
  keyword: '',
  role: null,
  status: null,
  page: 1,
  pageSize: DEFAULT_MEMBER_PAGE_SIZE,
};

export const initialMembersState: MembersState = {
  conditions: DEFAULT_MEMBER_LIST_CONDITIONS,
  restore: null,
};

const membersSlice = createSlice({
  name: 'members',
  initialState: initialMembersState,
  reducers: {
    /** '조회': 검색어·역할·상태를 적용하고 1쪽으로 간다. */
    memberListQueryApplied(
      state,
      action: PayloadAction<Pick<MemberListConditions, 'keyword' | 'role' | 'status'>>,
    ) {
      Object.assign(state.conditions, action.payload, { page: 1 });
    },
    memberListPageSelected(state, action: PayloadAction<number>) {
      state.conditions.page = action.payload;
    },
    /** 행 수를 바꾸면 1쪽으로 간다. */
    memberListPageSizeSelected(state, action: PayloadAction<PageSize>) {
      Object.assign(state.conditions, { pageSize: action.payload, page: 1 });
    },
    /** 목록 행에서 일반 클릭으로 상세에 들어갈 때 위치를 기억한다. */
    memberListLeftForDetail(state, action: PayloadAction<MemberListRestore>) {
      state.restore = action.payload;
    },
    /** 목록이 위치를 되돌린 뒤, 또는 '회원 목록으로'·뒤로 가기가 아닌 길로 목록을 열었을 때 복원 정보를 비운다. */
    memberListRestored(state) {
      state.restore = null;
    },
  },
  extraReducers: (builder) => {
    builder.addCase(sessionCleared, () => initialMembersState);
  },
  selectors: {
    selectMemberListConditions: (state) => state.conditions,
    selectMemberListRestore: (state) => state.restore,
  },
});

export const {
  memberListQueryApplied,
  memberListPageSelected,
  memberListPageSizeSelected,
  memberListLeftForDetail,
  memberListRestored,
} = membersSlice.actions;
export const { selectMemberListConditions, selectMemberListRestore } = membersSlice.selectors;
export const membersReducer = membersSlice.reducer;
