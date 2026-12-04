import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { ADMIN_MEMBER_PATHS } from '../../api/config';
import { mockDb } from '../../mocks/db';
import { mockSuperAdmin, mockUser } from '../../mocks/fixtures';
import { apiUrl, membersCallKey } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import { overridePermissions } from '../../test/bins';
import { FIRST_LOAD_TIMEOUT_MS } from '../../test/dashboard';
import {
  allMemberCalls,
  expectedMemberRow,
  expectedMembers,
  lastSearchBody,
  memberCalls,
  memberConditionsRegion,
  memberListRegion,
  memberTableRows,
  openMemberList,
  relaxMembersAsyncTimeout,
  searchBodies,
  settle,
  waitForMemberListLoaded,
  waitForMemberListShown,
  withMemberActions,
} from '../../test/members';
import { renderApp } from '../../test/renderApp';

relaxMembersAsyncTimeout();

const MASKED_NOTE = '이메일과 휴대전화는 일부를 가려 보여 줍니다. 전체 값은 상세에서 확인합니다.';
const EMPTY = '조건에 맞는 회원이 없습니다.';

describe('회원 목록 기본(AC-3)', () => {
  it('(①②③) 첫 search 본문·행 순서·가린 값·라벨·가입일이 목 원본으로 다시 계산한 값과 같고 총 N명 중 1–20과 회원 등록이 보인다', async () => {
    const { router } = await openMemberList(mockSuperAdmin);

    expect(searchBodies()[0]).toEqual({ keyword: null, role: null, status: null, page: 1, size: 20 });
    const expected = expectedMembers();
    await waitFor(() => expect(memberTableRows()).toEqual(expected.slice(0, 20).map(expectedMemberRow)));
    // 가린 값 예: mock-user01(이메일 user01@…, 휴대전화 11자리)·mock-admin01(10자리)
    const rows = memberTableRows();
    expect(rows.find((row) => row[0] === 'mock-user01')?.slice(2, 4)).toEqual(['us***@mock.example', '010****5678']);
    expect(rows.find((row) => row[0] === 'mock-admin01')?.slice(2, 4)).toEqual(['ad***@mock.example', '021***5678']);
    expect(within(memberListRegion()).getByText(`총 ${expected.length}명 중 1–20`)).toBeInTheDocument();
    expect(within(memberListRegion()).getByText(MASKED_NOTE)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '회원 등록' })).toHaveAttribute('href', '/admin/members/new');
    // 상태는 글자와 색(배지)을 함께 쓴다.
    const inactiveCell = within(memberListRegion()).getAllByText('비활성')[0];
    expect(inactiveCell.closest('.status-badge')).toHaveAttribute('data-tone', 'warning');
    expect(router.state.location.search).toBe('');
  });

  it('(④) create가 없는 권한이면 회원 등록이 없고 /admin/members/new를 직접 열면 403이다', async () => {
    overridePermissions((menus) => withMemberActions(menus, ['read', 'update', 'delete', 'status']));
    await openMemberList(mockSuperAdmin);
    expect(screen.queryByRole('link', { name: '회원 등록' })).not.toBeInTheDocument();
    expect(memberTableRows()).toHaveLength(20);

    mockDb.signIn(mockSuperAdmin);
    renderApp('/admin/members/new');
    expect(await screen.findByRole('heading', { name: '권한 없음' }, { timeout: FIRST_LOAD_TIMEOUT_MS })).toBeInTheDocument();
    expect(screen.queryByLabelText('초기 비밀번호')).not.toBeInTheDocument();
  });

  it('(⑤) mock-user01이 /admin/members를 열면 403이고 회원 API를 부르지 않는다', async () => {
    mockDb.signIn(mockUser);
    renderApp('/admin/members');
    expect(await screen.findByRole('heading', { name: '권한 없음' }, { timeout: FIRST_LOAD_TIMEOUT_MS })).toBeInTheDocument();
    await settle();
    expect(allMemberCalls()).toBe(0);

    mockDb.signIn(mockUser);
    renderApp('/admin/members/mock-user-0002');
    expect(await screen.findAllByRole('heading', { name: '권한 없음' })).not.toHaveLength(0);
    await settle();
    expect(allMemberCalls()).toBe(0);
  });
});

describe('회원 목록 조작(AC-4)', () => {
  it('(①⑧) 검색어 " Member "·역할 사용자·상태 비활성으로 조회하면 본문이 정규화 값이고 행이 기대값과 같다', async () => {
    const { user, router } = await openMemberList(mockSuperAdmin);
    const conditions = memberConditionsRegion();
    await user.type(within(conditions).getByLabelText('검색어'), ' Member ');
    await user.selectOptions(within(conditions).getByLabelText('역할'), 'user');
    await user.selectOptions(within(conditions).getByLabelText('상태'), 'inactive');
    expect(router.state.location.search).toBe('');
    await user.click(within(conditions).getByRole('button', { name: '조회' }));

    await waitFor(() =>
      expect(lastSearchBody()).toEqual({ keyword: 'Member', role: 'user', status: 'inactive', page: 1, size: 20 }),
    );
    const expected = expectedMembers({ keyword: 'Member', role: 'user', status: 'inactive' });
    expect(expected.length).toBeGreaterThan(0);
    await waitFor(() => expect(memberTableRows()).toEqual(expected.map(expectedMemberRow)));
    expect(within(memberListRegion()).getByText(`총 ${expected.length}명 중 1–${expected.length}`)).toBeInTheDocument();
    // 입력란에는 앞뒤 공백을 뺀 값이 남는다.
    expect(within(conditions).getByLabelText('검색어')).toHaveValue('Member');
    expect(router.state.location.search).toBe('');
  });

  it('(②) 101자 검색어는 입력란 오류이고 search를 다시 부르지 않는다. 100자는 부른다', async () => {
    const { user } = await openMemberList(mockSuperAdmin);
    const callsBefore = memberCalls('search');
    const keyword = within(memberConditionsRegion()).getByLabelText('검색어');
    await user.click(keyword);
    await user.paste('가'.repeat(101));
    await user.click(within(memberConditionsRegion()).getByRole('button', { name: '조회' }));

    expect(await within(memberConditionsRegion()).findByText('검색어는 100자 이하로 입력해 주세요.')).toBeInTheDocument();
    expect(keyword).toHaveAttribute('aria-invalid', 'true');
    expect(keyword).toHaveFocus();
    await settle();
    expect(memberCalls('search')).toBe(callsBefore);

    await user.clear(keyword);
    await user.paste('😀'.repeat(100));
    await user.click(within(memberConditionsRegion()).getByRole('button', { name: '조회' }));
    await waitFor(() => expect(lastSearchBody()).toMatchObject({ keyword: '😀'.repeat(100) }));
    expect(keyword).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('(③⑧) 행 수 10 → 다음을 누르면 page 2이고 총 N명 중 11–20이 보인다. 조건을 바꾸면 1쪽으로 간다', async () => {
    const { user, router } = await openMemberList(mockSuperAdmin);
    const total = expectedMembers().length;
    await user.selectOptions(within(memberListRegion()).getByLabelText('한 페이지 행 수'), '10');
    await waitFor(() => expect(lastSearchBody()).toMatchObject({ page: 1, size: 10 }));
    await waitForMemberListLoaded();
    await waitFor(() => expect(memberTableRows()).toHaveLength(10));

    await user.click(within(memberListRegion()).getByRole('button', { name: '다음' }));
    await waitFor(() => expect(lastSearchBody()).toMatchObject({ page: 2, size: 10 }));
    await waitForMemberListLoaded();
    expect(await within(memberListRegion()).findByText(`총 ${total}명 중 11–20`)).toBeInTheDocument();
    expect(memberTableRows()).toEqual(expectedMembers().slice(10, 20).map(expectedMemberRow));
    expect(within(memberListRegion()).getByRole('button', { name: '2쪽' })).toHaveAttribute('aria-current', 'page');
    expect(router.state.location.search).toBe('');

    await user.selectOptions(within(memberConditionsRegion()).getByLabelText('역할'), 'admin');
    await user.click(within(memberConditionsRegion()).getByRole('button', { name: '조회' }));
    await waitFor(() =>
      expect(lastSearchBody()).toEqual({ keyword: null, role: 'admin', status: null, page: 1, size: 10 }),
    );
    await waitForMemberListLoaded();
    await waitFor(() => expect(memberTableRows()).toEqual(expectedMembers({ role: 'admin' }).map(expectedMemberRow)));
    expect(router.state.location.search).toBe('');
  });

  it('(④) 조건에 맞는 회원이 없으면 안내가 보이고 표·가림 안내는 없다', async () => {
    const { user } = await openMemberList(mockSuperAdmin);
    await user.type(within(memberConditionsRegion()).getByLabelText('검색어'), 'no-such-member');
    await user.click(within(memberConditionsRegion()).getByRole('button', { name: '조회' }));

    expect(await within(memberListRegion()).findByText(EMPTY)).toBeInTheDocument();
    expect(within(memberListRegion()).queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByText(MASKED_NOTE)).not.toBeInTheDocument();
    expect(screen.queryByText(/총 .*명 중/)).not.toBeInTheDocument();
  });

  it('(⑤) search 500이면 오류 안내와 다시 시도를 보이고, 다시 시도가 성공하면 행을 보인다', async () => {
    let failing = true;
    server.use(
      http.post(apiUrl(ADMIN_MEMBER_PATHS.search), async ({ request }) => {
        if (!failing) return undefined;
        mockDb.recordCall(membersCallKey('search'), await request.clone().json());
        return HttpResponse.json({ code: 'INTERNAL_ERROR', message: '내부 오류' }, { status: 500 });
      }),
    );
    mockDb.signIn(mockSuperAdmin);
    const { user } = renderApp('/admin/members');
    await screen.findByRole('heading', { level: 1, name: '회원 관리' }, { timeout: FIRST_LOAD_TIMEOUT_MS });

    const alert = await within(memberListRegion()).findByRole('alert');
    expect(alert).toHaveTextContent('데이터를 불러오지 못했습니다');
    expect(within(memberListRegion()).queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByText(EMPTY)).not.toBeInTheDocument();
    expect(memberConditionsRegion()).toBeInTheDocument();
    const callsBeforeRetry = memberCalls('search');

    failing = false;
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));
    await waitForMemberListShown();
    await waitFor(() => expect(memberTableRows()).toEqual(expectedMembers().slice(0, 20).map(expectedMemberRow)));
    expect(memberCalls('search')).toBeGreaterThan(callsBeforeRetry);
    expect(within(memberListRegion()).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('(R-3 ①) 서버 400의 field는 해당 입력란에 붙인다', async () => {
    server.use(
      http.post(apiUrl(ADMIN_MEMBER_PATHS.search), async ({ request }) => {
        const body = (await request.clone().json()) as Record<string, unknown>;
        if (body.role !== 'mid_admin') return undefined;
        mockDb.recordCall(membersCallKey('search'), body);
        return HttpResponse.json(
          { code: 'VALIDATION_ERROR', message: '역할 값이 올바르지 않습니다.', field: 'role' },
          { status: 400 },
        );
      }),
    );
    const { user } = await openMemberList(mockSuperAdmin);
    await user.selectOptions(within(memberConditionsRegion()).getByLabelText('역할'), 'mid_admin');
    await user.click(within(memberConditionsRegion()).getByRole('button', { name: '조회' }));

    expect(await within(memberConditionsRegion()).findByText('역할 값이 올바르지 않습니다.')).toBeInTheDocument();
    expect(within(memberConditionsRegion()).getByLabelText('역할')).toHaveAttribute('aria-invalid', 'true');
    expect(within(memberListRegion()).getByText('조회 조건을 확인해 주세요.')).toBeInTheDocument();
  });
});
