import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { mockDb } from '../../mocks/db';
import { adminMenusFor, mockAdmin, mockSuperAdmin } from '../../mocks/fixtures';
import { apiUrl, requestsCallKey } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import {
  accountText,
  card,
  cardEntries,
  historyRows,
  openRequestDetail,
  relaxRequestsAsyncTimeout,
  requestBodies,
  requestCalls,
  requestTableRows,
  SEED_DONE,
  SEED_ON_HOLD,
  SEED_RECEIVED,
  SEED_REVIEWING,
  settle,
  statusCard,
  waitForRequestListShown,
  withRequestActions,
} from '../../test/requests';
import { fieldErrorOf, waitForPath, type RenderedApp } from '../../test/renderApp';

relaxRequestsAsyncTimeout();

const STATUS_PATH = '/api/v1/admin/requests/:requestId/status';
const KST_PATTERN = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const FINISHED = '처리가 끝난 요청입니다.';

function statusSelect(): HTMLSelectElement {
  return within(statusCard()).getByLabelText('바꿀 상태');
}

function optionTexts(select: HTMLSelectElement): string[] {
  return Array.from(select.options, (option) => option.textContent ?? '');
}

function resultSelect(): HTMLSelectElement {
  return within(statusCard()).getByLabelText('처리 결과');
}

function reasonInput(): HTMLTextAreaElement {
  return within(statusCard()).getByRole('textbox', { name: /처리 사유/ });
}

function submitButton(): HTMLButtonElement {
  return within(statusCard()).getByRole('button', { name: '상태 변경' });
}

function entry(cardName: string, term: string): string | undefined {
  return cardEntries(cardName).find(([name]) => name === term)?.[1];
}

/** 검토 중 시드 요청에서 완료·결과·사유를 채운다. */
async function fillDone(user: RenderedApp['user'], reason: string) {
  await user.selectOptions(statusSelect(), 'done');
  await user.selectOptions(resultSelect(), 'collection_needed');
  fireEvent.change(reasonInput(), { target: { value: reason } });
}

function conflictBody(code: string, current: Record<string, unknown>) {
  return {
    code,
    message: '서버 문구',
    current: {
      request_id: SEED_REVIEWING,
      bin_id: 'B002',
      bin_name: '금촌2동 행정복지센터 실습 2호',
      zone_id: 'PZ001',
      zone_name: '금촌2동 행정복지센터',
      reason: '수거함 투입구가 막혀 있습니다.',
      status: 'reviewing',
      result: null,
      result_reason: null,
      requester: { member_id: 'mock-user-0901', login_id: 'mock-other01', display_name: '목업 다른 사용자' },
      created_at: '2026-11-30 10:15:00',
      updated_at: '2026-11-30 13:00:00',
      processed_by: null,
      processed_at: null,
      version: 2,
      ...current,
    },
  };
}

describe('접수 → 검토 중(AC-4)', () => {
  it('다음 상태는 "검토 중"만이고 결과·사유 입력이 없으며, 보내는 동안 잠기고 성공하면 화면·이력·version·목록이 바뀐다', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.put(apiUrl(STATUS_PATH), async () => {
        await gate;
        return undefined;
      }),
    );
    const { user, router } = await openRequestDetail(mockSuperAdmin, SEED_RECEIVED);

    expect(optionTexts(statusSelect())).toEqual(['검토 중']);
    expect(within(statusCard()).queryByLabelText('처리 결과')).not.toBeInTheDocument();
    expect(within(statusCard()).queryByRole('textbox')).not.toBeInTheDocument();

    await user.click(submitButton());
    await waitFor(() => expect(submitButton()).toBeDisabled());
    release();

    expect(await within(statusCard()).findByText('상태를 바꿨습니다.')).toHaveAttribute('role', 'status');
    expect(requestBodies('status')).toEqual([{ status: 'reviewing', result: null, result_reason: null, version: 1 }]);
    // 응답(바뀐 직후의 상세)으로 상세 캐시를 바꾼다.
    await waitFor(() => expect(entry('요청 정보', '상태')).toBe('검토 중'));
    expect(entry('요청 정보', '처리자')).toBe(accountText(mockSuperAdmin));
    expect(entry('요청 정보', '처리 시각')).toMatch(KST_PATTERN);
    const history = historyRows();
    expect(history).toHaveLength(2);
    expect(history[1].slice(1)).toEqual(['상태 변경', '접수', '검토 중', '—', '—', accountText(mockSuperAdmin)]);
    // 상세를 다시 부르지 않고 응답으로 바꿨다.
    expect(requestCalls('detail')).toBe(1);

    // 새 version(2): 이어서 보류로 바꾸면 본문 version이 2다.
    expect(optionTexts(statusSelect())).toEqual(['완료', '보류']);
    await user.selectOptions(statusSelect(), 'on_hold');
    await user.selectOptions(resultSelect(), 'site_check_needed');
    await user.type(reasonInput(), '현장 확인 예정');
    await user.click(submitButton());
    await user.click(within(statusCard()).getByRole('button', { name: '보류로 변경' }));
    await waitFor(() => expect(requestBodies('status')).toHaveLength(2));
    expect(requestBodies('status')[1]).toEqual({
      status: 'on_hold',
      result: 'site_check_needed',
      result_reason: '현장 확인 예정',
      version: 2,
    });
    await waitFor(() => expect(entry('요청 정보', '상태')).toBe('보류'));

    // 목록으로 돌아가면 그 행이 바뀐 상태다(목록 캐시 무효화 + 다시 열면 다시 조회).
    await user.click(screen.getByRole('link', { name: '목록으로' }));
    await waitForPath(router, '/admin/requests');
    await waitForRequestListShown();
    await waitFor(() => {
      const row = requestTableRows().find((cells) => cells[1].endsWith('B090'));
      expect(row?.[4]).toBe('보류');
    });
  });

  it('검토 중으로 바꾼 직후 목록으로 돌아가면 그 행이 "검토 중"이다', async () => {
    const { user, router } = await openRequestDetail(mockAdmin, SEED_RECEIVED);
    await user.click(submitButton());
    await within(statusCard()).findByText('상태를 바꿨습니다.');
    await user.click(screen.getByRole('link', { name: '목록으로' }));
    await waitForPath(router, '/admin/requests');
    await waitFor(() => {
      const row = requestTableRows().find((cells) => cells[1].endsWith('B090'));
      expect(row?.[4]).toBe('검토 중');
      expect(row?.[6]).toBe(accountText(mockAdmin));
    });
  });
});

describe('검토 중 → 완료·보류(AC-5)', () => {
  it('결과·사유를 비우면 요청 없이 두 입력란 오류(첫 오류에 초점), 501자도 오류', async () => {
    const { user } = await openRequestDetail(mockSuperAdmin, SEED_REVIEWING);
    expect(optionTexts(statusSelect())).toEqual(['완료', '보류']);
    await user.selectOptions(statusSelect(), 'done');
    await user.click(submitButton());

    expect(fieldErrorOf(resultSelect())).toHaveTextContent('처리 결과를 선택해 주세요.');
    expect(fieldErrorOf(reasonInput())).toHaveTextContent('처리 사유를 입력해 주세요.');
    await waitFor(() => expect(resultSelect()).toHaveFocus());

    await user.selectOptions(resultSelect(), 'collection_needed');
    fireEvent.change(reasonInput(), { target: { value: '가'.repeat(501) } });
    await user.click(submitButton());
    expect(fieldErrorOf(reasonInput())).toHaveTextContent('처리 사유는 500자 이하로 입력해 주세요.');
    expect(fieldErrorOf(resultSelect())).toBeNull();
    await waitFor(() => expect(reasonInput()).toHaveFocus());

    // 공백뿐인 사유도 빈 값이다.
    fireEvent.change(reasonInput(), { target: { value: '   ' } });
    await user.click(submitButton());
    expect(fieldErrorOf(reasonInput())).toHaveTextContent('처리 사유를 입력해 주세요.');
    expect(within(statusCard()).queryByRole('group')).not.toBeInTheDocument();
    await settle();
    expect(requestCalls('status')).toBe(0);
  });

  it('완료는 화면 안 확인 단계 뒤에 공백을 뺀 본문을 보내고, 성공하면 결과·사유·처리자·처리 시각과 "처리가 끝난 요청입니다"가 보인다', async () => {
    const { user } = await openRequestDetail(mockSuperAdmin, SEED_REVIEWING);
    await fillDone(user, ' 현장 확인 완료 ');
    await user.click(submitButton());

    const confirm = within(statusCard()).getByRole('group', { name: '상태 변경 확인' });
    expect(confirm).toHaveTextContent('완료로 바꾸면 되돌릴 수 없습니다.');
    await settle();
    expect(requestCalls('status')).toBe(0);
    // 취소하면 보내지 않고 입력은 그대로다.
    await user.click(within(confirm).getByRole('button', { name: '취소' }));
    expect(within(statusCard()).queryByRole('group')).not.toBeInTheDocument();
    expect(reasonInput()).toHaveValue(' 현장 확인 완료 ');

    await user.click(submitButton());
    await user.click(within(statusCard()).getByRole('button', { name: '완료로 변경' }));
    expect(await within(statusCard()).findByText('상태를 바꿨습니다.')).toBeInTheDocument();
    expect(requestBodies('status')).toEqual([
      { status: 'done', result: 'collection_needed', result_reason: '현장 확인 완료', version: 2 },
    ]);
    await waitFor(() => expect(entry('요청 정보', '상태')).toBe('완료'));
    expect(entry('요청 정보', '처리 결과')).toBe('수거 필요');
    expect(entry('요청 정보', '처리 사유')).toBe('현장 확인 완료');
    expect(entry('요청 정보', '처리자')).toBe(accountText(mockSuperAdmin));
    expect(entry('요청 정보', '처리 시각')).toMatch(KST_PATTERN);
    expect(within(statusCard()).getByText(FINISHED)).toBeInTheDocument();
    expect(within(statusCard()).queryByLabelText('바꿀 상태')).not.toBeInTheDocument();
    expect(historyRows().at(-1)?.slice(1)).toEqual([
      '상태 변경',
      '검토 중',
      '완료',
      '수거 필요',
      '현장 확인 완료',
      accountText(mockSuperAdmin),
    ]);
  });

  it.each([
    ['완료', SEED_DONE],
    ['보류', SEED_ON_HOLD],
  ])('%s 상태로 연 상세에는 폼이 없다', async (_label, requestId) => {
    await openRequestDetail(mockSuperAdmin, requestId);
    expect(within(statusCard()).getByText(FINISHED)).toBeInTheDocument();
    expect(within(statusCard()).queryByRole('combobox')).not.toBeInTheDocument();
    expect(within(statusCard()).queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('상태 변경 실패(AC-6)', () => {
  it('409 INSPECTION_VERSION_CONFLICT: 안내와 current의 상태·처리자를 보이고 상세를 다시 받으며 사유를 유지한다', async () => {
    server.use(
      http.put(apiUrl(STATUS_PATH), async ({ request }) => {
        mockDb.recordCall(requestsCallKey('status'), await request.clone().json());
        return HttpResponse.json(
          conflictBody('INSPECTION_VERSION_CONFLICT', {
            status: 'reviewing',
            version: 3,
            processed_by: { member_id: mockAdmin.user.id, login_id: 'mock-admin01', display_name: '목업 일반 관리자' },
          }),
          { status: 409 },
        );
      }),
    );
    const { user } = await openRequestDetail(mockSuperAdmin, SEED_REVIEWING);
    const detailCalls = requestCalls('detail');
    await fillDone(user, '현장 확인 완료');
    await user.click(submitButton());
    await user.click(within(statusCard()).getByRole('button', { name: '완료로 변경' }));

    const alert = await within(statusCard()).findByRole('alert');
    expect(alert).toHaveTextContent('다른 관리자가 먼저 바꿨습니다.');
    expect(alert).toHaveTextContent('현재 상태: 검토 중 · 처리자: 목업 일반 관리자 (mock-admin01)');
    await waitFor(() => expect(requestCalls('detail')).toBeGreaterThan(detailCalls));
    expect(reasonInput()).toHaveValue('현장 확인 완료');
    expect(within(statusCard()).queryByText('상태를 바꿨습니다.')).not.toBeInTheDocument();
  });

  it('목에서 다른 관리자가 먼저 보류로 바꾼 경우: current가 보이고 새 상세(보류)로 바뀌며 작성한 사유는 남아 보인다', async () => {
    const { user } = await openRequestDetail(mockSuperAdmin, SEED_REVIEWING);
    await fillDone(user, '내가 쓴 처리 사유');
    // 다른 관리자가 먼저 바꾼다(version 2 → 3).
    mockDb.changeInspectionStatus(SEED_REVIEWING, mockAdmin.user.id, {
      status: 'on_hold',
      result: 'on_hold',
      result_reason: '먼저 보류',
    });
    await user.click(submitButton());
    await user.click(within(statusCard()).getByRole('button', { name: '완료로 변경' }));

    const alert = await within(statusCard()).findByRole('alert');
    expect(alert).toHaveTextContent('다른 관리자가 먼저 바꿨습니다.');
    expect(alert).toHaveTextContent('현재 상태: 보류 · 처리자: 목업 일반 관리자 (mock-admin01)');
    await waitFor(() => expect(entry('요청 정보', '상태')).toBe('보류'));
    expect(within(statusCard()).getByText(FINISHED)).toBeInTheDocument();
    expect(within(statusCard()).getByText('내가 쓴 처리 사유')).toBeInTheDocument();
    expect(requestBodies('status')).toEqual([
      { status: 'done', result: 'collection_needed', result_reason: '내가 쓴 처리 사유', version: 2 },
    ]);
  });

  it('409 INSPECTION_INVALID_TRANSITION: 현재 상태를 담은 안내와 상세 재조회', async () => {
    server.use(
      http.put(apiUrl(STATUS_PATH), () =>
        HttpResponse.json(conflictBody('INSPECTION_INVALID_TRANSITION', { status: 'done', version: 3 }), { status: 409 }),
      ),
    );
    const { user } = await openRequestDetail(mockSuperAdmin, SEED_REVIEWING);
    const detailCalls = requestCalls('detail');
    await fillDone(user, '사유');
    await user.click(submitButton());
    await user.click(within(statusCard()).getByRole('button', { name: '완료로 변경' }));
    expect(await within(statusCard()).findByRole('alert')).toHaveTextContent(
      '현재 상태(완료)에서는 그 상태로 바꿀 수 없습니다.',
    );
    await waitFor(() => expect(requestCalls('detail')).toBeGreaterThan(detailCalls));
  });

  it('400 field result_reason은 사유 입력란에 서버 문구를 붙인다', async () => {
    server.use(
      http.put(apiUrl(STATUS_PATH), () =>
        HttpResponse.json(
          { code: 'VALIDATION_ERROR', message: '처리 사유를 서버가 거부했습니다.', field: 'result_reason' },
          { status: 400 },
        ),
      ),
    );
    const { user } = await openRequestDetail(mockSuperAdmin, SEED_REVIEWING);
    await fillDone(user, '사유');
    await user.click(submitButton());
    await user.click(within(statusCard()).getByRole('button', { name: '완료로 변경' }));
    await waitFor(() => expect(fieldErrorOf(reasonInput())).toHaveTextContent('처리 사유를 서버가 거부했습니다.'));
    await waitFor(() => expect(reasonInput()).toHaveFocus());
    expect(reasonInput()).toHaveValue('사유');
    expect(within(statusCard()).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('보류 폼의 400 field result는 처리 결과 입력란에 서버 문구를 붙인다', async () => {
    server.use(
      http.put(apiUrl(STATUS_PATH), () =>
        HttpResponse.json(
          { code: 'VALIDATION_ERROR', message: '처리 결과를 서버가 거부했습니다.', field: 'result' },
          { status: 400 },
        ),
      ),
    );
    const { user } = await openRequestDetail(mockSuperAdmin, SEED_REVIEWING);
    await user.selectOptions(statusSelect(), 'on_hold');
    await user.selectOptions(resultSelect(), 'site_check_needed');
    fireEvent.change(reasonInput(), { target: { value: '사유' } });
    await user.click(submitButton());
    await user.click(within(statusCard()).getByRole('button', { name: '보류로 변경' }));
    await waitFor(() => expect(fieldErrorOf(resultSelect())).toHaveTextContent('처리 결과를 서버가 거부했습니다.'));
    expect(within(statusCard()).queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([
    ['result_reason', '처리 사유는 검토 중에 보낼 수 없습니다.'],
    ['result', '처리 결과는 검토 중에 보낼 수 없습니다.'],
  ])('검토 중으로 바꾸는 요청의 400 field %s는 입력란이 없으므로 폼 위 안내에 서버 문구를 보인다', async (field, message) => {
    const sent: unknown[] = [];
    server.use(
      http.put(apiUrl(STATUS_PATH), async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json({ code: 'VALIDATION_ERROR', message, field }, { status: 400 });
      }),
    );
    const { user } = await openRequestDetail(mockSuperAdmin, SEED_RECEIVED);
    expect(within(statusCard()).queryByLabelText('처리 결과')).not.toBeInTheDocument();
    await user.click(submitButton());
    expect(await within(statusCard()).findByRole('alert')).toHaveTextContent(message);
    expect(sent).toEqual([{ status: 'reviewing', result: null, result_reason: null, version: 1 }]);
    // 폼은 그대로(검토 중 선택, 결과·사유 입력란 없음)이고 다시 보낼 수 있다.
    expect(statusSelect()).toHaveValue('reviewing');
    expect(within(statusCard()).queryByRole('textbox')).not.toBeInTheDocument();
    expect(submitButton()).toBeEnabled();
  });

  it('404는 "요청을 찾을 수 없습니다" 안내로 바뀐다', async () => {
    server.use(
      http.put(apiUrl(STATUS_PATH), () =>
        HttpResponse.json({ code: 'INSPECTION_REQUEST_NOT_FOUND', message: '점검 요청을 찾을 수 없습니다.' }, { status: 404 }),
      ),
    );
    const { user } = await openRequestDetail(mockSuperAdmin, SEED_RECEIVED);
    await user.click(submitButton());
    expect(await screen.findByText('요청을 찾을 수 없습니다.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '조치 요청 목록 보기' })).toHaveAttribute('href', '/admin/requests');
    expect(screen.queryByRole('region', { name: '상태 변경' })).not.toBeInTheDocument();
  });

  it('409 CONCURRENT_UPDATE는 다시 시도 안내이고 폼을 그대로 둔다', async () => {
    server.use(
      http.put(apiUrl(STATUS_PATH), () =>
        HttpResponse.json({ code: 'CONCURRENT_UPDATE', message: '동시 변경' }, { status: 409 }),
      ),
    );
    const { user } = await openRequestDetail(mockSuperAdmin, SEED_RECEIVED);
    await user.click(submitButton());
    expect(await within(statusCard()).findByRole('alert')).toHaveTextContent(
      '다른 변경과 겹쳐 처리하지 못했습니다. 다시 시도해 주세요.',
    );
    expect(submitButton()).toBeEnabled();
  });

  it('네트워크·5xx는 재시도 안내다', async () => {
    server.use(
      http.put(apiUrl(STATUS_PATH), async () => {
        await delay(10);
        return HttpResponse.json({ code: 'INTERNAL_ERROR', message: '오류', trace_id: 't' }, { status: 500 });
      }),
    );
    const { user } = await openRequestDetail(mockSuperAdmin, SEED_RECEIVED);
    await user.click(submitButton());
    expect(await within(statusCard()).findByRole('alert')).toHaveTextContent(
      '요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.',
    );
  });
});

describe('상태 변경 권한(AC-7)', () => {
  it('admin_requests actions에 status가 없으면 상세는 보이지만 폼이 없고 권한 안내가 보인다', async () => {
    mockDb.setMenus('admin', withRequestActions(adminMenusFor('admin'), ['read']));
    await openRequestDetail(mockAdmin, SEED_RECEIVED);
    expect(entry('요청 정보', '상태')).toBe('접수');
    expect(within(statusCard()).getByText('상태를 바꿀 권한이 없습니다.')).toBeInTheDocument();
    expect(within(statusCard()).queryByRole('combobox')).not.toBeInTheDocument();
    expect(within(statusCard()).queryByRole('button')).not.toBeInTheDocument();
    expect(card('처리 이력')).toBeInTheDocument();
  });

  it('상태 변경 중 서버 403이면 안내를 보이고 권한·메뉴를 다시 받아 폼이 권한 안내로 바뀐다', async () => {
    const { user } = await openRequestDetail(mockAdmin, SEED_RECEIVED);
    const permissionCalls = mockDb.callCount('permissions');
    // 화면을 연 뒤 status 실행권을 회수한다.
    mockDb.setMenus('admin', withRequestActions(adminMenusFor('admin'), ['read']));
    await user.click(submitButton());

    expect(await within(statusCard()).findByRole('alert')).toHaveTextContent(
      '권한이 바뀌어 상태를 바꾸지 못했습니다. 권한을 다시 확인했습니다.',
    );
    await waitFor(() => expect(mockDb.callCount('permissions')).toBeGreaterThan(permissionCalls));
    await waitFor(() => expect(within(statusCard()).getByText('상태를 바꿀 권한이 없습니다.')).toBeInTheDocument());
    expect(within(statusCard()).queryByRole('button', { name: '상태 변경' })).not.toBeInTheDocument();
    expect(mockDb.inspectionRequestById(SEED_RECEIVED)?.status).toBe('received');
  });
});
