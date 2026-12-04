import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { ADMIN_REQUEST_PATHS } from '../../api/config';
import { mockDb } from '../../mocks/db';
import { adminMenusFor, mockAdmin, mockSuperAdmin, mockUser } from '../../mocks/fixtures';
import { apiUrl, requestsCallKey } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import { withoutMenuPath } from '../../test/bins';
import { FIRST_LOAD_TIMEOUT_MS } from '../../test/dashboard';
import {
  dash,
  expectedRequestRow,
  expectedRequests,
  lastListBody,
  openRequestList,
  relaxRequestsAsyncTimeout,
  requestBodies,
  requestCalls,
  requestConditionsRegion,
  requestListRegion,
  requestTableRows,
  SEED_RECEIVED,
  SEED_REVIEWING,
  settle,
  SORT_NOTE,
  waitForRequestListLoaded,
} from '../../test/requests';
import { fieldErrorOf, renderApp } from '../../test/renderApp';

relaxRequestsAsyncTimeout();

describe('조치 요청 목록 기본·권한(AC-1)', () => {
  it('최고관리자: 첫 list 본문이 조건 없음·1쪽·기본 행 수이고 요청 시각 최신순 목록·총 건수·정렬 설명이 보인다', async () => {
    const { router } = await openRequestList(mockSuperAdmin);

    expect(requestBodies('list')[0]).toEqual({ status: null, keyword: null, page: 1, size: 20 });
    const expected = expectedRequests();
    expect(requestTableRows()).toEqual(expected.map(expectedRequestRow));
    // 요청 시각이 내림차순이다.
    const times = requestTableRows().map((row) => row[0]);
    expect(times).toEqual([...times].sort().reverse());
    expect(within(requestListRegion()).getByText(`총 ${expected.length}건 중 1–${expected.length}`)).toBeInTheDocument();
    expect(within(requestListRegion()).getByText(SORT_NOTE)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: '조치 요청 관리' })).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
  });

  it('일반 관리자도 조회할 수 있다', async () => {
    await openRequestList(mockAdmin);
    expect(requestTableRows()).toEqual(expectedRequests().map(expectedRequestRow));
  });

  it('admin_requests 메뉴가 없는 관리자는 목록·상세 경로 모두 403이고 조치 요청 API를 부르지 않는다', async () => {
    mockDb.setMenus('admin', withoutMenuPath(adminMenusFor('admin'), '/admin/requests'));
    mockDb.signIn(mockAdmin);
    const list = renderApp('/admin/requests');
    expect(await screen.findByRole('heading', { name: '권한 없음' }, { timeout: FIRST_LOAD_TIMEOUT_MS })).toBeInTheDocument();
    list.unmount();

    mockDb.signIn(mockAdmin);
    renderApp(`/admin/requests/${SEED_REVIEWING}`);
    expect(await screen.findByRole('heading', { name: '권한 없음' }, { timeout: FIRST_LOAD_TIMEOUT_MS })).toBeInTheDocument();
    await settle();
    expect(requestCalls('list') + requestCalls('detail')).toBe(0);
  });

  it('사용자(user)가 관리자 경로를 열면 403이다', async () => {
    mockDb.signIn(mockUser);
    renderApp('/admin/requests');
    expect(await screen.findByRole('heading', { name: '권한 없음' }, { timeout: FIRST_LOAD_TIMEOUT_MS })).toBeInTheDocument();
    await settle();
    expect(requestCalls('list')).toBe(0);
  });
});

describe('조치 요청 목록 조건·페이지(AC-2)', () => {
  it('상태=검토 중·검색어 " b00 "으로 조회하면 정규화한 본문을 보내고 결과 행이 보인다', async () => {
    const { user } = await openRequestList(mockSuperAdmin);
    const conditions = requestConditionsRegion();
    await user.selectOptions(within(conditions).getByLabelText('상태'), 'reviewing');
    await user.type(within(conditions).getByLabelText('검색어'), ' b00 ');
    await user.click(within(conditions).getByRole('button', { name: '조회' }));

    await waitFor(() => expect(lastListBody()).toEqual({ status: 'reviewing', keyword: 'b00', page: 1, size: 20 }));
    await waitForRequestListLoaded();
    const expected = expectedRequests({ status: 'reviewing', keyword: 'b00' });
    await waitFor(() => expect(requestTableRows()).toEqual(expected.map(expectedRequestRow)));
    expect(within(conditions).getByLabelText('검색어')).toHaveValue('b00');
  });

  it('검색어 51자는 요청 없이 입력란 오류이고 그 입력란에 초점이 간다', async () => {
    const { user } = await openRequestList(mockSuperAdmin);
    const callsBefore = requestCalls('list');
    const keyword = within(requestConditionsRegion()).getByLabelText('검색어');
    await user.type(keyword, 'x'.repeat(51));
    await user.click(within(requestConditionsRegion()).getByRole('button', { name: '조회' }));

    expect(fieldErrorOf(keyword)).toHaveTextContent('검색어는 50자 이하로 입력해 주세요.');
    expect(keyword).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(keyword).toHaveFocus());
    await settle();
    expect(requestCalls('list')).toBe(callsBefore);
  });

  it('2쪽 이동은 page 2, 행 수 변경은 page 1이다', async () => {
    // 목록을 여러 쪽으로 만들기 위해 사용자 요청을 더 만든다(B001~B008 접수).
    for (let index = 1; index <= 8; index += 1) {
      mockDb.createInspectionRequest('mock-user-0002', `B00${index}`, `요청 ${index}`);
    }
    const { user } = await openRequestList(mockSuperAdmin);
    const region = requestListRegion();
    await user.selectOptions(within(region).getByLabelText('한 페이지 행 수'), '10');
    await waitFor(() => expect(lastListBody()).toEqual({ status: null, keyword: null, page: 1, size: 10 }));
    await waitForRequestListLoaded();
    await waitFor(() => expect(requestTableRows()).toHaveLength(10));

    await user.click(within(requestListRegion()).getByRole('button', { name: '다음' }));
    await waitFor(() => expect(lastListBody()).toEqual({ status: null, keyword: null, page: 2, size: 10 }));
    await waitForRequestListLoaded();
    await waitFor(() => expect(requestTableRows()).toHaveLength(2));
    expect(within(requestListRegion()).getByText('총 12건 중 11–12')).toBeInTheDocument();

    await user.selectOptions(within(requestListRegion()).getByLabelText('한 페이지 행 수'), '20');
    await waitFor(() => expect(lastListBody()).toEqual({ status: null, keyword: null, page: 1, size: 20 }));
  });

  it('처리 전 행의 처리 결과·처리자·처리 시각은 "—"이고 상태는 색(클래스)과 글자로 함께 보인다', async () => {
    await openRequestList(mockSuperAdmin);
    const received = requestTableRows().find((row) => row[1].endsWith('B090'));
    expect(received?.slice(4)).toEqual(['접수', dash, dash, dash]);
    const badge = requestListRegion().querySelector(`a[data-request-id="${SEED_RECEIVED}"]`)?.closest('tr')?.querySelector('.request-status');
    expect(badge).toHaveTextContent('접수');
    expect(badge).toHaveClass('request-status--received');
    const doneBadge = within(requestListRegion()).getByText('완료');
    expect(doneBadge).toHaveClass('request-status', 'request-status--done');
  });

  it('조건에 맞는 요청이 없으면 빈 결과 안내가 보인다', async () => {
    const { user } = await openRequestList(mockSuperAdmin);
    await user.type(within(requestConditionsRegion()).getByLabelText('검색어'), 'zzz');
    await user.click(within(requestConditionsRegion()).getByRole('button', { name: '조회' }));
    expect(await within(requestListRegion()).findByText('조건에 맞는 조치 요청이 없습니다.')).toBeInTheDocument();
    expect(within(requestListRegion()).queryByRole('table')).not.toBeInTheDocument();
  });

  it('조회 실패는 다시 시도 안내이고, 다시 시도하면 목록이 보인다', async () => {
    let fail = true;
    server.use(
      http.post(apiUrl(ADMIN_REQUEST_PATHS.list), async ({ request }) => {
        if (!fail) return undefined;
        mockDb.recordCall(requestsCallKey('list'), await request.clone().json());
        return HttpResponse.json({ code: 'INTERNAL_ERROR', message: '오류', trace_id: 't' }, { status: 500 });
      }),
    );
    mockDb.signIn(mockSuperAdmin);
    const { user } = renderApp('/admin/requests');
    const alert = await within(
      await screen.findByRole('region', { name: '조치 요청 목록' }, { timeout: FIRST_LOAD_TIMEOUT_MS }),
    ).findByRole('alert');
    expect(alert).toHaveTextContent('데이터를 불러오지 못했습니다');
    fail = false;
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(requestTableRows()).toHaveLength(expectedRequests().length));
    expect(within(requestListRegion()).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('서버 400 field keyword는 입력란에, page·size는 조건 위 안내로 보인다', async () => {
    let field = 'keyword';
    server.use(
      http.post(apiUrl(ADMIN_REQUEST_PATHS.list), () =>
        HttpResponse.json({ code: 'VALIDATION_ERROR', message: `${field} 값이 올바르지 않습니다.`, field }, { status: 400 }),
      ),
    );
    mockDb.signIn(mockSuperAdmin);
    const first = renderApp('/admin/requests');
    const keyword = await within(
      await screen.findByRole('region', { name: '조회 조건' }, { timeout: FIRST_LOAD_TIMEOUT_MS }),
    ).findByLabelText('검색어');
    await waitFor(() => expect(fieldErrorOf(keyword)).toHaveTextContent('keyword 값이 올바르지 않습니다.'));
    expect(within(requestListRegion()).getByText('조회 조건을 확인해 주세요.')).toBeInTheDocument();
    first.unmount();

    field = 'size';
    mockDb.signIn(mockSuperAdmin);
    renderApp('/admin/requests');
    const conditions = await screen.findByRole('region', { name: '조회 조건' }, { timeout: FIRST_LOAD_TIMEOUT_MS });
    expect(await within(conditions).findByRole('alert')).toHaveTextContent('size 값이 올바르지 않습니다.');
  });
});
