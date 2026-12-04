import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { mockDb } from '../../mocks/db';
import {
  mockAdmin,
  mockMember,
  mockMidAdmin,
  mockSuperAdmin,
  mockTempUser,
  mockUser,
  MOCK_LOCKED_MEMBER_NUMBER,
  type MockAccount,
} from '../../mocks/fixtures';
import { apiUrl, membersCallKey } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import { overridePermissions, visibleText } from '../../test/bins';
import { FIRST_LOAD_TIMEOUT_MS } from '../../test/dashboard';
import {
  basicInfoEntries,
  card,
  memberCalls,
  memberTitle,
  openMemberDetail,
  relaxMembersAsyncTimeout,
  ROLE_TEXT,
  settle,
  STATUS_TEXT,
  VIA_TEXT,
  withMemberActions,
} from '../../test/members';
import { renderApp } from '../../test/renderApp';

relaxMembersAsyncTimeout();

const READ_ONLY = '이 회원은 조회만 할 수 있습니다. 같은 역할 이상의 회원과 본인은 바꿀 수 없습니다.';
const NOT_FOUND = '회원을 찾을 수 없습니다. 삭제되었을 수 있습니다.';

function badges(): string[] {
  const list = screen.getByRole('list', { name: '회원 상태' });
  return within(list)
    .getAllByRole('listitem')
    .map((item) => visibleText(item).trim());
}

/** 바꾸는 조작(버튼·카드)이 보이는지 */
function shownOperations() {
  return {
    edit: screen.queryByRole('region', { name: '정보 수정' }) !== null,
    status:
      screen.queryByRole('button', { name: '비활성화' }) !== null ||
      screen.queryByRole('button', { name: '활성화' }) !== null,
    role: screen.queryByRole('button', { name: '역할 변경' }) !== null,
    temporaryPassword: screen.queryByRole('button', { name: '임시 비밀번호 발급' }) !== null,
    delete: screen.queryByRole('button', { name: '회원 삭제' }) !== null,
    zones: screen.queryByRole('button', { name: '담당 구역 저장' }) !== null,
  };
}

const ALL_SHOWN = { edit: true, status: true, role: true, temporaryPassword: true, delete: true, zones: true };
const NONE_SHOWN = { edit: false, status: false, role: false, temporaryPassword: false, delete: false, zones: false };

/** 상세의 카드가 모두 응답을 받아 그릴 때까지 기다린다(이력 표가 보이면 다 그린 것으로 본다). */
async function waitForCards() {
  await within(card('변경 이력')).findByRole('table');
}

function expectedBasicInfo(account: MockAccount): [string, string][] {
  return [
    ['아이디', account.user.login_id],
    ['표시 이름', account.user.display_name],
    ['이메일', account.profile.email],
    ['휴대전화', account.profile.phone ?? '—'],
    ['역할', ROLE_TEXT[account.user.role]],
    ['상태', STATUS_TEXT[account.profile.status]],
    ['등록 경로', VIA_TEXT[account.profile.registered_via]],
    ['가입일', account.profile.created_at],
    ['최근 변경 시각', account.profile.updated_at ?? account.profile.created_at],
  ];
}

describe('회원 상세(AC-5)', () => {
  it('(①) mock-superadmin이 mock-user01 상세를 열면 전체 이메일·휴대전화·라벨·시각이 목 원본과 같고 조작이 모두 보인다', async () => {
    const { router } = await openMemberDetail(mockSuperAdmin, mockUser);
    await waitForCards();

    expect(basicInfoEntries()).toEqual(expectedBasicInfo(mockUser));
    expect(badges()).toEqual(['사용자', '활성']);
    expect(screen.getByRole('link', { name: '회원 목록으로' })).toHaveAttribute('href', '/admin/members');
    await within(card('담당 구역')).findAllByRole('checkbox');
    expect(shownOperations()).toEqual(ALL_SHOWN);
    expect(screen.queryByText(READ_ONLY)).not.toBeInTheDocument();
    // 상세 카드 순서: 기본 정보 → 정보 수정 → 계정 관리 → 담당 구역 → 변경 이력
    const titles = Array.from(document.querySelectorAll('.page--member-detail h2'), (h2) => h2.textContent);
    expect(titles).toEqual(['기본 정보', '정보 수정', '계정 관리', '담당 구역', '변경 이력']);
    // 삭제는 경고색 테두리 영역에 있다.
    expect(screen.getByRole('button', { name: '회원 삭제' }).closest('.danger-zone')).not.toBeNull();
    expect(router.state.location.search).toBe('');
  });

  it('(②) mock-midadmin이 mock-superadmin 상세를 열면 조작 없이 조회만 할 수 있다는 안내가 보인다', async () => {
    await openMemberDetail(mockMidAdmin, mockSuperAdmin);
    await waitForCards();
    expect(screen.getByText(READ_ONLY)).toBeInTheDocument();
    expect(shownOperations()).toEqual(NONE_SHOWN);
    expect(screen.queryByRole('region', { name: '계정 관리' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /내 정보 화면/ })).not.toBeInTheDocument();
    expect(screen.getByText('관리자 역할은 모든 구역을 조회합니다.')).toBeInTheDocument();
    expect(basicInfoEntries()).toEqual(expectedBasicInfo(mockSuperAdmin));
  });

  it('(②) 본인 상세에는 조작이 없고 내 정보(/admin/me) 링크가 보인다', async () => {
    await openMemberDetail(mockMidAdmin, mockMidAdmin);
    await waitForCards();
    expect(screen.getByText(READ_ONLY)).toBeInTheDocument();
    expect(shownOperations()).toEqual(NONE_SHOWN);
    const link = screen.getByRole('link', { name: '내 정보 화면에서 바꾸기' });
    expect(link).toHaveAttribute('href', '/admin/me');
  });

  it('(③) mock-admin01은 사용자 회원을 바꿀 수 있지만 역할 변경(고를 역할 없음)·삭제(delete 없음)는 없다', async () => {
    await openMemberDetail(mockAdmin, mockUser);
    await waitForCards();
    await within(card('담당 구역')).findAllByRole('checkbox');
    expect(shownOperations()).toEqual({ ...ALL_SHOWN, role: false, delete: false });
    expect(screen.queryByLabelText('새 역할')).not.toBeInTheDocument();
  });

  it.each([
    ['본인(일반 관리자)', mockAdmin],
    ['중간관리자', mockMidAdmin],
  ])('(③) mock-admin01이 %s 상세를 열면 조작이 없다', async (_label, target) => {
    await openMemberDetail(mockAdmin, target);
    await waitForCards();
    expect(shownOperations()).toEqual(NONE_SHOWN);
    expect(screen.getByText(READ_ONLY)).toBeInTheDocument();
  });

  it.each([
    ['없는 UUID', '00000000-0000-4000-8000-000000000000'],
    ['형식이 틀린 ID', 'not-a-valid-id'],
  ])('(④) %s 상세는 찾을 수 없다는 안내와 목록 링크를 보인다', async (_label, memberId) => {
    mockDb.signIn(mockSuperAdmin);
    renderApp(`/admin/members/${memberId}`);
    expect(await screen.findByText(NOT_FOUND, {}, { timeout: FIRST_LOAD_TIMEOUT_MS })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '회원 목록 보기' })).toHaveAttribute('href', '/admin/members');
    expect(screen.queryByRole('region', { name: '기본 정보' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('회원 상세');
  });

  it('(⑤) 잠금 시드 회원은 로그인 잠금, mock-temp01은 임시 비밀번호 변경 필요 배지가 보인다', async () => {
    const locked = mockMember(MOCK_LOCKED_MEMBER_NUMBER);
    await openMemberDetail(mockSuperAdmin, locked);
    expect(badges()).toEqual(['사용자', '활성', '로그인 잠금']);
    expect(screen.getByText('로그인 잠금').closest('.status-badge')).toHaveAttribute('data-tone', 'warning');
  });

  it('(⑤) mock-temp01 상세에 임시 비밀번호 변경 필요 배지가 보인다', async () => {
    await openMemberDetail(mockSuperAdmin, mockTempUser);
    expect(badges()).toEqual(['사용자', '활성', '임시 비밀번호 변경 필요']);
  });

  it('(⑥) update·status가 없는 권한이면 바꾸는 조작은 없고 조회 카드는 보인다', async () => {
    overridePermissions((menus) => withMemberActions(menus, ['read', 'create', 'delete']));
    await openMemberDetail(mockSuperAdmin, mockUser);
    await waitForCards();
    const zones = card('담당 구역');
    await waitFor(() => expect(within(zones).getAllByRole('listitem')).toHaveLength(3));
    expect(shownOperations()).toEqual({ ...NONE_SHOWN, delete: true });
    expect(within(zones).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(card('기본 정보')).toBeInTheDocument();
    expect(card('변경 이력')).toBeInTheDocument();
    // 관리할 수 있는 회원이므로 조회 전용 안내는 없다.
    expect(screen.queryByText(READ_ONLY)).not.toBeInTheDocument();
  });

  it('(R-5 ⑤) 상세 500은 오류 안내와 다시 시도를 보이고, 다시 시도하면 상세를 보인다', async () => {
    let failing = true;
    server.use(
      http.get(apiUrl(`/api/v1/admin/members/${mockUser.user.id}`), () => {
        if (!failing) return undefined;
        mockDb.recordCall(membersCallKey('detail'));
        return HttpResponse.json({ code: 'INTERNAL_ERROR', message: '내부 오류' }, { status: 500 });
      }),
    );
    mockDb.signIn(mockSuperAdmin);
    const { user } = renderApp(`/admin/members/${mockUser.user.id}`);
    const alert = await screen.findByRole('alert', {}, { timeout: FIRST_LOAD_TIMEOUT_MS });
    expect(alert).toHaveTextContent('데이터를 불러오지 못했습니다');
    expect(screen.queryByText(NOT_FOUND)).not.toBeInTheDocument();
    const callsBefore = memberCalls('detail');

    failing = false;
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('heading', { level: 1, name: memberTitle(mockUser) })).toBeInTheDocument();
    expect(memberCalls('detail')).toBeGreaterThan(callsBefore);
    await settle();
  });
});
