import { api } from '../../api/api';
import { toApiError } from '../../api/errors';
import type { ApiError, AuthSession, LoginRequest } from '../../api/types';
import type { AppThunk } from '../../app/store';
import { broadcastLogout } from './authBroadcast';
import {
  bootFailed,
  bootStarted,
  logoutStarted,
  sessionCleared,
  sessionStarted,
} from './authSlice';

/**
 * 앱 시작 시 인증 상태 복원(R-7): /auth/me → /auth/permissions.
 * 401(갱신 실패 포함)이면 미인증, 네트워크·서버 오류면 다시 시도할 수 있는 오류 상태가 된다.
 */
export const bootstrapSession = (): AppThunk<Promise<void>> => async (dispatch, getState) => {
  const { status } = getState().auth;
  if (status !== 'idle' && status !== 'error') return;
  dispatch(bootStarted());

  const fail = (error: unknown) => {
    // 갱신 실패로 이미 세션이 비워졌으면 그대로 둔다.
    if (getState().auth.status !== 'checking') return;
    const apiError = toApiError(error);
    if (apiError.status === 401) dispatch(sessionCleared('unauthenticated'));
    else dispatch(bootFailed(apiError));
  };

  const me = await dispatch(
    api.endpoints.me.initiate(undefined, { subscribe: false, forceRefetch: true }),
  );
  if (me.error || !me.data) {
    fail(me.error);
    return;
  }
  const permissions = await dispatch(
    api.endpoints.permissions.initiate(undefined, { subscribe: false, forceRefetch: true }),
  );
  if (permissions.error || !permissions.data) {
    fail(permissions.error);
    return;
  }
  if (getState().auth.status !== 'checking') return;
  dispatch(sessionStarted({ session: me.data, menus: permissions.data.menus }));
};

export type LoginOutcome = { ok: true; session: AuthSession } | { ok: false; error: ApiError };

/**
 * 로그인(R-9): 성공하면 세션·권한을 상태에 넣는다.
 * 이동은 로그인 라우트가 맡는다(인증 상태가 되면 역할별 첫 화면으로 보낸다).
 * 비밀번호가 스토어에 남지 않도록 mutation을 추적하지 않는다(track: false).
 */
export const login =
  (credentials: LoginRequest): AppThunk<Promise<LoginOutcome>> =>
  async (dispatch) => {
    const loginResult = await dispatch(
      api.endpoints.login.initiate(credentials, { track: false }),
    );
    if (loginResult.error || !loginResult.data) {
      return { ok: false, error: toApiError(loginResult.error) };
    }

    const permissions = await dispatch(
      api.endpoints.permissions.initiate(undefined, { subscribe: false, forceRefetch: true }),
    );
    if (permissions.error || !permissions.data) {
      return { ok: false, error: toApiError(permissions.error) };
    }

    dispatch(sessionStarted({ session: loginResult.data, menus: permissions.data.menus }));
    return { ok: true, session: loginResult.data };
  };

/**
 * 로그아웃(R-10, A10): 갱신 예약 취소 → POST /auth/logout → 인증 상태·API 캐시 비움 → 다른 탭에 알림.
 * 로그아웃 API가 실패해도 로컬 상태는 비운다. 로그인 화면 이동은 라우트 가드가 맡는다.
 */
export const logout = (): AppThunk<Promise<void>> => async (dispatch, getState) => {
  const { status, loggingOut } = getState().auth;
  if (status !== 'authenticated' || loggingOut) return;
  dispatch(logoutStarted());
  // 결과와 무관하게 진행한다(SafePromise라 거부되지 않는다).
  await dispatch(api.endpoints.logout.initiate(undefined, { track: false }));
  dispatch(sessionCleared('logout'));
  broadcastLogout();
};
