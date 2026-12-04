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

/**
 * 라우터 state에서 로그인 안내만 뺀 값(다른 값은 그대로). 남는 값이 없으면 null이다.
 * 안내를 한 번 보인 뒤 history state를 이 값으로 바꿔 새로 고침·뒤로/앞으로 가기 때 안내가 다시 보이지 않게 한다
 * (회원 관리의 withoutMemberNotice와 같은 방식).
 */
export function withoutLoginNotice(state: unknown): Record<string, unknown> | null {
  if (typeof state !== 'object' || state === null) return null;
  const rest = Object.fromEntries(
    Object.entries(state as Record<string, unknown>).filter(([key]) => key !== 'notice'),
  );
  return Object.keys(rest).length > 0 ? rest : null;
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
