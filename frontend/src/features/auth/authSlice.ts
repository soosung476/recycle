import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { isAdminRole, type ApiError, type AuthSession, type AuthUser, type MenuNode } from '../../api/types';

/**
 * - idle: 앱 시작 직후, 복원 전
 * - checking: /auth/me·/auth/permissions로 복원 중
 * - authenticated / unauthenticated: 복원·로그인·로그아웃 결과
 * - error: 복원 중 네트워크·서버 오류(다시 시도 가능)
 *
 * 토큰은 HttpOnly 쿠키에만 있으며 여기에는 사용자 정보와 화면 상태만 둔다.
 */
export type AuthStatus = 'idle' | 'checking' | 'authenticated' | 'unauthenticated' | 'error';

/**
 * - logout: 이 탭에서 로그아웃
 * - expired: 토큰 갱신이 401·403으로 실패(로그인 시간 만료)
 * - broadcast: 다른 탭의 로그아웃 알림
 * - unauthenticated: 앱 시작 복원 결과 미인증
 * - password-changed: 임시 비밀번호를 바꾼 뒤 다시 로그인하도록 세션을 끝냄(A15)
 */
export type SessionClearReason =
  | 'logout'
  | 'expired'
  | 'broadcast'
  | 'unauthenticated'
  | 'password-changed';

/** 로그인 상태였던 세션이 끝난 이유와 그 계정의 영역. 로그인 화면 이동·안내에 쓴다. */
export interface SessionEnd {
  reason: SessionClearReason;
  area: 'user' | 'admin';
}

export interface AuthState {
  status: AuthStatus;
  user: AuthUser | null;
  menus: MenuNode[];
  /** KST `YYYY-MM-DD HH:mm:ss`. 값이 바뀌면 자동 갱신을 다시 예약한다. */
  accessExpiresAt: string | null;
  loggingOut: boolean;
  bootError: ApiError | null;
  /**
   * 로그인 상태에서 세션이 끝났을 때만 채운다. 새 세션이 시작되거나, 로그인 화면이 그 안내를 한 번 보이면 비운다
   * (만료·'새 비밀번호로 다시 로그인' 안내가 다음 이동마다 반복되지 않게 한다).
   */
  sessionEnd: SessionEnd | null;
}

export const initialAuthState: AuthState = {
  status: 'idle',
  user: null,
  menus: [],
  accessExpiresAt: null,
  loggingOut: false,
  bootError: null,
  sessionEnd: null,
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
      state.sessionEnd = null;
    },
    accessExpiryUpdated(state, action: PayloadAction<string>) {
      if (state.status !== 'authenticated' || state.loggingOut) return;
      state.accessExpiresAt = action.payload;
    },
    menusUpdated(state, action: PayloadAction<MenuNode[]>) {
      if (state.status !== 'authenticated') return;
      state.menus = action.payload;
    },
    /** 내 정보 저장 뒤 헤더 등에 보이는 표시 이름을 바꾼다. */
    currentUserUpdated(state, action: PayloadAction<Pick<AuthUser, 'display_name'>>) {
      if (state.status !== 'authenticated' || !state.user) return;
      state.user.display_name = action.payload.display_name;
    },
    /**
     * 보호 API가 403 PASSWORD_CHANGE_REQUIRED를 줬다(관리자가 임시 비밀번호를 발급하는 등).
     * 현재 사용자를 임시 비밀번호 상태로 바꿔 라우트 가드가 강제 변경 화면으로 보내게 하고, 서버처럼 메뉴를 비운다.
     */
    passwordChangeRequired(state) {
      if (state.status !== 'authenticated' || !state.user) return;
      state.user.must_change_password = true;
      state.menus = [];
    },
    /** 로그인 화면이 세션 종료 안내를 넘겨받았다. 다음 이동부터는 안내를 붙이지 않는다. */
    sessionEndAcknowledged(state) {
      state.sessionEnd = null;
    },
    logoutStarted(state) {
      state.loggingOut = true;
      // 만료 시각을 비워 예약된 자동 갱신을 취소한다.
      state.accessExpiresAt = null;
    },
    sessionCleared: {
      reducer(state, action: PayloadAction<SessionClearReason>) {
        state.sessionEnd =
          state.status === 'authenticated' && state.user
            ? { reason: action.payload, area: isAdminRole(state.user.role) ? 'admin' : 'user' }
            : null;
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
    selectSessionEnd: (state) => state.sessionEnd,
  },
});

export const {
  bootStarted,
  bootFailed,
  sessionStarted,
  accessExpiryUpdated,
  menusUpdated,
  currentUserUpdated,
  passwordChangeRequired,
  sessionEndAcknowledged,
  logoutStarted,
  sessionCleared,
} = authSlice.actions;

export const {
  selectAuthStatus,
  selectCurrentUser,
  selectMenus,
  selectIsLoggingOut,
  selectBootError,
  selectSessionEnd,
} = authSlice.selectors;

export const authReducer = authSlice.reducer;
export const authSliceName = authSlice.reducerPath;
