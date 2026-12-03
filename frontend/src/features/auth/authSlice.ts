import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { ApiError, AuthSession, AuthUser, MenuNode } from '../../api/types';

/**
 * - idle: 앱 시작 직후, 복원 전
 * - checking: /auth/me·/auth/permissions로 복원 중
 * - authenticated / unauthenticated: 복원·로그인·로그아웃 결과
 * - error: 복원 중 네트워크·서버 오류(다시 시도 가능)
 *
 * 토큰은 HttpOnly 쿠키에만 있으며 여기에는 사용자 정보와 화면 상태만 둔다.
 */
export type AuthStatus = 'idle' | 'checking' | 'authenticated' | 'unauthenticated' | 'error';

export type SessionClearReason = 'logout' | 'expired' | 'broadcast' | 'unauthenticated';

export interface AuthState {
  status: AuthStatus;
  user: AuthUser | null;
  menus: MenuNode[];
  /** KST `YYYY-MM-DD HH:mm:ss`. 값이 바뀌면 자동 갱신을 다시 예약한다. */
  accessExpiresAt: string | null;
  loggingOut: boolean;
  bootError: ApiError | null;
}

export const initialAuthState: AuthState = {
  status: 'idle',
  user: null,
  menus: [],
  accessExpiresAt: null,
  loggingOut: false,
  bootError: null,
};

const authSlice = createSlice({
  name: 'auth',
  initialState: initialAuthState,
  reducers: {
    bootStarted(state) {
      state.status = 'checking';
      state.bootError = null;
    },
    bootFailed(state, action: PayloadAction<ApiError>) {
      state.status = 'error';
      state.bootError = action.payload;
    },
    sessionStarted(state, action: PayloadAction<{ session: AuthSession; menus: MenuNode[] }>) {
      const { session, menus } = action.payload;
      state.status = 'authenticated';
      state.user = session.user;
      state.accessExpiresAt = session.access_expires_at;
      state.menus = menus;
      state.loggingOut = false;
      state.bootError = null;
    },
    accessExpiryUpdated(state, action: PayloadAction<string>) {
      if (state.status !== 'authenticated' || state.loggingOut) return;
      state.accessExpiresAt = action.payload;
    },
    menusUpdated(state, action: PayloadAction<MenuNode[]>) {
      if (state.status !== 'authenticated') return;
      state.menus = action.payload;
    },
    logoutStarted(state) {
      state.loggingOut = true;
      // 만료 시각을 비워 예약된 자동 갱신을 취소한다.
      state.accessExpiresAt = null;
    },
    sessionCleared: {
      reducer(state) {
        state.status = 'unauthenticated';
        state.user = null;
        state.menus = [];
        state.accessExpiresAt = null;
        state.loggingOut = false;
        state.bootError = null;
      },
      prepare(reason: SessionClearReason) {
        return { payload: reason };
      },
    },
  },
  selectors: {
    selectAuthStatus: (state) => state.status,
    selectCurrentUser: (state) => state.user,
    selectMenus: (state) => state.menus,
    selectIsLoggingOut: (state) => state.loggingOut,
    selectBootError: (state) => state.bootError,
  },
});

export const {
  bootStarted,
  bootFailed,
  sessionStarted,
  accessExpiryUpdated,
  menusUpdated,
  logoutStarted,
  sessionCleared,
} = authSlice.actions;

export const {
  selectAuthStatus,
  selectCurrentUser,
  selectMenus,
  selectIsLoggingOut,
  selectBootError,
} = authSlice.selectors;

export const authReducer = authSlice.reducer;
export const authSliceName = authSlice.reducerPath;
