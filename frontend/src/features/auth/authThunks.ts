import { api } from '../../api/api';
import { toApiError } from '../../api/errors';
import { isAdminRole, type ApiError, type AuthSession, type LoginRequest } from '../../api/types';
import type { AppThunk } from '../../app/store';
import type { Area } from '../../routes/paths';
import { broadcastLogout } from './authBroadcast';
import {
  bootFailed,
  bootStarted,
  logoutStarted,
  sessionCleared,
  sessionStarted,
  type SessionClearReason,
} from './authSlice';

/**
 * 앱 시작 시 인증 상태 복원(R-7): /auth/me → /auth/permissions.
 * 401(갱신 실패 포함)이면 미인증, 네트워크·서버 오류면 다시 시도할 수 있는 오류 상태가 된다.
 * me가 401이고 이어진 refresh가 네트워크 오류·5xx이면 me 결과가 NETWORK_ERROR·SERVER_ERROR가 되어
 * 오류 상태로 남는다(R-10).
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

/**
 * - stage 'login': 로그인 API 실패(아이디·비밀번호 불일치, 다른 영역 계정, 네트워크 등)
 * - stage 'permissions': 로그인은 됐지만 권한 조회가 실패. 같은 session으로 다시 시도한다(R-9).
 */
export type LoginOutcome =
  | { ok: true; session: AuthSession }
  | { ok: false; stage: 'login'; error: ApiError }
  | { ok: false; stage: 'permissions'; error: ApiError; session: AuthSession };

/** 영역에 맞지 않는 역할로 로그인됐을 때 화면에 보낼 오류(계정 상태를 드러내지 않는다) */
const AREA_MISMATCH_ERROR: ApiError = {
  status: 401,
  code: 'INVALID_CREDENTIALS',
  message: '아이디 또는 비밀번호가 올바르지 않습니다.',
};

function roleMatchesArea(session: AuthSession, area: Area): boolean {
  return isAdminRole(session.user.role) === (area === 'admin');
}

/**
 * 로그인 성공 뒤 권한·메뉴를 받아 세션을 시작한다. 권한 조회가 실패하면 세션을 시작하지 않고
 * stage 'permissions'로 돌려준다(R-9). 화면은 같은 session으로 이 thunk를 다시 부른다.
 */
export const completeLogin =
  (session: AuthSession): AppThunk<Promise<LoginOutcome>> =>
  async (dispatch) => {
    const permissions = await dispatch(
      api.endpoints.permissions.initiate(undefined, { subscribe: false, forceRefetch: true }),
    );
    if (permissions.error || !permissions.data) {
      return { ok: false, stage: 'permissions', error: toApiError(permissions.error), session };
    }
    dispatch(sessionStarted({ session, menus: permissions.data.menus }));
    return { ok: true, session };
  };

/**
 * 로그인(R-4): 사용자 영역은 `/auth/login`, 관리자 영역은 `/admin/auth/login`을 부른다.
 * 서버가 영역에 맞는 역할만 허용하지만, 응답 역할이 영역과 다르면 화면에서도 거부하고
 * 서버 세션을 끝낸다(관리자 로그인 화면으로 사용자 계정이 로그인되는 일이 없도록 한다).
 * 이동은 로그인 라우트가 맡는다(인증 상태가 되면 역할별 첫 화면으로 보낸다).
 * 비밀번호가 스토어에 남지 않도록 mutation을 추적하지 않는다(track: false).
 */
export const login =
  (credentials: LoginRequest, area: Area): AppThunk<Promise<LoginOutcome>> =>
  async (dispatch) => {
    const loginResult =
      area === 'admin'
        ? await dispatch(api.endpoints.adminLogin.initiate(credentials, { track: false }))
        : await dispatch(api.endpoints.login.initiate(credentials, { track: false }));
    if (loginResult.error || !loginResult.data) {
      return { ok: false, stage: 'login', error: toApiError(loginResult.error) };
    }
    if (!roleMatchesArea(loginResult.data, area)) {
      await dispatch(api.endpoints.logout.initiate(undefined, { track: false }));
      return { ok: false, stage: 'login', error: AREA_MISMATCH_ERROR };
    }
    return dispatch(completeLogin(loginResult.data));
  };

/**
 * 세션 종료 공통 절차: 갱신 예약 취소 → POST /auth/logout(실패 무시) → 인증 상태·API 캐시 비움
 * → 다른 탭에 알림.
 */
const endSession =
  (reason: SessionClearReason): AppThunk<Promise<void>> =>
  async (dispatch, getState) => {
    const { status, loggingOut } = getState().auth;
    if (status !== 'authenticated' || loggingOut) return;
    dispatch(logoutStarted());
    // 결과와 무관하게 진행한다(SafePromise라 거부되지 않는다).
    await dispatch(api.endpoints.logout.initiate(undefined, { track: false }));
    dispatch(sessionCleared(reason));
    broadcastLogout();
  };

/**
 * 로그아웃(R-10, A10). 로그아웃 API가 실패해도 로컬 상태는 비운다.
 * 로그인 화면 이동은 라우트 가드가 맡는다.
 */
export const logout = (): AppThunk<Promise<void>> => endSession('logout');

/**
 * 임시 비밀번호 변경(204) 뒤 다시 로그인하도록 세션을 끝낸다(A15, R-8).
 * 화면은 라우트 가드가 역할에 맞는 로그인 화면으로 보내며 '새 비밀번호로 다시 로그인' 안내를 붙인다.
 */
export const endSessionAfterTemporaryPassword = (): AppThunk<Promise<void>> =>
  endSession('password-changed');
