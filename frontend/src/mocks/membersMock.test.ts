/**
 * 관리자 회원 관리 목 계약(S5 AC-2). 목 서버(MSW)에 실제 요청을 보내 백엔드 계약과 같은지 확인한다.
 * 기대값은 목 원본(fixtures·dashboardData)에서 테스트가 따로 계산한다.
 */
import { describe, expect, it } from 'vitest';
import { ADMIN_MEMBER_PATHS, ADMIN_ZONES_PATH, AUTH_PATHS } from '../api/config';
import type { Role } from '../api/types';
import { expectedMembers, maskedEmail, maskedPhone } from '../test/members';
import { mockBins, mockZones } from './dashboardData';
import { mockDb } from './db';
import {
  mockAdmin,
  mockMember,
  mockMidAdmin,
  mockSuperAdmin,
  mockTempUser,
  mockUser,
  MOCK_INACTIVE_MEMBER_NUMBERS,
  MOCK_LOCKED_MEMBER_NUMBER,
  MOCK_MEMBER_PASSWORD,
  type MockAccount,
} from './fixtures';
import { apiUrl } from './handlers';
import { generateTemporaryPassword, maskEmail, maskPhone } from './membersMock';

type Json = Record<string, unknown>;

async function call(method: string, path: string, body?: unknown) {
  const response = await fetch(apiUrl(path), {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as Json };
}

const search = (body: Json) => call('POST', ADMIN_MEMBER_PATHS.search, body);
const detail = (id: string) => call('GET', ADMIN_MEMBER_PATHS.detail(id));
const setStatus = (id: string, status: string) => call('PUT', ADMIN_MEMBER_PATHS.status(id), { status });
const setRole = (id: string, role: string) => call('PUT', ADMIN_MEMBER_PATHS.role(id), { role });
const remove = (id: string) => call('DELETE', ADMIN_MEMBER_PATHS.detail(id));
const issue = (id: string) => call('POST', ADMIN_MEMBER_PATHS.temporaryPassword(id));
const history = (id: string, page = 1, size = 10) => call('POST', ADMIN_MEMBER_PATHS.history(id), { page, size });
const zonesOf = (id: string) => call('GET', ADMIN_MEMBER_PATHS.zones(id));
const assignZones = (id: string, zoneIds: unknown) =>
  call('PUT', ADMIN_MEMBER_PATHS.zones(id), { zone_ids: zoneIds });
const login = (loginId: string, password: string) =>
  call('POST', AUTH_PATHS.login, { login_id: loginId, password });

const ALL = { keyword: null, role: null, status: null, page: 1, size: 100 };
const UNKNOWN_UUID = '00000000-0000-4000-8000-000000000000';

function ids(body: Json): string[] {
  return (body.items as Json[]).map((item) => item.id as string);
}

async function historyCount(id: string): Promise<number> {
  return (await history(id)).body.total as number;
}

describe('회원 검색(AC-2 ①)', () => {
  it('조건이 없으면 모든 회원을 가입일 최신순(같으면 아이디 오름차순)으로 준다', async () => {
    mockDb.signIn(mockSuperAdmin);
    const { status, body } = await search(ALL);
    expect(status).toBe(200);
    const expected = expectedMembers();
    expect(expected).toHaveLength(26);
    expect(ids(body)).toEqual(expected.map((account) => account.user.id));
    expect(body).toMatchObject({ total: 26, page: 1, size: 100 });
    // 19·20번은 같은 시각이므로 아이디 오름차순
    const [first, second] = [mockMember(19).user.id, mockMember(20).user.id];
    expect(ids(body).indexOf(first)).toBe(ids(body).indexOf(second) - 1);
  });

  it('검색어는 앞뒤 공백을 빼고 대소문자 무시로 아이디·표시 이름 부분 일치한다', async () => {
    mockDb.signIn(mockSuperAdmin);
    const byLoginId = await search({ ...ALL, keyword: '  MEMBER0 ' });
    expect(ids(byLoginId.body)).toEqual(expectedMembers({ keyword: 'member0' }).map((a) => a.user.id));
    expect(byLoginId.body.total).toBe(9);

    const byDisplayName = await search({ ...ALL, keyword: '목업 회원 1' });
    expect(ids(byDisplayName.body)).toEqual(
      expectedMembers({ keyword: '목업 회원 1' }).map((a) => a.user.id),
    );
    expect(byDisplayName.body.total).toBe(10);
  });

  it('검색어·역할·상태는 함께(AND) 적용하고 쪽은 size로 자른다', async () => {
    mockDb.signIn(mockSuperAdmin);
    const { body } = await search({ keyword: 'Member', role: 'user', status: 'inactive', page: 1, size: 20 });
    const expected = expectedMembers({ keyword: 'member', role: 'user', status: 'inactive' });
    expect(expected.map((a) => a.user.login_id)).toEqual(
      [...MOCK_INACTIVE_MEMBER_NUMBERS].reverse().map((number) => mockMember(number).user.login_id),
    );
    expect(ids(body)).toEqual(expected.map((a) => a.user.id));

    const admins = await search({ ...ALL, role: 'admin' });
    expect(ids(admins.body)).toEqual([mockAdmin.user.id]);

    const page2 = await search({ ...ALL, page: 2, size: 10 });
    expect(ids(page2.body)).toEqual(expectedMembers().slice(10, 20).map((a) => a.user.id));
    // 쪽을 넘으면 보정하지 않고 빈 items
    const beyond = await search({ ...ALL, page: 4, size: 10 });
    expect(beyond.body).toMatchObject({ items: [], total: 26, page: 4, size: 10 });
  });

  it('목록 항목은 이메일·휴대전화를 가리고, 101자 검색어·알 수 없는 항목은 400이다', async () => {
    mockDb.signIn(mockSuperAdmin);
    const { body } = await search({ ...ALL, keyword: 'mock-user01' });
    expect(body.items).toEqual([
      {
        id: mockUser.user.id,
        login_id: 'mock-user01',
        display_name: mockUser.user.display_name,
        email: maskedEmail(mockUser.profile.email),
        phone: maskedPhone(mockUser.profile.phone),
        role: 'user',
        status: 'active',
        registered_via: 'self',
        created_at: mockUser.profile.created_at,
        manageable: true,
      },
    ]);

    const tooLong = await search({ ...ALL, keyword: '가'.repeat(101) });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.field).toBe('keyword');
    expect((await search({ ...ALL, keyword: '가'.repeat(100) })).status).toBe(200);
    const unknown = await search({ ...ALL, sort: 'name' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.field).toBe('sort');
  });

  it('사용자 역할은 403, 미인증은 401이다', async () => {
    mockDb.signIn(mockUser);
    expect((await search(ALL)).status).toBe(403);
    mockDb.signOut();
    expect((await search(ALL)).status).toBe(401);
  });
});

describe('가림(AC-2 ②)', () => {
  it.each([
    ['alice@example.com', 'al***@example.com'],
    ['ab@x.io', 'a***@x.io'],
    ['a@x.io', 'a***@x.io'],
  ])('이메일 %s → %s', (email, masked) => {
    expect(maskEmail(email)).toBe(masked);
  });

  it.each([
    ['01012345678', '010****5678'],
    ['0101234567', '010***4567'],
    [null, null],
  ])('휴대전화 %s → %s', (phone, masked) => {
    expect(maskPhone(phone)).toBe(masked);
  });
});

describe('요청자별 manageable(AC-2 ③)', () => {
  const targets: Record<Role, MockAccount> = {
    super_admin: mockSuperAdmin,
    mid_admin: mockMidAdmin,
    admin: mockAdmin,
    user: mockUser,
  };

  it.each([
    [mockSuperAdmin, { super_admin: false, mid_admin: true, admin: true, user: true }],
    [mockMidAdmin, { super_admin: false, mid_admin: false, admin: true, user: true }],
    [mockAdmin, { super_admin: false, mid_admin: false, admin: false, user: true }],
  ] as const)('%#: 자기보다 낮은 역할만 manageable이고 본인은 false', async (requester, expected) => {
    mockDb.signIn(requester);
    for (const [role, target] of Object.entries(targets) as [Role, MockAccount][]) {
      const { body } = await detail(target.user.id);
      expect([role, body.manageable]).toEqual([role, expected[role]]);
      const listed = await search({ ...ALL, keyword: target.user.login_id });
      const item = (listed.body.items as Json[]).find((row) => row.id === target.user.id);
      expect([role, item?.manageable]).toEqual([role, expected[role]]);
    }
    const self = await detail(requester.user.id);
    expect(self.body.manageable).toBe(false);
  });
});

describe('검사 순서(AC-2 ④)', () => {
  it('형식이 틀린 ID는 400 member_id, 없는 회원은 404이다', async () => {
    mockDb.signIn(mockSuperAdmin);
    for (const response of [
      await detail('not-a-valid-id'),
      await setStatus('not-a-valid-id', 'inactive'),
      await remove('not-a-valid-id'),
    ]) {
      expect(response.status).toBe(400);
      expect(response.body.field).toBe('member_id');
    }
    for (const response of [
      await detail(UNKNOWN_UUID),
      await setStatus(UNKNOWN_UUID, 'inactive'),
      await setRole(UNKNOWN_UUID, 'admin'),
      await remove(UNKNOWN_UUID),
      await issue(UNKNOWN_UUID),
    ]) {
      expect(response.status).toBe(404);
      expect(response.body.code).toBe('NOT_FOUND');
    }
  });

  it('마지막 활성 최고관리자의 비활성화·삭제·역할 변경은 요청자와 무관하게 409 LAST_SUPER_ADMIN이다', async () => {
    for (const requester of [mockSuperAdmin, mockMidAdmin, mockAdmin]) {
      mockDb.signIn(requester);
      for (const response of [
        await setStatus(mockSuperAdmin.user.id, 'inactive'),
        await setRole(mockSuperAdmin.user.id, 'admin'),
      ]) {
        expect(response.status).toBe(409);
        expect(response.body.code).toBe('LAST_SUPER_ADMIN');
      }
    }
    mockDb.signIn(mockSuperAdmin);
    const deleted = await remove(mockSuperAdmin.user.id);
    expect([deleted.status, deleted.body.code]).toEqual([409, 'LAST_SUPER_ADMIN']);
  });

  it('관리할 수 없는 대상은 403, 같은 값이면 변경·이력 없이 200이다', async () => {
    mockDb.signIn(mockAdmin);
    expect((await setStatus(mockMidAdmin.user.id, 'inactive')).status).toBe(403);
    expect((await setStatus(mockAdmin.user.id, 'inactive')).status).toBe(403);
    expect((await issue(mockMidAdmin.user.id)).status).toBe(403);

    mockDb.signIn(mockSuperAdmin);
    const before = await historyCount(mockUser.user.id);
    const sameStatus = await setStatus(mockUser.user.id, 'active');
    expect(sameStatus.status).toBe(200);
    expect(sameStatus.body).toMatchObject({ id: mockUser.user.id, status: 'active' });
    const sameRole = await setRole(mockUser.user.id, 'user');
    expect(sameRole.status).toBe(200);
    const sameProfile = await call('PATCH', ADMIN_MEMBER_PATHS.detail(mockUser.user.id), {
      display_name: mockUser.user.display_name,
    });
    expect(sameProfile.status).toBe(200);
    expect(await historyCount(mockUser.user.id)).toBe(before);
  });

  it('메뉴 실행권이 없으면 403이다(mid_admin은 delete가 없다)', async () => {
    mockDb.signIn(mockMidAdmin);
    const response = await remove(mockUser.user.id);
    expect(response.status).toBe(403);
    expect((await detail(mockUser.user.id)).status).toBe(200);
  });
});

describe('역할 변경(AC-2 ⑤)', () => {
  it('super_admin 부여는 대상과 무관하게 400 ROLE_NOT_ASSIGNABLE이다', async () => {
    mockDb.signIn(mockSuperAdmin);
    for (const id of [mockUser.user.id, UNKNOWN_UUID]) {
      const response = await setRole(id, 'super_admin');
      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ code: 'ROLE_NOT_ASSIGNABLE', field: 'role' });
    }
  });

  it('새 역할도 요청자보다 낮아야 한다(mid_admin이 mid_admin을 주면 403)', async () => {
    mockDb.signIn(mockMidAdmin);
    expect((await setRole(mockUser.user.id, 'mid_admin')).status).toBe(403);
    const ok = await setRole(mockUser.user.id, 'admin');
    expect(ok.status).toBe(200);
    expect(ok.body.role).toBe('admin');
  });

  it('사용자를 관리자 역할로 바꾸면 담당 구역을 비우고 change_role·assign_zones(removed) 이력을 남긴다', async () => {
    mockDb.signIn(mockSuperAdmin);
    expect((await zonesOf(mockUser.user.id)).body.zones).toHaveLength(3);
    const response = await setRole(mockUser.user.id, 'admin');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ role: 'admin', manageable: true });
    expect((await zonesOf(mockUser.user.id)).body.zones).toEqual([]);

    const items = (await history(mockUser.user.id)).body.items as Json[];
    const recent = items.slice(0, 2).map(({ action, changed_fields, previous_role, new_role, removed_zone_ids, changed_by_login_id }) => ({
      action,
      changed_fields,
      previous_role,
      new_role,
      removed_zone_ids,
      changed_by_login_id,
    }));
    expect(recent).toEqual([
      {
        action: 'assign_zones',
        changed_fields: ['zones'],
        previous_role: null,
        new_role: null,
        removed_zone_ids: ['PZ001', 'PZ002', 'PZ005'],
        changed_by_login_id: mockSuperAdmin.user.login_id,
      },
      {
        action: 'change_role',
        changed_fields: ['role'],
        previous_role: 'user',
        new_role: 'admin',
        removed_zone_ids: [],
        changed_by_login_id: mockSuperAdmin.user.login_id,
      },
    ]);
  });
});

describe('담당 구역 PUT(AC-2 ⑥)', () => {
  it('관리자 대상 400 ZONE_ASSIGNMENT_NOT_ALLOWED, 없는·중복 zone_id 400 zone_ids', async () => {
    mockDb.signIn(mockSuperAdmin);
    const adminTarget = await assignZones(mockAdmin.user.id, ['PZ001']);
    expect([adminTarget.status, adminTarget.body.code]).toEqual([400, 'ZONE_ASSIGNMENT_NOT_ALLOWED']);
    const unknown = await assignZones(mockUser.user.id, ['PZ001', 'PZ999']);
    expect([unknown.status, unknown.body.field]).toEqual([400, 'zone_ids']);
    const duplicated = await assignZones(mockUser.user.id, ['PZ001', 'PZ001']);
    expect([duplicated.status, duplicated.body.field]).toEqual([400, 'zone_ids']);
    expect(mockDb.zoneIdsOf(mockUser.user.id)).toEqual(['PZ001', 'PZ002', 'PZ005']);
  });

  it('검사 순서는 404 → 403 → ZONE_ASSIGNMENT_NOT_ALLOWED → zone_ids이다', async () => {
    mockDb.signIn(mockAdmin);
    const missing = await assignZones(UNKNOWN_UUID, ['PZ999']);
    expect(missing.status).toBe(404);
    // admin은 mid_admin을 바꿀 수 없다(403이 관리자 대상 400보다 먼저).
    const forbidden = await assignZones(mockMidAdmin.user.id, ['PZ999']);
    expect(forbidden.status).toBe(403);

    mockDb.signIn(mockSuperAdmin);
    const notAllowed = await assignZones(mockAdmin.user.id, ['PZ999']);
    expect(notAllowed.body.code).toBe('ZONE_ASSIGNMENT_NOT_ALLOWED');
    const unknown = await assignZones(mockUser.user.id, ['PZ999']);
    expect(unknown.body.field).toBe('zone_ids');
  });

  it('전체 교체하고 zone_id 순으로 돌려준다. 같은 구성이면 이력 없이 200, 빈 배열이면 모두 해제', async () => {
    mockDb.signIn(mockSuperAdmin);
    const before = await historyCount(mockUser.user.id);
    const replaced = await assignZones(mockUser.user.id, ['PZ005', 'PZ003', 'PZ001']);
    expect(replaced.status).toBe(200);
    expect((replaced.body.zones as Json[]).map((zone) => zone.zone_id)).toEqual(['PZ001', 'PZ003', 'PZ005']);
    const top = ((await history(mockUser.user.id)).body.items as Json[])[0];
    expect(top).toMatchObject({ action: 'assign_zones', added_zone_ids: ['PZ003'], removed_zone_ids: ['PZ002'] });
    expect(await historyCount(mockUser.user.id)).toBe(before + 1);

    const same = await assignZones(mockUser.user.id, ['PZ001', 'PZ003', 'PZ005']);
    expect(same.status).toBe(200);
    expect(await historyCount(mockUser.user.id)).toBe(before + 1);

    const cleared = await assignZones(mockUser.user.id, []);
    expect(cleared.body.zones).toEqual([]);
    expect(mockDb.zoneIdsOf(mockUser.user.id)).toEqual([]);
  });
});

describe('삭제·비활성(AC-2 ⑦)', () => {
  it('삭제(204)하면 상세 404, 검색 제외, 로그인 401, 같은 아이디·이메일 가입·등록 409이다', async () => {
    const target = mockMember(2);
    mockDb.signIn(mockSuperAdmin);
    const deleted = await remove(target.user.id);
    expect(deleted.status).toBe(204);
    expect(deleted.body).toBeNull();
    expect((await detail(target.user.id)).status).toBe(404);
    expect(ids((await search(ALL)).body)).not.toContain(target.user.id);
    expect((await search(ALL)).body.total).toBe(25);
    // 삭제한 회원의 이력은 조회할 수 있다.
    const items = (await history(target.user.id)).body.items as Json[];
    expect(items[0]).toMatchObject({ action: 'delete', changed_fields: [] });

    const created = await call('POST', ADMIN_MEMBER_PATHS.create, {
      login_id: target.user.login_id,
      display_name: '다시 등록',
      email: 'another@mock.example',
      phone: '',
      password: 'abcdefghijkl',
      password_confirm: 'abcdefghijkl',
    });
    expect([created.status, created.body.code]).toEqual([409, 'DUPLICATE_LOGIN_ID']);

    mockDb.signOut();
    const relogin = await login(target.user.login_id, MOCK_MEMBER_PASSWORD);
    expect([relogin.status, relogin.body.code]).toEqual([401, 'INVALID_CREDENTIALS']);
    const signupSameId = await call('POST', AUTH_PATHS.signup, {
      login_id: target.user.login_id.toUpperCase(),
      display_name: '다시 가입',
      email: 'fresh@mock.example',
      phone: '',
      password: 'abcdefghijkl',
      password_confirm: 'abcdefghijkl',
    });
    expect([signupSameId.status, signupSameId.body.code]).toEqual([409, 'DUPLICATE_LOGIN_ID']);
    const signupSameEmail = await call('POST', AUTH_PATHS.signup, {
      login_id: 'fresh-member',
      display_name: '다시 가입',
      email: target.profile.email,
      phone: '',
      password: 'abcdefghijkl',
      password_confirm: 'abcdefghijkl',
    });
    expect([signupSameEmail.status, signupSameEmail.body.code]).toEqual([409, 'DUPLICATE_EMAIL']);
  });

  it('비활성 계정 로그인은 401 INVALID_CREDENTIALS이고, 비활성화하면 로그인이 끝난다', async () => {
    const inactive = mockMember(MOCK_INACTIVE_MEMBER_NUMBERS[0]);
    const response = await login(inactive.user.login_id, MOCK_MEMBER_PASSWORD);
    expect([response.status, response.body.code]).toEqual([401, 'INVALID_CREDENTIALS']);

    const active = mockMember(1);
    expect((await login(active.user.login_id, MOCK_MEMBER_PASSWORD)).status).toBe(200);
    mockDb.signIn(mockSuperAdmin);
    expect((await setStatus(active.user.id, 'inactive')).status).toBe(200);
    expect((await login(active.user.login_id, MOCK_MEMBER_PASSWORD)).status).toBe(401);
    mockDb.signIn(mockSuperAdmin);
    expect((await setStatus(active.user.id, 'active')).status).toBe(200);
    expect((await login(active.user.login_id, MOCK_MEMBER_PASSWORD)).status).toBe(200);
  });
});

describe('임시 비밀번호(AC-2 ⑧)', () => {
  const ALLOWED = /^[A-HJ-NP-Za-km-z2-9]{16}$/;

  it('16자이고 0 O o 1 l I가 없다', () => {
    for (let index = 0; index < 300; index += 1) {
      const value = generateTemporaryPassword();
      expect(value).toMatch(ALLOWED);
      expect(value).not.toMatch(/[0Oo1lI]/);
    }
  });

  it('발급하면 must_change_password true·locked false가 되고 issue_temporary_password 이력이 남는다', async () => {
    const target = mockMember(MOCK_LOCKED_MEMBER_NUMBER);
    mockDb.signIn(mockSuperAdmin);
    expect((await detail(target.user.id)).body).toMatchObject({ locked: true, must_change_password: false });
    const issued = await issue(target.user.id);
    expect(issued.status).toBe(200);
    const password = issued.body.temporary_password as string;
    expect(password).toMatch(ALLOWED);
    expect((await detail(target.user.id)).body).toMatchObject({ locked: false, must_change_password: true });
    const top = ((await history(target.user.id)).body.items as Json[])[0];
    expect(top).toMatchObject({
      action: 'issue_temporary_password',
      changed_fields: ['password'],
      changed_by_login_id: mockSuperAdmin.user.login_id,
    });

    mockDb.signOut();
    const signedIn = await login(target.user.login_id, password);
    expect(signedIn.status).toBe(200);
    expect((signedIn.body.user as Json).must_change_password).toBe(true);
  });

  it('이력은 삭제·임시 비밀번호 시드 회원도 최신순이고 작업자가 없으면 null이다', async () => {
    mockDb.signIn(mockSuperAdmin);
    const temp = (await history(mockTempUser.user.id)).body.items as Json[];
    expect(temp.map((item) => item.action)).toEqual(['issue_temporary_password', 'admin_create']);
    const superAdmin = (await history(mockSuperAdmin.user.id)).body.items as Json[];
    expect(superAdmin).toEqual([
      expect.objectContaining({
        action: 'create_super_admin',
        changed_by_login_id: null,
        changed_by_display_name: null,
      }),
    ]);
  });
});

describe('구역 목록(AC-2 ⑨)', () => {
  it('15개 구역을 zone_id 순으로 주고 bin_count는 목 수거함 수와 같다', async () => {
    mockDb.signIn(mockAdmin);
    const { status, body } = await call('GET', ADMIN_ZONES_PATH);
    expect(status).toBe(200);
    const expected = [...mockZones]
      .map((zone) => zone.zone_id)
      .sort()
      .map((zoneId) => ({
        zone_id: zoneId,
        zone_name: mockZones.find((zone) => zone.zone_id === zoneId)?.zone_name,
        bin_count: mockBins.filter((bin) => bin.zone_id === zoneId).length,
      }));
    expect(body.zones).toEqual(expected);
    expect(expected).toHaveLength(15);
  });

  it('사용자 역할은 403이다', async () => {
    mockDb.signIn(mockUser);
    expect((await call('GET', ADMIN_ZONES_PATH)).status).toBe(403);
  });
});
