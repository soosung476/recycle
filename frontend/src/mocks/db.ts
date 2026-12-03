/**
 * 목 서버의 메모리 세션 상태. 실제 서버의 HttpOnly 쿠키 대신 메모리에 세션 하나를 둔다.
 * 브라우저 새로고침이나 테스트 사이에 초기화된다.
 */
import type { AuthSession, MenuNode, Role } from '../api/types';
import { formatKst } from '../lib/kst';
import { defaultMenusFor, mockAccounts, type MockAccount } from './fixtures';

/** 액세스 토큰 수명(A4, 8시간) */
export const MOCK_ACCESS_TTL_MS = 8 * 60 * 60 * 1000;
/** 로그인부터 리프레시 토큰 최대 수명(A5, 24시간) */
export const MOCK_REFRESH_TTL_MS = 24 * 60 * 60 * 1000;

interface MockSession {
  account: MockAccount;
  accessExpiresAtMs: number;
  refreshExpiresAtMs: number;
}

export interface SignInOptions {
  accessTtlMs?: number;
}

function createMockDb() {
  let session: MockSession | null = null;
  let menuOverrides = new Map<Role, MenuNode[]>();
  let calls = new Map<string, number>();

  function toAuthSession(current: MockSession): AuthSession {
    return {
      user: { ...current.account.user },
      access_expires_at: formatKst(current.accessExpiresAtMs),
    };
  }

  return {
    reset(): void {
      session = null;
      menuOverrides = new Map();
      calls = new Map();
    },

    /** 핸들러 호출 횟수 기록(테스트 확인용) */
    recordCall(key: string): void {
      calls.set(key, (calls.get(key) ?? 0) + 1);
    },
    callCount(key: string): number {
      return calls.get(key) ?? 0;
    },

    findAccount(loginId: string, password: string): MockAccount | null {
      return (
        mockAccounts.find(
          (account) => account.user.login_id === loginId && account.password === password,
        ) ?? null
      );
    },

    /** 로그인 성공 처리. 테스트에서는 로그인된 상태로 시작할 때도 쓴다. */
    signIn(account: MockAccount, options: SignInOptions = {}): AuthSession {
      const now = Date.now();
      session = {
        account,
        accessExpiresAtMs: now + (options.accessTtlMs ?? MOCK_ACCESS_TTL_MS),
        refreshExpiresAtMs: now + MOCK_REFRESH_TTL_MS,
      };
      return toAuthSession(session);
    },

    signOut(): void {
      session = null;
    },

    /** 액세스 토큰이 유효한 세션의 사용자 정보. 없으면 null(=401). */
    currentSession(): AuthSession | null {
      if (!session || Date.now() >= session.accessExpiresAtMs) return null;
      return toAuthSession(session);
    },

    /** 리프레시 토큰 회전. 실패하면 null(=401). */
    refresh(): string | null {
      const now = Date.now();
      if (!session || now >= session.refreshExpiresAtMs) {
        session = null;
        return null;
      }
      session.accessExpiresAtMs = Math.min(now + MOCK_ACCESS_TTL_MS, session.refreshExpiresAtMs);
      return formatKst(session.accessExpiresAtMs);
    },

    expireAccessToken(): void {
      if (session) session.accessExpiresAtMs = 0;
    },

    expireRefreshToken(): void {
      if (session) session.refreshExpiresAtMs = 0;
    },

    menusFor(role: Role): MenuNode[] {
      return menuOverrides.get(role) ?? defaultMenusFor(role);
    },

    /** 권한 회수·메뉴 비활성 상황을 흉내 낸다. */
    setMenus(role: Role, menus: MenuNode[]): void {
      menuOverrides.set(role, menus);
    },
  };
}

export const mockDb = createMockDb();
