/**
 * 목 서버의 메모리 상태: 계정 목록·세션 하나·점검 요청과 그 이력(S4 사용자 등록·S9 관리자 상태 변경이 함께 쓴다)·담당 구역·회원 이력(S5).
 * 실제 서버의 HttpOnly 쿠키 대신 메모리에 세션을 둔다.
 * 가입·내 정보 수정·비밀번호 변경·관리자 회원 관리는 이 메모리 계정에 반영된다.
 * 브라우저 새로고침이나 테스트 사이(reset)에 픽스처 값으로 초기화된다.
 */
import type {
  AccountStatus,
  AuthSession,
  InspectionRequestStatus,
  InspectionResult,
  MenuNode,
  MyProfile,
  RegisteredVia,
  Role,
  SignupRequest,
} from '../api/types';
import type { ProfileUpdateBody } from '../features/account/validation';
import { formatKst } from '../lib/kst';
import { stripLikeServer } from '../lib/strip';
import {
  mockAccounts,
  mockZoneAssignmentSeeds,
  type MockAccount,
} from './fixtures';
import { mockBins } from './dashboardData';
import {
  mockInspectionHistorySeeds,
  mockInspectionSeeds,
  type MockInspectionHistorySeed,
  type MockInspectionRequest,
} from './inspectionData';
import { mockHistorySeeds, type MockHistorySeed } from './memberHistoryData';
import { mockPermissions } from './permissionsData';
import { mockRawData } from './rawDataStore';
import { mockResults } from './resultsStore';

/** 액세스 토큰 수명(A4, 8시간) */
export const MOCK_ACCESS_TTL_MS = 8 * 60 * 60 * 1000;
/** 로그인부터 리프레시 토큰 최대 수명(A5, 24시간) */
export const MOCK_REFRESH_TTL_MS = 24 * 60 * 60 * 1000;

/** 실행 중 새로 만드는 계정 id의 시작 번호(`mock-user-NNNN`, 시드 번호와 겹치지 않게) */
const FIRST_CREATED_ACCOUNT_NUMBER = 1000;

interface MockSession {
  accountId: string;
  accessExpiresAtMs: number;
  refreshExpiresAtMs: number;
}

export interface SignInOptions {
  accessTtlMs?: number;
}

/** 저장된 회원 이력 한 건. 작업자 아이디·표시 이름은 조회할 때 계정에서 읽는다. */
export interface MockHistoryEntry {
  id: string;
  /** 같은 시각이면 나중에 남긴 것이 먼저 오도록 하는 순번 */
  seq: number;
  member_id: string;
  action: MockHistorySeed['action'];
  changed_fields: string[];
  previous_role: Role | null;
  new_role: Role | null;
  added_zone_ids: string[];
  removed_zone_ids: string[];
  actor_id: string | null;
  changed_at: string;
}

export interface CreateAccountOptions {
  /** self: 직접 가입(기본), admin: 관리자 등록 */
  registeredVia?: RegisteredVia;
  /** 관리자 등록의 작업자 계정 id */
  actorId?: string;
}

function cloneInspection(request: MockInspectionRequest): MockInspectionRequest {
  return { ...request };
}

/** 저장된 점검 요청 이력 한 건. seq는 같은 시각이면 먼저 남긴 것이 앞에 오도록 하는 순번이다. */
export interface MockInspectionHistoryEntry extends MockInspectionHistorySeed {
  seq: number;
}

function cloneInspectionHistory(): MockInspectionHistoryEntry[] {
  return mockInspectionHistorySeeds.map((seed, index) => ({ ...seed, seq: index + 1 }));
}

/** 관리자 상태 변경 값(검사는 부르는 쪽이 한다) */
export interface InspectionStatusUpdate {
  status: InspectionRequestStatus;
  result: InspectionResult | null;
  result_reason: string | null;
}

/** 픽스처를 복사하고 선택 항목(최근 변경 시각·잠금·삭제)을 채운다. */
function cloneAccount(account: MockAccount): MockAccount {
  return {
    user: { ...account.user },
    password: account.password,
    profile: {
      ...account.profile,
      updated_at: account.profile.updated_at ?? account.profile.created_at,
      locked: account.profile.locked ?? false,
      deleted_at: account.profile.deleted_at ?? null,
    },
  };
}

function cloneZoneSeeds(): Map<string, string[]> {
  return new Map(Object.entries(mockZoneAssignmentSeeds).map(([id, zoneIds]) => [id, [...zoneIds]]));
}

/** 아이디·이메일 중복은 대소문자를 무시하고 비교한다(A18). */
function sameIgnoringCase(a: string, b: string): boolean {
  return stripLikeServer(a).toLowerCase() === stripLikeServer(b).toLowerCase();
}

export function isDeletedAccount(account: MockAccount): boolean {
  return Boolean(account.profile.deleted_at);
}

const nowKst = () => formatKst(Date.now());

function createMockDb() {
  let accounts: MockAccount[] = mockAccounts.map(cloneAccount);
  let session: MockSession | null = null;
  let menuOverrides = new Map<Role, MenuNode[]>();
  let calls = new Map<string, number>();
  let bodies = new Map<string, unknown[]>();
  let createdCount = 0;
  let inspections: MockInspectionRequest[] = mockInspectionSeeds.map(cloneInspection);
  let inspectionCount = mockInspectionSeeds.length;
  let inspectionHistory: MockInspectionHistoryEntry[] = cloneInspectionHistory();
  let zoneAssignments = cloneZoneSeeds();
  let history: MockHistoryEntry[] = [];
  let historyCount = 0;

  function addHistory(seed: MockHistorySeed): MockHistoryEntry {
    historyCount += 1;
    const entry: MockHistoryEntry = {
      id: `mock-history-${String(historyCount).padStart(4, '0')}`,
      seq: historyCount,
      member_id: seed.member_id,
      action: seed.action,
      changed_fields: [...(seed.changed_fields ?? [])],
      previous_role: seed.previous_role ?? null,
      new_role: seed.new_role ?? null,
      added_zone_ids: [...(seed.added_zone_ids ?? [])],
      removed_zone_ids: [...(seed.removed_zone_ids ?? [])],
      actor_id: seed.actor_id,
      changed_at: seed.changed_at,
    };
    history = [...history, entry];
    return entry;
  }

  function resetHistory(): void {
    history = [];
    historyCount = 0;
    for (const seed of mockHistorySeeds) addHistory(seed);
  }
  resetHistory();

  function accountById(id: string): MockAccount | null {
    return accounts.find((account) => account.user.id === id) ?? null;
  }

  function requireAccount(id: string): MockAccount {
    const account = accountById(id);
    if (!account) throw new Error(`없는 목 계정입니다: ${id}`);
    return account;
  }

  function findByLoginId(loginId: string): MockAccount | null {
    return accounts.find((account) => sameIgnoringCase(account.user.login_id, loginId)) ?? null;
  }

  function sessionAccount(): MockAccount | null {
    if (!session || Date.now() >= session.accessExpiresAtMs) return null;
    const account = accountById(session.accountId);
    // 매 요청 활성·삭제 여부를 확인한다(A13).
    return account && account.profile.status === 'active' && !isDeletedAccount(account)
      ? account
      : null;
  }

  /** 그 계정의 로그인(목은 세션 하나)을 끝낸다. */
  function endSessionsOf(accountId: string): void {
    if (session?.accountId === accountId) session = null;
  }

  function touch(account: MockAccount): void {
    account.profile.updated_at = nowKst();
  }

  function applyProfileChanges(account: MockAccount, changes: Partial<ProfileUpdateBody>): string[] {
    const changed: string[] = [];
    if (changes.display_name !== undefined && changes.display_name !== account.user.display_name) {
      account.user.display_name = changes.display_name;
      changed.push('display_name');
    }
    if (changes.email !== undefined && changes.email !== account.profile.email) {
      account.profile.email = changes.email;
      changed.push('email');
    }
    if (changes.phone !== undefined && changes.phone !== account.profile.phone) {
      account.profile.phone = changes.phone;
      changed.push('phone');
    }
    if (changed.length > 0) touch(account);
    return changed;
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
      inspectionHistory = cloneInspectionHistory();
      zoneAssignments = cloneZoneSeeds();
      resetHistory();
      mockPermissions.reset();
      mockResults.reset();
      mockRawData.reset();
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

    /** 메모리 계정 전체(삭제한 계정 포함, 현재 값). 읽기 전용으로 쓴다. */
    allAccounts(): readonly MockAccount[] {
      return accounts;
    },

    /** id의 메모리 계정(삭제한 계정 포함). 없으면 null */
    accountById(id: string): MockAccount | null {
      return accountById(id);
    },

    /** 메모리 계정(현재 값). 아이디는 대소문자를 무시한다. */
    findAccountByLoginId(loginId: string): MockAccount | null {
      return findByLoginId(loginId);
    },

    /**
     * 아이디·비밀번호가 맞는 활성 계정. 잠긴·비활성·삭제 계정은 null이다(모두 같은 401).
     * 영역(역할) 확인은 로그인 핸들러가 한다.
     */
    authenticate(loginId: string, password: string): MockAccount | null {
      const account = findByLoginId(loginId);
      if (
        !account ||
        account.password !== password ||
        account.profile.status !== 'active' ||
        account.profile.locked === true ||
        isDeletedAccount(account)
      ) {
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

    /**
     * 역할의 내 메뉴. 테스트 재정의(setMenus)가 없으면 권한 저장소(permissionsData.ts)에서 백엔드 `my_menus`와 같게
     * 계산한다. 목의 권한 판정(회원 관리·수거함·권한 관리 등)도 이 값을 쓴다.
     */
    menusFor(role: Role): MenuNode[] {
      return menuOverrides.get(role) ?? mockPermissions.myMenus(role);
    },

    /** 권한 회수·메뉴 비활성 상황을 흉내 낸다(권한 저장소보다 우선한다). */
    setMenus(role: Role, menus: MenuNode[]): void {
      menuOverrides.set(role, menus);
    },

    /** 아이디 중복. 삭제한 계정의 아이디도 다시 쓸 수 없다(소프트 삭제, K5). */
    isLoginIdTaken(loginId: string): boolean {
      return accounts.some((account) => sameIgnoringCase(account.user.login_id, loginId));
    },

    /** 이메일 중복(삭제한 계정 포함). 내 정보·회원 정보 수정에서는 대상 본인(exceptAccountId)을 뺀다. */
    isEmailTaken(email: string, exceptAccountId?: string): boolean {
      return accounts.some(
        (account) =>
          account.user.id !== exceptAccountId && sameIgnoringCase(account.profile.email, email),
      );
    },

    /**
     * 가입·관리자 등록: user 역할·활성으로 만들고(정규화한 값을 받는다) 생성 이력을 남긴다.
     * 직접 가입은 `signup`(작업자 본인), 관리자 등록은 `admin_create`(작업자 actorId)이다.
     */
    createAccount(request: SignupRequest, options: CreateAccountOptions = {}): MockAccount {
      createdCount += 1;
      const registeredVia = options.registeredVia ?? 'self';
      const now = nowKst();
      const account: MockAccount = {
        user: {
          id: `mock-user-${String(FIRST_CREATED_ACCOUNT_NUMBER + createdCount).padStart(4, '0')}`,
          login_id: request.login_id,
          display_name: request.display_name,
          role: 'user',
          must_change_password: false,
        },
        password: request.password,
        profile: {
          email: request.email,
          phone: request.phone ?? null,
          status: 'active',
          created_at: now,
          registered_via: registeredVia,
          updated_at: now,
          locked: false,
          deleted_at: null,
        },
      };
      accounts = [...accounts, account];
      addHistory({
        member_id: account.user.id,
        action: registeredVia === 'self' ? 'signup' : 'admin_create',
        actor_id: registeredVia === 'self' ? account.user.id : (options.actorId ?? null),
        changed_at: now,
      });
      return account;
    },

    /**
     * 보낸 항목만 바꾸고 실제로 바뀐 항목 이름을 돌려준다(display_name·email·phone 순).
     * phone이 null이면 삭제한다. 바뀐 것이 있으면 최근 변경 시각을 바꾼다. 이력은 부르는 쪽이 남긴다.
     */
    applyProfileChanges(accountId: string, changes: Partial<ProfileUpdateBody>): string[] {
      return applyProfileChanges(requireAccount(accountId), changes);
    },

    /** 내 정보 수정(본인). 바뀐 항목이 있으면 `update_profile` 이력을 남긴다. */
    updateProfile(accountId: string, request: ProfileUpdateBody): MockAccount {
      const account = requireAccount(accountId);
      const changed = applyProfileChanges(account, request);
      if (changed.length > 0) {
        addHistory({
          member_id: accountId,
          action: 'update_profile',
          changed_fields: changed,
          actor_id: accountId,
          changed_at: nowKst(),
        });
      }
      return account;
    },

    /** 비밀번호를 바꾼다. 임시 비밀번호 변경이면 must_change_password도 끈다. */
    setPassword(accountId: string, password: string, options: { clearMustChange?: boolean } = {}): void {
      const account = requireAccount(accountId);
      account.password = password;
      if (options.clearMustChange) account.user.must_change_password = false;
      touch(account);
    },

    /** 관리자 임시 비밀번호 발급(A15): 비밀번호를 바꾸고 변경 필요 표시를 켜고 잠금을 푼다. */
    issueTemporaryPassword(accountId: string, password: string): void {
      const account = requireAccount(accountId);
      account.password = password;
      account.user.must_change_password = true;
      account.profile.locked = false;
      touch(account);
    },

    /** 활성·비활성. 비활성화하면 그 계정의 로그인을 끝낸다(다시 활성화해도 되살아나지 않는다). */
    setStatus(accountId: string, status: AccountStatus): void {
      const account = requireAccount(accountId);
      account.profile.status = status;
      if (status === 'inactive') endSessionsOf(accountId);
      touch(account);
    },

    setRole(accountId: string, role: Role): void {
      const account = requireAccount(accountId);
      account.user.role = role;
      touch(account);
    },

    /** 소프트 삭제(deleted_at만 표시)하고 그 계정의 로그인을 끝낸다. */
    softDelete(accountId: string): void {
      const account = requireAccount(accountId);
      account.profile.deleted_at = nowKst();
      endSessionsOf(accountId);
    },

    /** 로그인 잠금 상태를 바꾼다(테스트 준비용). */
    setLocked(accountId: string, locked: boolean): void {
      requireAccount(accountId).profile.locked = locked;
    },

    /** 계정의 담당 구역(zone_id 오름차순 복사본). 없으면 빈 배열 */
    zoneIdsOf(accountId: string): string[] {
      return [...(zoneAssignments.get(accountId) ?? [])].sort();
    },

    /** 담당 구역 전체 교체(정렬해 저장한다). */
    setZoneIds(accountId: string, zoneIds: readonly string[]): void {
      if (zoneIds.length === 0) zoneAssignments.delete(accountId);
      else zoneAssignments.set(accountId, [...zoneIds].sort());
    },

    /** 회원 이력 한 건을 남긴다. */
    addHistory(seed: MockHistorySeed): MockHistoryEntry {
      return addHistory(seed);
    },

    /** 회원 이력(최신순: 시각 역순, 같으면 나중에 남긴 것 먼저). 복사본을 돌려준다. */
    historyOf(accountId: string): MockHistoryEntry[] {
      return history
        .filter((entry) => entry.member_id === accountId)
        .sort((a, b) => (a.changed_at === b.changed_at ? b.seq - a.seq : a.changed_at < b.changed_at ? 1 : -1))
        .map((entry) => ({ ...entry }));
    },

    /** 점검 요청 전체(모든 사용자, 등록 순). 복사본을 돌려준다. */
    inspectionRequests(): MockInspectionRequest[] {
      return inspections.map(cloneInspection);
    },

    /** id의 점검 요청 복사본. 없으면 null */
    inspectionRequestById(requestId: string): MockInspectionRequest | null {
      const request = inspections.find((item) => item.request_id === requestId);
      return request ? cloneInspection(request) : null;
    },

    /**
     * 점검 요청을 접수 상태(version 1)로 등록하고 등록 이력(CREATE)을 남긴다(검사는 핸들러가 한다).
     * 구역은 요청 당시 수거함의 구역이다.
     */
    createInspectionRequest(ownerId: string, binId: string, reason: string): MockInspectionRequest {
      inspectionCount += 1;
      const now = formatKst(Date.now());
      const request: MockInspectionRequest = {
        request_id: `mock-ir-${String(inspectionCount).padStart(4, '0')}`,
        owner_id: ownerId,
        bin_id: binId,
        zone_id: mockBins.find((bin) => bin.bin_id === binId)?.zone_id ?? '',
        reason,
        status: 'received',
        result: null,
        result_reason: null,
        created_at: now,
        processed_at: null,
        version: 1,
        updated_at: now,
        processed_by: null,
      };
      inspections = [...inspections, request];
      inspectionHistory = [
        ...inspectionHistory,
        {
          request_id: request.request_id,
          action: 'CREATE',
          from_status: null,
          to_status: 'received',
          result: null,
          reason,
          version: 1,
          actor_id: ownerId,
          created_at: now,
          seq: inspectionHistory.length + 1,
        },
      ];
      return cloneInspection(request);
    },

    /**
     * 관리자 상태 변경(검사는 핸들러가 한다): 상태·결과·사유를 바꾸고 version을 1 올리며 updated_at·processed_at =
     * 지금, processed_by = 작업자로 쓰고 이력(STATUS_CHANGE)을 남긴다. 없는 요청이면 null
     */
    changeInspectionStatus(
      requestId: string,
      actorId: string,
      update: InspectionStatusUpdate,
    ): MockInspectionRequest | null {
      const request = inspections.find((item) => item.request_id === requestId);
      if (!request) return null;
      const now = formatKst(Date.now());
      const fromStatus = request.status;
      request.status = update.status;
      request.result = update.result;
      request.result_reason = update.result_reason;
      request.version += 1;
      request.updated_at = now;
      request.processed_at = now;
      request.processed_by = actorId;
      inspectionHistory = [
        ...inspectionHistory,
        {
          request_id: requestId,
          action: 'STATUS_CHANGE',
          from_status: fromStatus,
          to_status: update.status,
          result: update.result,
          reason: update.result_reason,
          version: request.version,
          actor_id: actorId,
          created_at: now,
          seq: inspectionHistory.length + 1,
        },
      ];
      return cloneInspection(request);
    },

    /** 요청 이력(오래된 순: 시각 → 남긴 순서). 복사본을 돌려준다. */
    inspectionHistoryOf(requestId: string): MockInspectionHistoryEntry[] {
      return inspectionHistory
        .filter((entry) => entry.request_id === requestId)
        .sort((a, b) => (a.created_at === b.created_at ? a.seq - b.seq : a.created_at < b.created_at ? -1 : 1))
        .map((entry) => ({ ...entry }));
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
