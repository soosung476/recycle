/**
 * 관리자 회원 관리·구역 목 서버(S5). 백엔드 계약(feature/backend '관리자 회원 관리'·'별도 데이터 관리·구역·담당 구역')을
 * 흉내 낸다. 계정·담당 구역·이력은 메모리 상태(db.ts)이고 reset()으로 시드로 돌아간다.
 *
 * - 관리자 3역할만 쓰고(user 403) 메뉴 admin_members의 기능 실행권을 확인한다(인증·권한은 handlers.ts).
 * - 회원 ID는 `mock-user-NNNN` 또는 UUID 형식이다. 둘 다 아니면 400 `field: member_id`, 없거나 삭제면 404.
 * - 바꾸는 API의 검사 순서: 404 → 409 LAST_SUPER_ADMIN(비활성화·삭제·역할 변경) → 403 → 같은 값이면 변경·이력 없이 200.
 * - 목록은 이메일·휴대전화를 가리고(O2) 가입일 최신순(같으면 아이디 오름차순)이다.
 *
 * 테스트는 이 계산 함수를 그대로 쓰지 않고 시드(fixtures.ts)에서 기대값을 따로 계산한다.
 */
import type {
  AccountStatus,
  AdminMemberDetail,
  AdminMemberItem,
  MemberHistoryItem,
  MemberZonesResponse,
  PageResponse,
  Role,
  TemporaryPasswordResponse,
  ZoneListResponse,
} from '../api/types';
import { validateDisplayName, validateEmail, validatePhone, validateSignup } from '../features/account/validation';
import { canManageRole, checkMemberKeyword, isRole, ROLE_LEVELS } from '../features/members/memberRules';
import { formatKst } from '../lib/kst';
import { stripLikeServer } from '../lib/strip';
import { mockBins, mockZones } from './dashboardData';
import type { MockDashboardOutcome } from './dashboardMock';
import { isDeletedAccount, mockDb } from './db';
import type { MockAccount } from './fixtures';

export type MockOutcome<T> = MockDashboardOutcome<T>;

const MAX_PAGE = 100_000;
const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 20;
const ZONE_IDS_MAX = 200;
const ZONE_ID_MAX_LENGTH = 50;

/** 임시 비밀번호: 헷갈리는 문자(0·O·o·1·l·I)를 뺀 영문 대소문자·숫자 16자(A15) */
export const TEMPORARY_PASSWORD_LENGTH = 16;
const TEMPORARY_PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';

const MOCK_MEMBER_ID_PATTERN = /^mock-user-\d{4}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const MEMBER_ERRORS = {
  notFound: { code: 'NOT_FOUND', message: '회원을 찾을 수 없습니다.' },
  lastSuperAdmin: {
    code: 'LAST_SUPER_ADMIN',
    message: '마지막 활성 최고관리자는 비활성화·삭제하거나 역할을 바꿀 수 없습니다.',
  },
  notManageable: { code: 'FORBIDDEN', message: '자기보다 낮은 역할의 회원만 바꿀 수 있습니다.' },
  roleTooHigh: { code: 'FORBIDDEN', message: '자기보다 낮은 역할만 줄 수 있습니다.' },
  roleNotAssignable: {
    code: 'ROLE_NOT_ASSIGNABLE',
    message: '최고관리자 역할은 줄 수 없습니다.',
    field: 'role',
  },
  zoneAssignmentNotAllowed: {
    code: 'ZONE_ASSIGNMENT_NOT_ALLOWED',
    message: '담당 구역은 사용자 역할 회원에게만 배정할 수 있습니다.',
  },
  duplicateLoginId: { code: 'DUPLICATE_LOGIN_ID', message: '이미 사용 중인 아이디입니다.', field: 'login_id' },
  duplicateEmail: { code: 'DUPLICATE_EMAIL', message: '이미 사용 중인 이메일입니다.', field: 'email' },
} as const;

const INVALID_MEMBER_ID_MESSAGE = '회원 ID 형식이 올바르지 않습니다.';
const UNKNOWN_FIELD_MESSAGE = '알 수 없는 항목입니다.';
const INVALID_VALUE_MESSAGE = '올바른 값을 입력하세요.';
const ZONE_IDS_INVALID_MESSAGE = '구역 ID 목록이 올바르지 않습니다.';
const ZONE_IDS_DUPLICATED_MESSAGE = '같은 구역을 두 번 넣을 수 없습니다.';
const ZONE_IDS_UNKNOWN_MESSAGE = '구역 목록에 없는 zone_id가 있습니다.';

function ok<T>(data: T): MockOutcome<T> {
  return { ok: true, data };
}

function fail<T>(status: number, body: { code: string; message: string; field?: string }): MockOutcome<T> {
  return { ok: false, status, body: { ...body } };
}

function validationError<T>(field: string, message: string = INVALID_VALUE_MESSAGE): MockOutcome<T> {
  return fail(400, { code: 'VALIDATION_ERROR', message, field });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 본문이 객체이고 허용한 항목만 있는지. 아니면 400(첫 알 수 없는 항목을 field로). */
function checkBody<T>(body: unknown, allowed: readonly string[]): MockOutcome<T> | null {
  if (!isRecord(body)) return validationError('body', INVALID_VALUE_MESSAGE);
  const unknown = Object.keys(body).find((key) => !allowed.includes(key));
  return unknown ? validationError(unknown, UNKNOWN_FIELD_MESSAGE) : null;
}

/** page·size: 없으면 기본값, 있으면 정수 범위(page 1~100000, size 1~100) */
function readPage(body: Record<string, unknown>): MockOutcome<{ page: number; size: number }> {
  const page = body.page ?? 1;
  const size = body.size ?? DEFAULT_PAGE_SIZE;
  if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > MAX_PAGE) {
    return validationError('page');
  }
  if (typeof size !== 'number' || !Number.isInteger(size) || size < 1 || size > MAX_PAGE_SIZE) {
    return validationError('size');
  }
  return ok({ page, size });
}

function pageOf<T>(rows: readonly T[], page: number, size: number): PageResponse<T> {
  return { items: rows.slice((page - 1) * size, page * size), total: rows.length, page, size };
}

/* ───── 가림(O2) ───── */

/** 이메일: 로컬부 앞 2글자(로컬부가 2자 이하면 1글자) + `***` + `@도메인` */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 0) return '***';
  const local = email.slice(0, at);
  const keep = local.length > 2 ? 2 : 1;
  return `${local.slice(0, keep)}***${email.slice(at)}`;
}

/** 휴대전화(숫자만): 앞 3자리 + 가운데 `*` + 뒤 4자리. 없으면 null */
export function maskPhone(phone: string | null): string | null {
  if (phone === null) return null;
  const hidden = phone.length - 7;
  if (hidden <= 0) return '*'.repeat(phone.length);
  return `${phone.slice(0, 3)}${'*'.repeat(hidden)}${phone.slice(-4)}`;
}

/* ───── 응답 ───── */

function manageableBy(requester: MockAccount, target: MockAccount): boolean {
  return canManageRole(requester.user.role, target.user.role);
}

function toItem(account: MockAccount, requester: MockAccount): AdminMemberItem {
  return {
    id: account.user.id,
    login_id: account.user.login_id,
    display_name: account.user.display_name,
    email: maskEmail(account.profile.email),
    phone: maskPhone(account.profile.phone),
    role: account.user.role,
    status: account.profile.status,
    registered_via: account.profile.registered_via,
    created_at: account.profile.created_at,
    manageable: manageableBy(requester, account),
  };
}

export function toMemberDetail(account: MockAccount, requester: MockAccount): AdminMemberDetail {
  return {
    id: account.user.id,
    login_id: account.user.login_id,
    display_name: account.user.display_name,
    email: account.profile.email,
    phone: account.profile.phone,
    role: account.user.role,
    status: account.profile.status,
    registered_via: account.profile.registered_via,
    created_at: account.profile.created_at,
    updated_at: account.profile.updated_at ?? account.profile.created_at,
    must_change_password: account.user.must_change_password,
    locked: account.profile.locked === true,
    manageable: manageableBy(requester, account),
  };
}

/* ───── 대상 확인 ───── */

export function isValidMemberId(memberId: string): boolean {
  return MOCK_MEMBER_ID_PATTERN.test(memberId) || UUID_PATTERN.test(memberId);
}

function checkMemberId<T>(memberId: string): MockOutcome<T> | null {
  return isValidMemberId(memberId) ? null : validationError('member_id', INVALID_MEMBER_ID_MESSAGE);
}

/** 삭제되지 않은 대상 회원. 없거나 삭제면 404 */
function liveTarget(memberId: string): MockAccount | null {
  const account = mockDb.accountById(memberId);
  return account && !isDeletedAccount(account) ? account : null;
}

/** 대상이 마지막 활성(삭제되지 않은) 최고관리자인지 */
function isLastActiveSuperAdmin(target: MockAccount): boolean {
  if (target.user.role !== 'super_admin' || target.profile.status !== 'active') return false;
  const activeSuperAdmins = mockDb
    .allAccounts()
    .filter(
      (account) =>
        account.user.role === 'super_admin' &&
        account.profile.status === 'active' &&
        !isDeletedAccount(account),
    );
  return activeSuperAdmins.length <= 1;
}

const nowKst = () => formatKst(Date.now());

/* ───── 검색·상세 ───── */

const SEARCH_FIELDS = ['keyword', 'role', 'status', 'page', 'size'] as const;
const STATUSES: readonly AccountStatus[] = ['active', 'inactive'];

/** POST /api/v1/admin/members/search */
export function searchMembers(requester: MockAccount, body: unknown): MockOutcome<PageResponse<AdminMemberItem>> {
  const bodyError = checkBody<PageResponse<AdminMemberItem>>(body, SEARCH_FIELDS);
  if (bodyError) return bodyError;
  const record = body as Record<string, unknown>;

  let keyword: string | null = null;
  if (record.keyword !== undefined && record.keyword !== null) {
    if (typeof record.keyword !== 'string') return validationError('keyword');
    const check = checkMemberKeyword(record.keyword);
    if (!check.ok) return validationError('keyword', check.error);
    keyword = check.value;
  }
  const role = record.role ?? null;
  if (role !== null && !isRole(role)) return validationError('role');
  const status = record.status ?? null;
  if (status !== null && !STATUSES.includes(status as AccountStatus)) return validationError('status');
  const paging = readPage(record);
  if (!paging.ok) return paging;

  const needle = keyword?.toLowerCase() ?? null;
  const rows = mockDb
    .allAccounts()
    .filter((account) => !isDeletedAccount(account))
    .filter(
      (account) =>
        needle === null ||
        account.user.login_id.toLowerCase().includes(needle) ||
        account.user.display_name.toLowerCase().includes(needle),
    )
    .filter((account) => role === null || account.user.role === role)
    .filter((account) => status === null || account.profile.status === status)
    .sort((a, b) => {
      if (a.profile.created_at !== b.profile.created_at) {
        return a.profile.created_at < b.profile.created_at ? 1 : -1;
      }
      return a.user.login_id < b.user.login_id ? -1 : a.user.login_id > b.user.login_id ? 1 : 0;
    })
    .map((account) => toItem(account, requester));
  return ok(pageOf(rows, paging.data.page, paging.data.size));
}

/** GET /api/v1/admin/members/{id} */
export function memberDetail(requester: MockAccount, memberId: string): MockOutcome<AdminMemberDetail> {
  const idError = checkMemberId<AdminMemberDetail>(memberId);
  if (idError) return idError;
  const target = liveTarget(memberId);
  if (!target) return fail(404, MEMBER_ERRORS.notFound);
  return ok(toMemberDetail(target, requester));
}

/* ───── 등록·수정 ───── */

const CREATE_FIELDS = ['login_id', 'display_name', 'email', 'phone', 'password', 'password_confirm'] as const;

function stringOf(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === 'string' ? value : '';
}

/** POST /api/v1/admin/members → 201 상세. 가입과 같은 검증·중복 기준, user·관리자 등록·활성 */
export function createMember(requester: MockAccount, body: unknown): MockOutcome<AdminMemberDetail> {
  const bodyError = checkBody<AdminMemberDetail>(body, CREATE_FIELDS);
  if (bodyError) return bodyError;
  const record = body as Record<string, unknown>;
  const result = validateSignup({
    login_id: stringOf(record, 'login_id'),
    display_name: stringOf(record, 'display_name'),
    email: stringOf(record, 'email'),
    phone: stringOf(record, 'phone'),
    password: stringOf(record, 'password'),
    password_confirm: stringOf(record, 'password_confirm'),
  });
  if (!result.ok) {
    const [field, message] = Object.entries(result.errors)[0] as [string, string];
    return validationError(field, message);
  }
  if (mockDb.isLoginIdTaken(result.value.login_id)) return fail(409, MEMBER_ERRORS.duplicateLoginId);
  if (mockDb.isEmailTaken(result.value.email)) return fail(409, MEMBER_ERRORS.duplicateEmail);
  const created = mockDb.createAccount(result.value, {
    registeredVia: 'admin',
    actorId: requester.user.id,
  });
  return ok(toMemberDetail(created, requester));
}

const UPDATE_FIELDS = ['display_name', 'email', 'phone'] as const;

/** PATCH /api/v1/admin/members/{id}: 보낸 항목만 바꾼다. phone이 null·빈 값이면 삭제 */
export function updateMember(
  requester: MockAccount,
  memberId: string,
  body: unknown,
): MockOutcome<AdminMemberDetail> {
  const idError = checkMemberId<AdminMemberDetail>(memberId);
  if (idError) return idError;
  const bodyError = checkBody<AdminMemberDetail>(body, UPDATE_FIELDS);
  if (bodyError) return bodyError;
  const record = body as Record<string, unknown>;

  const changes: { display_name?: string; email?: string; phone?: string | null } = {};
  if ('display_name' in record) {
    if (typeof record.display_name !== 'string') return validationError('display_name');
    const check = validateDisplayName(record.display_name);
    if (!check.ok) return validationError('display_name', check.error);
    changes.display_name = check.value;
  }
  if ('email' in record) {
    if (typeof record.email !== 'string') return validationError('email');
    const check = validateEmail(record.email);
    if (!check.ok) return validationError('email', check.error);
    changes.email = check.value;
  }
  if ('phone' in record) {
    if (record.phone !== null && typeof record.phone !== 'string') return validationError('phone');
    const check = validatePhone(record.phone ?? '');
    if (!check.ok) return validationError('phone', check.error);
    changes.phone = check.value;
  }

  const target = liveTarget(memberId);
  if (!target) return fail(404, MEMBER_ERRORS.notFound);
  if (!manageableBy(requester, target)) return fail(403, MEMBER_ERRORS.notManageable);
  if (changes.email !== undefined && mockDb.isEmailTaken(changes.email, target.user.id)) {
    return fail(409, MEMBER_ERRORS.duplicateEmail);
  }
  const changed = mockDb.applyProfileChanges(target.user.id, changes);
  if (changed.length > 0) {
    mockDb.addHistory({
      member_id: target.user.id,
      action: 'admin_update_profile',
      changed_fields: changed,
      actor_id: requester.user.id,
      changed_at: nowKst(),
    });
  }
  return ok(toMemberDetail(target, requester));
}

/** PUT /api/v1/admin/members/{id}/status */
export function changeMemberStatus(
  requester: MockAccount,
  memberId: string,
  body: unknown,
): MockOutcome<AdminMemberDetail> {
  const idError = checkMemberId<AdminMemberDetail>(memberId);
  if (idError) return idError;
  const bodyError = checkBody<AdminMemberDetail>(body, ['status']);
  if (bodyError) return bodyError;
  const status = (body as Record<string, unknown>).status;
  if (!STATUSES.includes(status as AccountStatus)) return validationError('status');
  const next = status as AccountStatus;

  const target = liveTarget(memberId);
  if (!target) return fail(404, MEMBER_ERRORS.notFound);
  if (next === 'inactive' && isLastActiveSuperAdmin(target)) return fail(409, MEMBER_ERRORS.lastSuperAdmin);
  if (!manageableBy(requester, target)) return fail(403, MEMBER_ERRORS.notManageable);
  if (target.profile.status === next) return ok(toMemberDetail(target, requester));

  mockDb.setStatus(target.user.id, next);
  mockDb.addHistory({
    member_id: target.user.id,
    action: next === 'active' ? 'activate' : 'deactivate',
    changed_fields: ['status'],
    actor_id: requester.user.id,
    changed_at: nowKst(),
  });
  return ok(toMemberDetail(target, requester));
}

/**
 * PUT /api/v1/admin/members/{id}/role. super_admin 부여는 대상과 무관하게 400 ROLE_NOT_ASSIGNABLE(백엔드와 같다).
 * 사용자를 관리자 역할로 바꾸면 담당 구역을 모두 해제하고 assign_zones 이력도 남긴다.
 */
export function changeMemberRole(
  requester: MockAccount,
  memberId: string,
  body: unknown,
): MockOutcome<AdminMemberDetail> {
  const idError = checkMemberId<AdminMemberDetail>(memberId);
  if (idError) return idError;
  const bodyError = checkBody<AdminMemberDetail>(body, ['role']);
  if (bodyError) return bodyError;
  const role = (body as Record<string, unknown>).role;
  if (!isRole(role)) return validationError('role');
  if (role === 'super_admin') return fail(400, MEMBER_ERRORS.roleNotAssignable);

  const target = liveTarget(memberId);
  if (!target) return fail(404, MEMBER_ERRORS.notFound);
  if (isLastActiveSuperAdmin(target)) return fail(409, MEMBER_ERRORS.lastSuperAdmin);
  if (!manageableBy(requester, target)) return fail(403, MEMBER_ERRORS.notManageable);
  if (ROLE_LEVELS[role] >= ROLE_LEVELS[requester.user.role]) return fail(403, MEMBER_ERRORS.roleTooHigh);
  const previous: Role = target.user.role;
  if (previous === role) return ok(toMemberDetail(target, requester));

  const now = nowKst();
  mockDb.setRole(target.user.id, role);
  mockDb.addHistory({
    member_id: target.user.id,
    action: 'change_role',
    changed_fields: ['role'],
    previous_role: previous,
    new_role: role,
    actor_id: requester.user.id,
    changed_at: now,
  });
  const released = mockDb.zoneIdsOf(target.user.id);
  if (role !== 'user' && released.length > 0) {
    mockDb.setZoneIds(target.user.id, []);
    mockDb.addHistory({
      member_id: target.user.id,
      action: 'assign_zones',
      changed_fields: ['zones'],
      removed_zone_ids: released,
      actor_id: requester.user.id,
      changed_at: now,
    });
  }
  return ok(toMemberDetail(target, requester));
}

/** DELETE /api/v1/admin/members/{id} → 204. 소프트 삭제하고 그 회원의 로그인을 끝낸다. */
export function deleteMember(requester: MockAccount, memberId: string): MockOutcome<null> {
  const idError = checkMemberId<null>(memberId);
  if (idError) return idError;
  const target = liveTarget(memberId);
  if (!target) return fail(404, MEMBER_ERRORS.notFound);
  if (isLastActiveSuperAdmin(target)) return fail(409, MEMBER_ERRORS.lastSuperAdmin);
  if (!manageableBy(requester, target)) return fail(403, MEMBER_ERRORS.notManageable);
  mockDb.softDelete(target.user.id);
  mockDb.addHistory({
    member_id: target.user.id,
    action: 'delete',
    actor_id: requester.user.id,
    changed_at: nowKst(),
  });
  return ok(null);
}

/** 헷갈리는 문자를 뺀 16자 임시 비밀번호 */
export function generateTemporaryPassword(): string {
  const random = new Uint32Array(TEMPORARY_PASSWORD_LENGTH);
  crypto.getRandomValues(random);
  return Array.from(random, (value) => TEMPORARY_PASSWORD_ALPHABET[value % TEMPORARY_PASSWORD_ALPHABET.length]).join('');
}

/** POST /api/v1/admin/members/{id}/temporary-password: 변경 필요 표시를 켜고 잠금을 푼다(A15). */
export function issueTemporaryPassword(
  requester: MockAccount,
  memberId: string,
): MockOutcome<TemporaryPasswordResponse> {
  const idError = checkMemberId<TemporaryPasswordResponse>(memberId);
  if (idError) return idError;
  const target = liveTarget(memberId);
  if (!target) return fail(404, MEMBER_ERRORS.notFound);
  if (!manageableBy(requester, target)) return fail(403, MEMBER_ERRORS.notManageable);
  const temporary = generateTemporaryPassword();
  mockDb.issueTemporaryPassword(target.user.id, temporary);
  mockDb.addHistory({
    member_id: target.user.id,
    action: 'issue_temporary_password',
    changed_fields: ['password'],
    actor_id: requester.user.id,
    changed_at: nowKst(),
  });
  return ok({ temporary_password: temporary });
}

/* ───── 이력 ───── */

/** POST /api/v1/admin/members/{id}/history: 최신순. 삭제한 회원의 이력도 준다(없는 ID는 404). */
export function memberHistory(memberId: string, body: unknown): MockOutcome<PageResponse<MemberHistoryItem>> {
  const idError = checkMemberId<PageResponse<MemberHistoryItem>>(memberId);
  if (idError) return idError;
  const bodyError = checkBody<PageResponse<MemberHistoryItem>>(body, ['page', 'size']);
  if (bodyError) return bodyError;
  const paging = readPage(body as Record<string, unknown>);
  if (!paging.ok) return paging;
  if (!mockDb.accountById(memberId)) return fail(404, MEMBER_ERRORS.notFound);

  const rows = mockDb.historyOf(memberId).map((entry): MemberHistoryItem => {
    const actor = entry.actor_id ? mockDb.accountById(entry.actor_id) : null;
    return {
      id: entry.id,
      action: entry.action,
      changed_fields: entry.changed_fields,
      previous_role: entry.previous_role,
      new_role: entry.new_role,
      added_zone_ids: entry.added_zone_ids,
      removed_zone_ids: entry.removed_zone_ids,
      changed_by_login_id: actor?.user.login_id ?? null,
      changed_by_display_name: actor?.user.display_name ?? null,
      changed_at: entry.changed_at,
    };
  });
  return ok(pageOf(rows, paging.data.page, paging.data.size));
}

/* ───── 구역·담당 구역 ───── */

/** GET /api/v1/admin/zones: 15개 구역(zone_id 순)과 구역별 수거함 수 */
export function adminZones(): ZoneListResponse {
  return {
    zones: [...mockZones]
      .sort((a, b) => (a.zone_id < b.zone_id ? -1 : 1))
      .map((zone) => ({
        zone_id: zone.zone_id,
        zone_name: zone.zone_name,
        bin_count: mockBins.filter((bin) => bin.zone_id === zone.zone_id).length,
      })),
  };
}

function memberZonesOf(memberId: string): MemberZonesResponse {
  const assigned = new Set(mockDb.zoneIdsOf(memberId));
  return {
    zones: mockZones
      .filter((zone) => assigned.has(zone.zone_id))
      .map(({ zone_id, zone_name }) => ({ zone_id, zone_name })),
  };
}

/** GET /api/v1/admin/members/{id}/zones */
export function memberZones(memberId: string): MockOutcome<MemberZonesResponse> {
  const idError = checkMemberId<MemberZonesResponse>(memberId);
  if (idError) return idError;
  if (!liveTarget(memberId)) return fail(404, MEMBER_ERRORS.notFound);
  return ok(memberZonesOf(memberId));
}

/**
 * PUT /api/v1/admin/members/{id}/zones: 전체 교체(빈 배열이면 모두 해제).
 * 형식·중복은 본문 검사(400 zone_ids), 그 뒤 404 → 403 → ZONE_ASSIGNMENT_NOT_ALLOWED → 없는 zone_id(400 zone_ids).
 * 같은 구성이면 변경·이력 없이 200.
 */
export function assignMemberZones(
  requester: MockAccount,
  memberId: string,
  body: unknown,
): MockOutcome<MemberZonesResponse> {
  const idError = checkMemberId<MemberZonesResponse>(memberId);
  if (idError) return idError;
  const bodyError = checkBody<MemberZonesResponse>(body, ['zone_ids']);
  if (bodyError) return bodyError;
  const raw = (body as Record<string, unknown>).zone_ids;
  if (!Array.isArray(raw) || raw.length > ZONE_IDS_MAX || raw.some((value) => typeof value !== 'string')) {
    return validationError('zone_ids', ZONE_IDS_INVALID_MESSAGE);
  }
  const zoneIds = (raw as string[]).map((value) => stripLikeServer(value));
  if (zoneIds.some((value) => value === '' || value.length > ZONE_ID_MAX_LENGTH)) {
    return validationError('zone_ids', ZONE_IDS_INVALID_MESSAGE);
  }
  if (new Set(zoneIds).size !== zoneIds.length) return validationError('zone_ids', ZONE_IDS_DUPLICATED_MESSAGE);

  const target = liveTarget(memberId);
  if (!target) return fail(404, MEMBER_ERRORS.notFound);
  if (!manageableBy(requester, target)) return fail(403, MEMBER_ERRORS.notManageable);
  if (target.user.role !== 'user') return fail(400, MEMBER_ERRORS.zoneAssignmentNotAllowed);
  const known = new Set(mockZones.map((zone) => zone.zone_id));
  if (zoneIds.some((zoneId) => !known.has(zoneId))) return validationError('zone_ids', ZONE_IDS_UNKNOWN_MESSAGE);

  const before = new Set(mockDb.zoneIdsOf(target.user.id));
  const after = new Set(zoneIds);
  const added = [...after].filter((zoneId) => !before.has(zoneId)).sort();
  const removed = [...before].filter((zoneId) => !after.has(zoneId)).sort();
  if (added.length > 0 || removed.length > 0) {
    mockDb.setZoneIds(target.user.id, zoneIds);
    mockDb.addHistory({
      member_id: target.user.id,
      action: 'assign_zones',
      changed_fields: ['zones'],
      added_zone_ids: added,
      removed_zone_ids: removed,
      actor_id: requester.user.id,
      changed_at: nowKst(),
    });
  }
  return ok(memberZonesOf(target.user.id));
}
