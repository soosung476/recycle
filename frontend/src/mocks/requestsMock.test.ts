/**
 * 조치 요청 관리 목 계약(S9 AC-9). 백엔드 `app/inspections/{admin_router,admin_schemas,admin_service,constants}.py`
 * 규칙을 흉내 내는지 목 서버(MSW)에 실제 요청을 보내 확인한다. 기대값은 시드(inspectionData.ts)·계정에서 따로 적는다.
 */
import { describe, expect, it, vi } from 'vitest';
import { ADMIN_REQUEST_PATHS, BIN_PATHS, INSPECTION_REQUESTS_PATH } from '../api/config';
import type { AdminInspectionRequestDetail, AdminInspectionRequestItem, PageResponse } from '../api/types';
import { withMenuActions, withoutMenuPath } from '../test/bins';
import { mockDb } from './db';
import { adminMenusFor, mockAdmin, mockMidAdmin, mockSuperAdmin, mockUser } from './fixtures';
import { apiUrl, requestsCallKey } from './handlers';
import { mockInspectionSeeds } from './inspectionData';
import { mockPermissions } from './permissionsData';

type Json = Record<string, unknown>;

async function call(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) {
  const response = await fetch(apiUrl(path), {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Json };
}

const list = (body: unknown) => call('POST', ADMIN_REQUEST_PATHS.list, body);
const detail = (id: string) => call('GET', ADMIN_REQUEST_PATHS.detail(id));
const change = (id: string, body: unknown) => call('PUT', ADMIN_REQUEST_PATHS.status(id), body);

async function listItems(body: Json = {}): Promise<PageResponse<AdminInspectionRequestItem>> {
  const response = await list({ status: null, keyword: null, page: 1, size: 100, ...body });
  expect(response.status).toBe(200);
  return response.body as unknown as PageResponse<AdminInspectionRequestItem>;
}

const ids = (page: PageResponse<AdminInspectionRequestItem>) => page.items.map((item) => item.request_id);

/** 시드: 접수(B090)·검토 중(B002)·완료·보류(B009) */
const RECEIVED = 'mock-ir-0004';
const REVIEWING = 'mock-ir-0001';
const DONE = 'mock-ir-0002';
const ON_HOLD = 'mock-ir-0003';

const ADMIN01_REF = { member_id: mockAdmin.user.id, login_id: 'mock-admin01', display_name: '목업 일반 관리자' };
const SUPER_REF = { member_id: mockSuperAdmin.user.id, login_id: 'mock-superadmin', display_name: '목업 최고관리자' };

describe('권한(관리자 3역할 + admin_requests read·status)', () => {
  it('미인증 401, user 403, 메뉴가 없으면 목록·상세·상태 변경 모두 403', async () => {
    expect((await list({})).status).toBe(401);

    mockDb.signIn(mockUser);
    expect((await list({})).status).toBe(403);
    expect((await detail(REVIEWING)).status).toBe(403);
    expect((await change(REVIEWING, { status: 'done', result: 'on_hold', result_reason: '사유', version: 2 })).status).toBe(403);

    mockDb.setMenus('super_admin', withoutMenuPath(adminMenusFor('super_admin'), '/admin/requests'));
    mockDb.signIn(mockSuperAdmin);
    expect((await list({})).status).toBe(403);
    expect((await detail(REVIEWING)).status).toBe(403);
    expect((await change(RECEIVED, { status: 'reviewing', version: 1 })).status).toBe(403);
    expect(mockDb.inspectionRequestById(RECEIVED)?.status).toBe('received');
  });

  it('status가 없으면 상태 변경만 403이고 목록·상세는 200(setMenus 재정의)', async () => {
    mockDb.setMenus('admin', withMenuActions(adminMenusFor('admin'), '/admin/requests', ['read']));
    mockDb.signIn(mockAdmin);
    expect((await list({})).status).toBe(200);
    expect((await detail(RECEIVED)).status).toBe(200);
    expect((await change(RECEIVED, { status: 'reviewing', result: null, result_reason: null, version: 1 })).status).toBe(403);
    expect(mockDb.inspectionRequestById(RECEIVED)?.version).toBe(1);
  });

  it('권한 저장소(mockPermissions) 기준: 기본은 관리자 3역할 모두 read·status, 회수하면 그 API만 403', async () => {
    for (const account of [mockSuperAdmin, mockMidAdmin, mockAdmin]) {
      mockDb.signIn(account);
      expect((await list({})).status).toBe(200);
    }
    mockPermissions.setGranted('mid_admin', 'admin_requests', 'status', false);
    mockDb.signIn(mockMidAdmin);
    expect((await detail(RECEIVED)).status).toBe(200);
    expect((await change(RECEIVED, { status: 'reviewing', version: 1 })).status).toBe(403);
    mockPermissions.setGranted('mid_admin', 'admin_requests', 'read', false);
    expect((await list({})).status).toBe(403);
    expect((await detail(RECEIVED)).status).toBe(403);
  });
});

describe('목록(status·keyword·정렬·page·size)', () => {
  it('정렬은 created_at desc → request_id desc, 행은 계약 모양(처리 전 null)', async () => {
    mockDb.signIn(mockSuperAdmin);
    const page = await listItems();
    const expected = [...mockInspectionSeeds]
      .sort((a, b) => (a.created_at === b.created_at ? (a.request_id < b.request_id ? 1 : -1) : a.created_at < b.created_at ? 1 : -1))
      .map((seed) => seed.request_id);
    expect(ids(page)).toEqual(expected);
    expect(page).toMatchObject({ total: 4, page: 1, size: 100 });
    expect(page.items[0]).toEqual({
      request_id: RECEIVED,
      bin_id: 'B090',
      bin_name: '파주중앙도서관 실습 2호',
      zone_id: 'PZ012',
      zone_name: '파주중앙도서관',
      reason: '수거함 뚜껑이 열린 채로 있습니다.',
      status: 'received',
      result: null,
      result_reason: null,
      requester: { member_id: 'mock-user-0101', login_id: 'mock-member01', display_name: '목업 회원 01' },
      created_at: '2026-11-30 16:40:00',
      updated_at: '2026-11-30 16:40:00',
      processed_by: null,
      processed_at: null,
      version: 1,
    });
    // 계정 목록에 없는 요청자도 표시 정보를 준다.
    expect(page.items.find((item) => item.request_id === REVIEWING)?.requester).toEqual({
      member_id: 'mock-user-0901',
      login_id: 'mock-other01',
      display_name: '목업 다른 사용자',
    });

    // 같은 시각이면 request_id 내림차순(시계를 멈춰 두 요청의 created_at을 같게 한다)
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-04T01:00:00Z'));
      mockDb.signIn(mockUser);
      const first = await call('POST', INSPECTION_REQUESTS_PATH, { bin_id: 'B001', reason: '하나' });
      const second = await call('POST', INSPECTION_REQUESTS_PATH, { bin_id: 'B004', reason: '둘' });
      mockDb.signIn(mockSuperAdmin);
      const after = await listItems();
      expect(after.items[0].created_at).toBe('2026-12-04 10:00:00');
      expect(after.items[1].created_at).toBe('2026-12-04 10:00:00');
      expect(ids(after).slice(0, 2)).toEqual([second.body.request_id, first.body.request_id]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('status 필터와 keyword(bin_id·bin_name 부분 일치, 대소문자 무시, 앞뒤 공백 제거, 빈 값은 조건 없음)', async () => {
    mockDb.signIn(mockSuperAdmin);
    expect(ids(await listItems({ status: 'reviewing' }))).toEqual([REVIEWING]);
    expect(ids(await listItems({ status: 'done' }))).toEqual([DONE]);
    expect(ids(await listItems({ status: 'on_hold' }))).toEqual([ON_HOLD]);
    expect(ids(await listItems({ status: 'received' }))).toEqual([RECEIVED]);
    expect(ids(await listItems({ keyword: ' b00 ' }))).toEqual([REVIEWING, ON_HOLD, DONE]);
    expect(ids(await listItems({ keyword: 'b009', status: 'done' }))).toEqual([DONE]);
    // 이름 일부(운정1동 = B009의 구역 이름이 들어간 수거함 이름)
    expect(ids(await listItems({ keyword: '운정1동' }))).toEqual([ON_HOLD, DONE]);
    expect((await listItems({ keyword: '   ' })).total).toBe(4);
    expect((await listItems({ keyword: '' })).total).toBe(4);
  });

  it('%·_는 와일드카드가 아니라 글자 그대로다', async () => {
    mockDb.signIn(mockSuperAdmin);
    expect((await listItems({ keyword: '%' })).total).toBe(0);
    expect((await listItems({ keyword: 'B0_2' })).total).toBe(0);
    expect((await listItems({ keyword: '_' })).total).toBe(0);
  });

  it('page·size: 서버는 쪽을 보정하지 않고, 범위 밖·51자 검색어·허용 밖 상태·알 수 없는 항목은 400 field', async () => {
    mockDb.signIn(mockSuperAdmin);
    const page2 = await listItems({ page: 2, size: 3 });
    expect(page2).toMatchObject({ total: 4, page: 2, size: 3 });
    expect(page2.items).toHaveLength(1);
    const beyond = await listItems({ page: 9, size: 3 });
    expect(beyond).toMatchObject({ total: 4, page: 9, items: [] });

    const cases: [Json, string][] = [
      [{ keyword: 'x'.repeat(51) }, 'keyword'],
      [{ keyword: 3 }, 'keyword'],
      [{ status: 'closed' }, 'status'],
      [{ page: 0 }, 'page'],
      [{ page: 100_001 }, 'page'],
      [{ page: 1.5 }, 'page'],
      [{ size: 0 }, 'size'],
      [{ size: 101 }, 'size'],
      [{ sort: 'x' }, 'sort'],
    ];
    for (const [body, field] of cases) {
      const response = await list({ page: 1, size: 20, ...body });
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(response.body).toMatchObject({ code: 'VALIDATION_ERROR', field });
    }
    // 50자(앞뒤 공백 제외)는 통과
    expect((await list({ keyword: ` ${'x'.repeat(50)} `, page: 1, size: 20 })).status).toBe(200);
  });
});

describe('상세', () => {
  it('목록 행 + bin + latest(가장 최근 반영 기간 2026-11-29의 행) + history(오래된 순), 미확인은 null', async () => {
    mockDb.signIn(mockSuperAdmin);
    const { status, body } = await detail(RECEIVED);
    expect(status).toBe(200);
    const value = body as unknown as AdminInspectionRequestDetail;
    expect(value.bin).toEqual({
      bin_id: 'B090',
      bin_name: '파주중앙도서관 실습 2호',
      zone_id: 'PZ012',
      zone_name: '파주중앙도서관',
      bin_type: '투명페트병',
      threshold_pct: 85,
    });
    expect(value.latest).toMatchObject({
      period_start: '2026-11-29 00:00:00',
      period_end: '2026-11-29 12:00:00',
      fill_pct: null,
      excess_pct: null,
      is_over_threshold: null,
      measured_at: null,
    });
    expect(value.history).toEqual([
      {
        action: 'CREATE',
        from_status: null,
        to_status: 'received',
        result: null,
        reason: '수거함 뚜껑이 열린 채로 있습니다.',
        version: 1,
        actor: { member_id: 'mock-user-0101', login_id: 'mock-member01', display_name: '목업 회원 01' },
        created_at: '2026-11-30 16:40:00',
      },
    ]);

    const done = (await detail(DONE)).body as unknown as AdminInspectionRequestDetail;
    expect(done.history.map((entry) => [entry.action, entry.from_status, entry.to_status, entry.version])).toEqual([
      ['CREATE', null, 'received', 1],
      ['STATUS_CHANGE', 'received', 'reviewing', 2],
      ['STATUS_CHANGE', 'reviewing', 'done', 3],
    ]);
    expect(done.processed_by).toEqual(SUPER_REF);
    expect(done.latest?.fill_pct).not.toBeNull();

    expect(await detail('mock-ir-9999')).toEqual({
      status: 404,
      body: { code: 'INSPECTION_REQUEST_NOT_FOUND', message: '점검 요청을 찾을 수 없습니다.' },
    });
  });
});

describe('상태 변경', () => {
  it('전환표: 접수→검토 중, 검토 중→완료·보류만. 그 밖은 409 INSPECTION_INVALID_TRANSITION과 current', async () => {
    mockDb.signIn(mockSuperAdmin);
    const invalid: [string, number, Json][] = [
      [RECEIVED, 1, { status: 'done', result: 'on_hold', result_reason: '사유' }],
      [RECEIVED, 1, { status: 'on_hold', result: 'on_hold', result_reason: '사유' }],
      [REVIEWING, 2, { status: 'reviewing' }],
      [DONE, 3, { status: 'reviewing' }],
      [DONE, 3, { status: 'on_hold', result: 'on_hold', result_reason: '사유' }],
      [ON_HOLD, 3, { status: 'done', result: 'collection_needed', result_reason: '사유' }],
    ];
    for (const [id, version, body] of invalid) {
      const response = await change(id, { ...body, version });
      expect(response.status, `${id} ${JSON.stringify(body)}`).toBe(409);
      expect(response.body.code).toBe('INSPECTION_INVALID_TRANSITION');
      expect(response.body.message).toBe('현재 상태에서 바꿀 수 없는 상태입니다.');
      expect((response.body.current as Json).request_id).toBe(id);
      expect((response.body.current as Json).version).toBe(version);
    }
    expect(mockDb.inspectionHistoryOf(RECEIVED)).toHaveLength(1);

    expect((await change(RECEIVED, { status: 'reviewing', version: 1 })).status).toBe(200);
    expect(
      (await change(RECEIVED, { status: 'on_hold', result: 'site_check_needed', result_reason: '확인', version: 2 })).status,
    ).toBe(200);
    expect((await change(REVIEWING, { status: 'done', result: 'on_hold', result_reason: '처리', version: 2 })).status).toBe(200);
  });

  it('결과·사유: 완료·보류는 필수(공백뿐·501자 400), 검토 중에 보내면 400, 그 밖의 형식 오류도 field', async () => {
    mockDb.signIn(mockSuperAdmin);
    const cases: [Json, string][] = [
      [{ status: 'done', result: null, result_reason: '사유', version: 2 }, 'result'],
      [{ status: 'done', result_reason: '사유', version: 2 }, 'result'],
      [{ status: 'on_hold', result: 'on_hold', result_reason: null, version: 2 }, 'result_reason'],
      [{ status: 'done', result: 'on_hold', result_reason: '   ', version: 2 }, 'result_reason'],
      [{ status: 'done', result: 'on_hold', result_reason: '가'.repeat(501), version: 2 }, 'result_reason'],
      [{ status: 'reviewing', result: 'on_hold', result_reason: null, version: 2 }, 'result'],
      [{ status: 'reviewing', result: null, result_reason: '사유', version: 2 }, 'result_reason'],
      [{ status: 'received', version: 2 }, 'status'],
      [{ version: 2 }, 'status'],
      [{ status: 'done', result: 'unknown', result_reason: '사유', version: 2 }, 'result'],
      [{ status: 'done', result: 'on_hold', result_reason: '사유' }, 'version'],
      [{ status: 'done', result: 'on_hold', result_reason: '사유', version: 0 }, 'version'],
      [{ status: 'done', result: 'on_hold', result_reason: '사유', version: '2' }, 'version'],
      [{ status: 'done', result: 'on_hold', result_reason: '사유', version: true }, 'version'],
      [{ status: 'done', result: 'on_hold', result_reason: '사유', version: 2, extra: 1 }, 'extra'],
    ];
    for (const [body, field] of cases) {
      const response = await change(REVIEWING, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(response.body).toMatchObject({ code: 'VALIDATION_ERROR', field });
    }
    expect(mockDb.inspectionRequestById(REVIEWING)).toMatchObject({ status: 'reviewing', version: 2 });
    // 500자(코드 포인트)는 통과하고 앞뒤 공백을 뺀 값을 저장한다.
    const ok = await change(REVIEWING, { status: 'done', result: 'on_hold', result_reason: ` ${'가'.repeat(500)} `, version: 2 });
    expect(ok.status).toBe(200);
    expect(ok.body.result_reason).toBe('가'.repeat(500));
  });

  it('판정 순서: 400 → 404 → version 불일치 409(current) → 전환 409', async () => {
    mockDb.signIn(mockSuperAdmin);
    // 없는 요청이어도 본문 오류가 먼저다.
    expect((await change('mock-ir-9999', { status: 'reviewing', result: 'on_hold', version: 1 })).body).toMatchObject({
      code: 'VALIDATION_ERROR',
      field: 'result',
    });
    expect(await change('mock-ir-9999', { status: 'reviewing', version: 1 })).toEqual({
      status: 404,
      body: { code: 'INSPECTION_REQUEST_NOT_FOUND', message: '점검 요청을 찾을 수 없습니다.' },
    });
    // version도 틀리고 전환도 틀리면 version이 먼저다.
    const stale = await change(DONE, { status: 'reviewing', version: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('INSPECTION_VERSION_CONFLICT');
    expect(stale.body.message).toBe('다른 관리자가 먼저 요청을 처리했습니다. 현재 상태를 확인한 뒤 다시 시도하세요.');
    expect(stale.body.current).toMatchObject({
      request_id: DONE,
      status: 'done',
      result: 'collection_needed',
      processed_by: SUPER_REF,
      version: 3,
    });
    expect((await change(DONE, { status: 'reviewing', version: 3 })).body.code).toBe('INSPECTION_INVALID_TRANSITION');
  });

  it('성공: version+1·updated_at·processed_at·processed_by 갱신·이력 추가, 응답은 바뀐 직후의 상세', async () => {
    mockDb.signIn(mockAdmin);
    const reviewing = await change(RECEIVED, { status: 'reviewing', result: null, result_reason: null, version: 1 });
    expect(reviewing.status).toBe(200);
    const value = reviewing.body as unknown as AdminInspectionRequestDetail;
    expect(value).toMatchObject({ status: 'reviewing', result: null, result_reason: null, version: 2, processed_by: ADMIN01_REF });
    expect(value.processed_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(value.updated_at).toBe(value.processed_at);
    expect(value.history.at(-1)).toEqual({
      action: 'STATUS_CHANGE',
      from_status: 'received',
      to_status: 'reviewing',
      result: null,
      reason: null,
      version: 2,
      actor: ADMIN01_REF,
      created_at: value.processed_at,
    });

    // 같은 version으로 다시 보내면(다른 관리자가 먼저 바꾼 상황) 409와 앞 변경의 current
    mockDb.signIn(mockSuperAdmin);
    const late = await change(RECEIVED, { status: 'reviewing', version: 1 });
    expect(late.status).toBe(409);
    expect(late.body.current).toMatchObject({ status: 'reviewing', version: 2, processed_by: ADMIN01_REF });

    const done = await change(RECEIVED, { status: 'done', result: 'collection_needed', result_reason: '  수거 완료  ', version: 2 });
    expect(done.body).toMatchObject({ status: 'done', result: 'collection_needed', result_reason: '수거 완료', version: 3, processed_by: SUPER_REF });
    expect((done.body as unknown as AdminInspectionRequestDetail).history.map((entry) => entry.version)).toEqual([1, 2, 3]);
    expect(mockDb.callCount(requestsCallKey('status'))).toBe(3);
  });
});

describe('사용자 점검 요청(S4)과 같은 저장소', () => {
  it('완료로 바꾸면 사용자 상세 my_requests·has_open_request에 반영되고 새 요청을 등록할 수 있으며, 새 요청은 관리자 목록 첫 행이다', async () => {
    mockDb.signIn(mockUser);
    const created = await call('POST', INSPECTION_REQUESTS_PATH, { bin_id: 'B001', reason: '확인 부탁드립니다' });
    expect(created.status).toBe(201);
    const id = created.body.request_id as string;

    mockDb.signIn(mockSuperAdmin);
    const first = (await listItems()).items[0];
    expect(first).toMatchObject({ request_id: id, status: 'received', version: 1, requester: { login_id: 'mock-user01' } });
    expect((await change(id, { status: 'reviewing', version: 1 })).status).toBe(200);

    // 검토 중에는 여전히 새 요청을 받지 않는다.
    mockDb.signIn(mockUser);
    expect((await call('POST', INSPECTION_REQUESTS_PATH, { bin_id: 'B001', reason: '다시' })).body.code).toBe(
      'INSPECTION_REQUEST_OPEN',
    );

    mockDb.signIn(mockSuperAdmin);
    expect((await change(id, { status: 'done', result: 'site_check_needed', result_reason: '현장 확인', version: 2 })).status).toBe(200);

    mockDb.signIn(mockUser);
    const binDetail = await call('POST', BIN_PATHS.user.detail, { period_start: '2026-11-29 00:00:00', bin_id: 'B001' });
    const inspection = binDetail.body.inspection as { has_open_request: boolean; my_requests: Json[] };
    expect(inspection.has_open_request).toBe(false);
    expect(inspection.my_requests[0]).toMatchObject({
      request_id: id,
      status: 'done',
      result: 'site_check_needed',
      result_reason: '현장 확인',
    });
    expect(inspection.my_requests[0].processed_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect((await call('POST', INSPECTION_REQUESTS_PATH, { bin_id: 'B001', reason: '또 넘칩니다' })).status).toBe(201);
  });

  it('reset()으로 처음 상태(요청·이력·version)로 돌아간다', async () => {
    mockDb.signIn(mockSuperAdmin);
    await change(RECEIVED, { status: 'reviewing', version: 1 });
    mockDb.signIn(mockUser);
    await call('POST', INSPECTION_REQUESTS_PATH, { bin_id: 'B001', reason: '하나' });
    expect(mockDb.inspectionRequests()).toHaveLength(5);

    mockDb.reset();
    expect(mockDb.inspectionRequests()).toEqual(mockInspectionSeeds.map((seed) => ({ ...seed })));
    expect(mockDb.inspectionHistoryOf(RECEIVED)).toHaveLength(1);
    expect(mockDb.inspectionRequestById(RECEIVED)?.version).toBe(1);
    mockDb.signIn(mockUser);
    const again = await call('POST', INSPECTION_REQUESTS_PATH, { bin_id: 'B001', reason: '하나' });
    expect(again.body.request_id).toBe('mock-ir-0005');
  });
});
