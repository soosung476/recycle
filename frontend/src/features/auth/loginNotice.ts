/**
 * 로그인 화면 안내(R-4 ⑥). 다른 화면이 라우터 state로 넘긴다(URL 쿼리는 쓰지 않는다).
 */
import type { SessionEnd } from './authSlice';

export type LoginNotice = 'signup-complete' | 'session-expired' | 'password-reset';

export const LOGIN_NOTICE_MESSAGES: Record<LoginNotice, string> = {
  'signup-complete': '가입이 완료되었습니다. 로그인해 주세요.',
  'session-expired': '로그인 시간이 지나 로그아웃되었습니다. 다시 로그인해 주세요.',
  'password-reset': '새 비밀번호로 다시 로그인해 주세요.',
};

export interface LoginRouteState {
  notice: LoginNotice;
}

export function loginRouteState(notice: LoginNotice | null): LoginRouteState | undefined {
  return notice ? { notice } : undefined;
}

/** 라우터 state에서 안내 종류를 꺼낸다. 모르는 값은 무시한다. */
export function loginNoticeFromState(state: unknown): LoginNotice | null {
  if (typeof state !== 'object' || state === null) return null;
  const notice = (state as Record<string, unknown>).notice;
  return typeof notice === 'string' && Object.hasOwn(LOGIN_NOTICE_MESSAGES, notice)
    ? (notice as LoginNotice)
    : null;
}

/** 로그인 상태였던 세션이 끝난 이유에 맞는 안내. 직접 로그아웃 등은 안내하지 않는다. */
export function loginNoticeForSessionEnd(sessionEnd: SessionEnd | null): LoginNotice | null {
  switch (sessionEnd?.reason) {
    case 'expired':
      return 'session-expired';
    case 'password-changed':
      return 'password-reset';
    default:
      return null;
  }
}
