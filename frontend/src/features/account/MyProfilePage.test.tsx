import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { api } from '../../api/api';
import { ACCOUNT_PATHS } from '../../api/config';
import { FORM_ERROR_SUMMARY, REQUEST_FAILED_MESSAGE } from '../../components/form/formErrors';
import { mockDb } from '../../mocks/db';
import { mockSuperAdmin, mockUser } from '../../mocks/fixtures';
import { apiUrl } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import { fieldErrorOf, renderApp, type RenderedApp } from '../../test/renderApp';
import { PROFILE_SAVED_MESSAGE } from './MyProfilePage';
import { VALIDATION_MESSAGES } from './validation';

const LABELS = {
  display_name: '표시 이름 (필수)',
  email: '이메일 (필수)',
  phone: '휴대전화 (선택)',
} as const;

type Field = keyof typeof LABELS;

function input(field: Field): HTMLInputElement {
  return screen.getByLabelText(LABELS[field]);
}

async function replace(user: RenderedApp['user'], field: Field, value: string) {
  await user.clear(input(field));
  if (value) await user.type(input(field), value);
}

function summaryRegion() {
  return screen.getByRole('region', { name: '계정 정보(조회 전용)' });
}

/** 보조 기술이 읽는 글자만(aria-hidden 장식 기호 제외) */
function visibleText(element: Element | null): string {
  if (!element) return '';
  const clone = element.cloneNode(true) as Element;
  clone.querySelectorAll('[aria-hidden="true"]').forEach((node) => node.remove());
  return clone.textContent ?? '';
}

/** 조회 전용 영역의 [용어, 값] 목록 */
function summaryEntries(): [string, string][] {
  const terms = Array.from(summaryRegion().querySelectorAll('dt'));
  return terms.map((dt) => [visibleText(dt), visibleText(dt.nextElementSibling)]);
}

async function openProfile(path: '/me' | '/admin/me', account = mockUser) {
  mockDb.signIn(account);
  const app = renderApp(path);
  await screen.findByRole('region', { name: '계정 정보(조회 전용)' });
  return app;
}

describe('내 정보(R-6)', () => {
  it('(①) 불러오는 동안 스피너를 보이고, GET /api/v1/me 값을 한국어 역할·상태·등록 경로로 조회 전용 영역에 보인다', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.get(
        apiUrl(ACCOUNT_PATHS.profile),
        async () => {
          await gate;
          mockDb.recordCall('profile');
          return HttpResponse.json(mockDb.toProfile(mockDb.currentAccount()!));
        },
        { once: true },
      ),
    );
    mockDb.signIn(mockUser);
    renderApp('/me');

    expect(await screen.findByRole('heading', { name: '내 정보' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('내 정보를 불러오는 중입니다');
    expect(screen.queryByLabelText(LABELS.display_name)).not.toBeInTheDocument();

    release();

    await screen.findByRole('region', { name: '계정 정보(조회 전용)' });
    expect(summaryEntries()).toEqual([
      ['아이디', 'mock-user01'],
      ['역할', '사용자'],
      ['계정 상태', '활성'],
      ['가입일', '2026-12-02 10:30:00'],
      ['등록 경로', '직접 가입'],
    ]);
    const badge = within(summaryRegion()).getByText('활성');
    expect(badge).toHaveClass('status-badge', 'status-badge--normal');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    // 수정 폼은 불러온 값으로 시작한다. 조회 전용 값은 입력란이 아니다.
    expect(input('display_name')).toHaveValue('목업 사용자');
    expect(input('email')).toHaveValue('user01@mock.example');
    expect(input('phone')).toHaveValue('01012345678');
    expect(within(summaryRegion()).queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('비활성 계정 상태는 비활성 글자와 경고색 배지로 보인다', async () => {
    server.use(
      http.get(apiUrl(ACCOUNT_PATHS.profile), () =>
        HttpResponse.json({ ...mockDb.toProfile(mockDb.currentAccount()!), status: 'inactive' }),
      ),
    );
    await openProfile('/me');

    const badge = within(summaryRegion()).getByText('비활성');
    expect(badge).toHaveClass('status-badge--warning');
  });

  it('(②) 저장하면 정규화한 PATCH 본문을 보내고 응답 값·저장 안내를 보이며 헤더 이름을 바꾼다', async () => {
    const { user } = await openProfile('/me');
    await replace(user, 'display_name', '  새 이름  ');
    await replace(user, 'email', ' New.Mail@Example.com ');
    await replace(user, 'phone', '010-9876 5432');

    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByText(PROFILE_SAVED_MESSAGE)).toHaveAttribute('role', 'status');
    expect(mockDb.requestBodies('profile:update')).toEqual([
      // 이메일은 서버와 같게 소문자로 정규화해 보낸다(S3 R-3 ①).
      { display_name: '새 이름', email: 'new.mail@example.com', phone: '01098765432' },
    ]);
    // 입력란은 서버 응답(정규화된 최신 값)을 보여 준다.
    expect(input('display_name')).toHaveValue('새 이름');
    expect(input('email')).toHaveValue('new.mail@example.com');
    expect(input('phone')).toHaveValue('01098765432');
    const header = screen.getByRole('banner');
    expect(within(header).getByText('새 이름')).toBeInTheDocument();
    expect(within(header).queryByText('목업 사용자')).not.toBeInTheDocument();
    // 조회 전용 값은 그대로다.
    expect(summaryEntries()[0]).toEqual(['아이디', 'mock-user01']);
  });

  it('(②) 저장 뒤 취소하면 마지막으로 받은 값(저장 응답)으로 되돌린다', async () => {
    const { user } = await openProfile('/me');
    await replace(user, 'display_name', '저장한 이름');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await screen.findByText(PROFILE_SAVED_MESSAGE);

    await replace(user, 'display_name', '저장 안 한 이름');
    await user.click(screen.getByRole('button', { name: '취소' }));

    expect(input('display_name')).toHaveValue('저장한 이름');
    expect(mockDb.callCount('profile:update')).toBe(1);
  });

  it('(S2 권고) 입력 중에 같은 프로필로 다시 불러와도 폼을 다시 만들지 않아 입력값이 그대로이고, 저장하면 서버 응답 값을 보인다', async () => {
    const { user, store } = await openProfile('/me');
    await replace(user, 'display_name', '입력 중인 이름');
    await replace(user, 'email', ' Typed@Example.com ');
    const callsBefore = mockDb.callCount('profile');

    // 백그라운드 재조회(같은 프로필). 예전에는 조회 완료 시각이 바뀌어 폼이 다시 마운트되며 입력값이 사라졌다.
    await act(async () => {
      await store.dispatch(
        api.endpoints.getMyProfile.initiate(undefined, { forceRefetch: true, subscribe: false }),
      );
    });

    expect(mockDb.callCount('profile')).toBe(callsBefore + 1);
    expect(input('display_name')).toHaveValue('입력 중인 이름');
    expect(input('email')).toHaveValue(' Typed@Example.com ');

    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByText(PROFILE_SAVED_MESSAGE)).toBeInTheDocument();
    // 서버 응답(정규화된 값)이 폼에 보인다.
    expect(input('display_name')).toHaveValue('입력 중인 이름');
    expect(input('email')).toHaveValue('typed@example.com');
    expect(input('phone')).toHaveValue('01012345678');
  });

  it('(S2 권고) 고치지 않은 폼은 다시 불러온 새 값으로 바뀐다', async () => {
    const { store } = await openProfile('/me');
    mockDb.updateProfile(mockUser.user.id, {
      display_name: '다른 기기에서 바꾼 이름',
      email: 'user01@mock.example',
      phone: '01012345678',
    });

    act(() => {
      void store.dispatch(
        api.endpoints.getMyProfile.initiate(undefined, { forceRefetch: true, subscribe: false }),
      );
    });

    await waitFor(() => expect(input('display_name')).toHaveValue('다른 기기에서 바꾼 이름'));
  });

  it('(③) 휴대전화를 비우고 저장하면 phone: null을 보내 삭제한다', async () => {
    const { user } = await openProfile('/me');
    await replace(user, 'phone', '');

    await user.click(screen.getByRole('button', { name: '저장' }));

    await screen.findByText(PROFILE_SAVED_MESSAGE);
    expect(mockDb.requestBodies('profile:update')).toEqual([
      { display_name: '목업 사용자', email: 'user01@mock.example', phone: null },
    ]);
    expect(input('phone')).toHaveValue('');
    expect(mockDb.findAccountByLoginId('mock-user01')?.profile.phone).toBeNull();
  });

  it('(④) 취소하면 API를 부르지 않고 마지막으로 불러온 값으로 돌아간다', async () => {
    const { user } = await openProfile('/me');
    const profileCalls = mockDb.callCount('profile');
    await replace(user, 'display_name', '바꾸던 이름');
    await replace(user, 'email', 'bad');
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(fieldErrorOf(input('email'))).toHaveTextContent(VALIDATION_MESSAGES.emailFormat);

    await user.click(screen.getByRole('button', { name: '취소' }));

    expect(input('display_name')).toHaveValue('목업 사용자');
    expect(input('email')).toHaveValue('user01@mock.example');
    expect(input('phone')).toHaveValue('01012345678');
    expect(input('email')).not.toHaveAttribute('aria-invalid');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(mockDb.callCount('profile:update')).toBe(0);
    expect(mockDb.callCount('profile')).toBe(profileCalls);
  });

  it('클라이언트 검증 오류면 PATCH를 부르지 않고 입력란에 오류를 보인다', async () => {
    const { user } = await openProfile('/me');
    await replace(user, 'display_name', '   ');
    await replace(user, 'phone', '010-123');

    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(fieldErrorOf(input('display_name'))).toHaveTextContent(
      VALIDATION_MESSAGES.displayNameRequired,
    );
    expect(fieldErrorOf(input('phone'))).toHaveTextContent(VALIDATION_MESSAGES.phoneFormat);
    expect(input('phone')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent(FORM_ERROR_SUMMARY);
    expect(mockDb.callCount('profile:update')).toBe(0);
  });

  it('(⑤) 409 field: email은 이메일 입력란에 보이고 조회 전용 값·헤더 이름은 그대로다', async () => {
    const { user } = await openProfile('/me');
    const before = summaryEntries();
    await replace(user, 'display_name', '바꾸려던 이름');
    // 다른 계정의 이메일(대소문자만 다름)
    await replace(user, 'email', mockSuperAdmin.profile.email.toUpperCase());

    await user.click(screen.getByRole('button', { name: '저장' }));

    await expect.poll(() => fieldErrorOf(input('email'))?.textContent).toBe(
      '이미 사용 중인 이메일입니다.',
    );
    expect(input('email')).toHaveAttribute('aria-invalid', 'true');
    expect(summaryEntries()).toEqual(before);
    expect(input('display_name')).toHaveValue('바꾸려던 이름');
    expect(within(screen.getByRole('banner')).getByText('목업 사용자')).toBeInTheDocument();
    expect(screen.queryByText(PROFILE_SAVED_MESSAGE)).not.toBeInTheDocument();
    expect(mockDb.findAccountByLoginId('mock-user01')?.user.display_name).toBe('목업 사용자');
  });

  it('본인의 기존 이메일(대소문자만 다름)은 중복이 아니다', async () => {
    const { user } = await openProfile('/me');
    await replace(user, 'email', 'USER01@mock.example');

    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByText(PROFILE_SAVED_MESSAGE)).toBeInTheDocument();
    // 이메일은 소문자로 정규화해 보내고, 입력란은 서버 응답(정규화 값)을 보인다(S3 R-3 ①).
    expect(mockDb.requestBodies('profile:update')).toEqual([
      expect.objectContaining({ email: 'user01@mock.example' }),
    ]);
    expect(input('email')).toHaveValue('user01@mock.example');
  });

  it('저장이 500이면 재시도 안내를 보이고 입력값을 유지한다', async () => {
    server.use(
      http.patch(apiUrl(ACCOUNT_PATHS.profile), () => new HttpResponse(null, { status: 500 })),
    );
    const { user } = await openProfile('/me');
    await replace(user, 'display_name', '유지할 이름');

    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(REQUEST_FAILED_MESSAGE);
    expect(input('display_name')).toHaveValue('유지할 이름');
    expect(input('display_name')).not.toHaveAttribute('aria-invalid');
  });

  it('(⑥) 조회 실패는 데이터를 불러오지 못했습니다와 다시 시도를 보이고, 다시 시도하면 다시 불러온다', async () => {
    server.use(
      http.get(
        apiUrl(ACCOUNT_PATHS.profile),
        () => {
          mockDb.recordCall('profile');
          return new HttpResponse(null, { status: 500 });
        },
        { once: true },
      ),
    );
    mockDb.signIn(mockUser);
    const { user } = renderApp('/me');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('데이터를 불러오지 못했습니다');
    expect(screen.queryByRole('region', { name: '계정 정보(조회 전용)' })).not.toBeInTheDocument();
    expect(mockDb.callCount('profile')).toBe(1);

    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));

    await screen.findByRole('region', { name: '계정 정보(조회 전용)' });
    expect(mockDb.callCount('profile')).toBe(2);
    expect(input('display_name')).toHaveValue('목업 사용자');
  });

  it.each(['/me', '/admin/me'] as const)(
    '(S5 권고 대조) %s 내 정보 폼은 본인 계정용 autocomplete를 그대로 쓴다',
    async (path) => {
      await openProfile(path, path === '/me' ? mockUser : mockSuperAdmin);
      expect(input('display_name')).toHaveAttribute('autocomplete', 'nickname');
      expect(input('email')).toHaveAttribute('autocomplete', 'email');
      expect(input('phone')).toHaveAttribute('autocomplete', 'tel');
    },
  );

  it('같은 영역의 비밀번호 변경 화면 링크가 있다', async () => {
    await openProfile('/me');
    expect(screen.getByRole('link', { name: '비밀번호 변경하기' })).toHaveAttribute(
      'href',
      '/me/password',
    );
  });

  it('(⑦) mock-superadmin으로 /admin/me가 관리자 사이드바와 함께 같은 기능으로 동작한다', async () => {
    const { user } = await openProfile('/admin/me', mockSuperAdmin);

    const nav = screen.getByRole('navigation', { name: '주 메뉴' });
    expect(within(nav).getByRole('link', { name: '회원 관리' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: '내 정보' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(summaryEntries()).toEqual([
      ['아이디', 'mock-superadmin'],
      ['역할', '최고관리자'],
      ['계정 상태', '활성'],
      ['가입일', '2026-12-01 09:00:00'],
      ['등록 경로', '관리자 등록'],
    ]);
    expect(input('phone')).toHaveValue('');
    expect(screen.getByRole('link', { name: '비밀번호 변경하기' })).toHaveAttribute(
      'href',
      '/admin/me/password',
    );

    await replace(user, 'display_name', ' 새 최고관리자 ');
    await replace(user, 'phone', '02-1234-5678');
    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByText(PROFILE_SAVED_MESSAGE)).toBeInTheDocument();
    expect(mockDb.requestBodies('profile:update')).toEqual([
      { display_name: '새 최고관리자', email: 'superadmin@mock.example', phone: '0212345678' },
    ]);
    expect(within(screen.getByRole('banner')).getByText('새 최고관리자')).toBeInTheDocument();
  });

  it('권한 메뉴에서 내 정보가 빠지면 /me는 권한 없음 화면이다(MenuRoute 판정 유지)', async () => {
    mockDb.setMenus('user', []);
    mockDb.signIn(mockUser);
    renderApp('/me');

    expect(await screen.findByRole('heading', { name: '권한 없음' })).toBeInTheDocument();
    expect(mockDb.callCount('profile')).toBe(0);
  });
});
