/**
 * 목 서버의 메모리 상태: 계정 목록·세션 하나·점검 요청(S4). 실제 서버의 HttpOnly 쿠키 대신 메모리에 세션을 둔다.
 * 가입·내 정보 수정·비밀번호 변경은 이 메모리 계정에 반영된다(R-1 ⑥).
 * 브라우저 새로고침이나 테스트 사이(reset)에 픽스처 값으로 초기화된다.
 */
import type {
  AuthSession,
  MenuNode,
  MyProfile,
  Role,
  SignupRequest,
  UpdateMyProfileRequest,
} from '../api/types';
import { formatKst } from '../lib/kst';
import { defaultMenusFor, mockAccounts, type MockAccount } from './fixtures';
import { mockInspectionSeeds, type MockInspectionRequest } from './inspectionData';

/** 액세스 토큰 수명(A4, 8시간) */
export const MOCK_ACCESS_TTL_MS = 8 * 60 * 60 * 1000;
/** 로그인부터 리프레시 토큰 최대 수명(A5, 24시간) */
export const MOCK_REFRESH_TTL_MS = 24 * 60 * 60 * 1000;

interface MockSession {
  accountId: string;
  accessExpiresAtMs: number;
  refreshExpiresAtMs: number;
}

export interface SignInOptions {
  accessTtlMs?: number;
}

function cloneInspection(request: MockInspectionRequest): MockInspectionRequest {
  return { ...request };
}

function cloneAccount(account: MockAccount): MockAccount {
  return { user: { ...account.user }, password: account.password, profile: { ...account.profile } };
}

/** 아이디·이메일 중복은 대소문자를 무시하고 비교한다(A18). */
function sameIgnoringCase(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function createMockDb() {
  let accounts: MockAccount[] = mockAccounts.map(cloneAccount);
  let session: MockSession | null = null;
  let menuOverrides = new Map<Role, MenuNode[]>();
  let calls = new Map<string, number>();
  let bodies = new Map<string, unknown[]>();
  let createdCount = 0;
  let inspections: MockInspectionRequest[] = mockInspectionSeeds.map(cloneInspection);
  let inspectionCount = mockInspectionSeeds.length;

  function accountById(id: string): MockAccount | null {
    return accounts.find((account) => account.user.id === id) ?? null;
  }

  function findByLoginId(loginId: string): MockAccount | null {
    return accounts.find((account) => sameIgnoringCase(account.user.login_id, loginId)) ?? null;
  }

  function sessionAccount(): MockAccount | null {
    if (!session || Date.now() >= session.accessExpiresAtMs) return null;
    const account = accountById(session.accountId);
    // 매 요청 활성 상태를 확인한다(A13).
    return account && account.profile.status === 'active' ? account : null;
  }

  function toAuthSession(current: MockSession): AuthSession {
    const account = accountById(current.accountId);
    if (!account) throw new Error('세션 계정을 찾을 수 없습니다.');
    return {
      user: { ...account.user },
      access_expires_at: formatKst(current.accessExpiresAtMs),
    };
  }

  return {
    reset(): void {
      accounts = mockAccounts.map(cloneAccount);
      session = null;
      menuOverrides = new Map();
      calls = new Map();
      bodies = new Map();
      createdCount = 0;
      inspections = mockInspectionSeeds.map(cloneInspection);
      inspectionCount = mockInspectionSeeds.length;
    },

    /** 핸들러 호출 횟수와 요청 본문 기록(테스트 확인용) */
    recordCall(key: string, body?: unknown): void {
      calls.set(key, (calls.get(key) ?? 0) + 1);
      if (body !== undefined) bodies.set(key, [...(bodies.get(key) ?? []), body]);
    },
    callCount(key: string): number {
      return calls.get(key) ?? 0;
    },
    requestBodies(key: string): unknown[] {
      return bodies.get(key) ?? [];
    },

    /** 메모리 계정(현재 값). 아이디는 대소문자를 무시한다. */
    findAccountByLoginId(loginId: string): MockAccount | null {
      return findByLoginId(loginId);
    },

    /** 아이디·비밀번호가 맞는 활성 계정. 영역(역할) 확인은 로그인 핸들러가 한다. */
    authenticate(loginId: string, password: string): MockAccount | null {
      const account = findByLoginId(loginId);
      if (!account || account.password !== password || account.profile.status !== 'active') {
        return null;
      }
      return account;
    },

    /** 로그인 성공 처리. 테스트에서는 로그인된 상태로 시작할 때도 쓴다(픽스처 객체를 넘겨도 된다). */
    signIn(account: MockAccount, options: SignInOptions = {}): AuthSession {
      if (!accountById(account.user.id)) throw new Error(`없는 목 계정입니다: ${account.user.id}`);
      const now = Date.now();
      session = {
        accountId: account.user.id,
        accessExpiresAtMs: now + (options.accessTtlMs ?? MOCK_ACCESS_TTL_MS),
        refreshExpiresAtMs: now + MOCK_REFRESH_TTL_MS,
      };
      return toAuthSession(session);
    },

    signOut(): void {
      session = null;
    },

    /** 액세스 토큰이 유효한 세션의 계정. 없으면 null(=401). */
    currentAccount(): MockAccount | null {
      return sessionAccount();
    },

    /** 액세스 토큰이 유효한 세션의 사용자 정보. 없으면 null(=401). */
    currentSession(): AuthSession | null {
      if (!session || !sessionAccount()) return null;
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

    isLoginIdTaken(loginId: string): boolean {
      return accounts.some((account) => sameIgnoringCase(account.user.login_id, loginId));
    },

    /** 이메일 중복. 내 정보 수정에서는 본인(exceptAccountId)을 뺀다. */
    isEmailTaken(email: string, exceptAccountId?: string): boolean {
      return accounts.some(
        (account) =>
          account.user.id !== exceptAccountId && sameIgnoringCase(account.profile.email, email),
      );
    },

    /** 가입: user 역할·활성·직접 가입으로 만든다(정규화한 값을 받는다). */
    createAccount(request: SignupRequest): MockAccount {
      createdCount += 1;
      const account: MockAccount = {
        user: {
          id: `mock-signup-${String(createdCount).padStart(4, '0')}`,
          login_id: request.login_id,
          display_name: request.display_name,
          role: 'user',
          must_change_password: false,
        },
        password: request.password,
        profile: {
          email: request.email,
          phone: request.phone,
          status: 'active',
          created_at: formatKst(Date.now()),
          registered_via: 'self',
        },
      };
      accounts = [...accounts, account];
      return account;
    },

    updateProfile(accountId: string, request: UpdateMyProfileRequest): MockAccount {
      const account = accountById(accountId);
      if (!account) throw new Error(`없는 목 계정입니다: ${accountId}`);
      account.user.display_name = request.display_name;
      account.profile.email = request.email;
      account.profile.phone = request.phone;
      return account;
    },

    /** 비밀번호를 바꾼다. 임시 비밀번호 변경이면 must_change_password도 끈다. */
    setPassword(accountId: string, password: string, options: { clearMustChange?: boolean } = {}): void {
      const account = accountById(accountId);
      if (!account) throw new Error(`없는 목 계정입니다: ${accountId}`);
      account.password = password;
      if (options.clearMustChange) account.user.must_change_password = false;
    },

    /** 점검 요청 전체(모든 사용자, 등록 순). 복사본을 돌려준다. */
    inspectionRequests(): MockInspectionRequest[] {
      return inspections.map(cloneInspection);
    },

    /** 점검 요청을 접수 상태로 등록한다(검사는 핸들러가 한다). */
    createInspectionRequest(ownerId: string, binId: string, reason: string): MockInspectionRequest {
      inspectionCount += 1;
      const request: MockInspectionRequest = {
        request_id: `mock-ir-${String(inspectionCount).padStart(4, '0')}`,
        owner_id: ownerId,
        bin_id: binId,
        reason,
        status: 'received',
        result: null,
        result_reason: null,
        created_at: formatKst(Date.now()),
        processed_at: null,
      };
      inspections = [...inspections, request];
      return cloneInspection(request);
    },

    toProfile(account: MockAccount): MyProfile {
      return {
        login_id: account.user.login_id,
        display_name: account.user.display_name,
        email: account.profile.email,
        phone: account.profile.phone,
        role: account.user.role,
        status: account.profile.status,
        created_at: account.profile.created_at,
        registered_via: account.profile.registered_via,
      };
    },
  };
}

export const mockDb = createMockDb();
