import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { ACCOUNT_PATHS } from '../../api/config';
import { FORM_ERROR_SUMMARY, REQUEST_FAILED_MESSAGE } from '../../components/form/formErrors';
import { mockDb } from '../../mocks/db';
import { mockSuperAdmin, mockUser } from '../../mocks/fixtures';
import { apiUrl } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import { fieldErrorOf, renderApp, waitForPath, type RenderedApp } from '../../test/renderApp';
import { PASSWORD_CHANGED_MESSAGE } from './PasswordChangePage';
import { VALIDATION_MESSAGES } from './validation';

const LABELS = {
  current_password: '현재 비밀번호 (필수)',
  new_password: '새 비밀번호 (필수)',
  new_password_confirm: '새 비밀번호 확인 (필수)',
} as const;

type Field = keyof typeof LABELS;
const FIELDS = Object.keys(LABELS) as Field[];

function input(field: Field): HTMLInputElement {
  return screen.getByLabelText(LABELS[field]);
}

async function fillAndSubmit(user: RenderedApp['user'], values: Partial<Record<Field, string>>) {
  for (const [field, value] of Object.entries(values) as [Field, string][]) {
    if (value) await user.type(input(field), value);
  }
  await user.click(screen.getByRole('button', { name: '변경' }));
}

function expectAllCleared() {
  for (const field of FIELDS) expect(input(field)).toHaveValue('');
}

async function openPasswordPage(path: '/me/password' | '/admin/me/password', account = mockUser) {
  mockDb.signIn(account);
  const app = renderApp(path);
  await screen.findByRole('heading', { name: '비밀번호 변경' });
  return app;
}

describe('비밀번호 변경(R-7)', () => {
  it('(①) 빈 값이면 세 입력란에 오류를 보이고 API를 부르지 않는다', async () => {
    const { user } = await openPasswordPage('/me/password');

    await fillAndSubmit(user, {});

    expect(fieldErrorOf(input('current_password'))).toHaveTextContent(
      VALIDATION_MESSAGES.currentPasswordRequired,
    );
    expect(fieldErrorOf(input('new_password'))).toHaveTextContent(
      VALIDATION_MESSAGES.newPasswordRequired,
    );
    expect(fieldErrorOf(input('new_password_confirm'))).toHaveTextContent(
      VALIDATION_MESSAGES.newPasswordConfirmRequired,
    );
    for (const field of FIELDS) expect(input(field)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent(FORM_ERROR_SUMMARY);
    expect(mockDb.callCount('password')).toBe(0);
  });

  it('(①) 새 비밀번호가 11자면 길이 오류이고 API를 부르지 않으며 세 칸을 비운다', async () => {
    const { user } = await openPasswordPage('/me/password');

    await fillAndSubmit(user, {
      current_password: mockUser.password,
      new_password: 'a'.repeat(11),
      new_password_confirm: 'a'.repeat(11),
    });

    expect(fieldErrorOf(input('new_password'))).toHaveTextContent(VALIDATION_MESSAGES.passwordLength);
    expect(input('current_password')).not.toHaveAttribute('aria-invalid');
    expect(mockDb.callCount('password')).toBe(0);
    expectAllCleared();
  });

  it('(①) 새 비밀번호 확인이 다르면 불일치 오류이고 API를 부르지 않는다', async () => {
    const { user } = await openPasswordPage('/me/password');

    await fillAndSubmit(user, {
      current_password: mockUser.password,
      new_password: 'new-password-123',
      new_password_confirm: 'new-password-124',
    });

    expect(fieldErrorOf(input('new_password_confirm'))).toHaveTextContent(
      VALIDATION_MESSAGES.passwordConfirmMismatch,
    );
    expect(mockDb.callCount('password')).toBe(0);
    expectAllCleared();
  });

  it('(②) 성공하면 본문이 맞고 완료 문구를 보이며 세 칸을 비우고, 로그아웃하지 않는다', async () => {
    const { router, user, store } = await openPasswordPage('/me/password');

    await fillAndSubmit(user, {
      current_password: mockUser.password,
      new_password: ' new password 1 ',
      new_password_confirm: ' new password 1 ',
    });

    expect(await screen.findByText(PASSWORD_CHANGED_MESSAGE)).toHaveAttribute('role', 'status');
    expect(mockDb.requestBodies('password')).toEqual([
      {
        current_password: mockUser.password,
        new_password: ' new password 1 ',
        new_password_confirm: ' new password 1 ',
      },
    ]);
    expectAllCleared();
    expect(mockDb.callCount('logout')).toBe(0);
    expect(store.getState().auth).toMatchObject({
      status: 'authenticated',
      user: { login_id: mockUser.user.login_id },
    });
    expect(router.state.location.pathname).toBe('/me/password');
    // 지금 세션이 그대로라 보호 API를 계속 쓸 수 있다(A12).
    expect(mockDb.currentSession()).not.toBeNull();
    expect(mockDb.findAccountByLoginId('mock-user01')?.password).toBe(' new password 1 ');
    // 비밀번호가 스토어에 남지 않는다.
    expect(JSON.stringify(store.getState())).not.toContain('new password 1');
  });

  it('(③) 서버 400 field: current_password는 현재 비밀번호 입력란에 보이고 세 칸을 비운다', async () => {
    const { user, store } = await openPasswordPage('/me/password');

    await fillAndSubmit(user, {
      current_password: 'wrong-current-password',
      new_password: 'new-password-123',
      new_password_confirm: 'new-password-123',
    });

    await expect.poll(() => fieldErrorOf(input('current_password'))?.textContent).toBe(
      '현재 비밀번호가 올바르지 않습니다.',
    );
    expect(input('current_password')).toHaveAttribute('aria-invalid', 'true');
    expect(input('new_password')).not.toHaveAttribute('aria-invalid');
    expect(screen.getByRole('alert')).toHaveTextContent(FORM_ERROR_SUMMARY);
    expect(screen.queryByText(PASSWORD_CHANGED_MESSAGE)).not.toBeInTheDocument();
    expectAllCleared();
    expect(mockDb.callCount('password')).toBe(1);
    expect(mockDb.findAccountByLoginId('mock-user01')?.password).toBe(mockUser.password);
    expect(store.getState().auth.status).toBe('authenticated');
  });

  it('네트워크 오류는 입력란 오류가 아닌 재시도 안내이고 세 칸을 비운다', async () => {
    server.use(http.put(apiUrl(ACCOUNT_PATHS.password), () => HttpResponse.error()));
    const { user } = await openPasswordPage('/me/password');

    await fillAndSubmit(user, {
      current_password: mockUser.password,
      new_password: 'new-password-123',
      new_password_confirm: 'new-password-123',
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(REQUEST_FAILED_MESSAGE);
    for (const field of FIELDS) expect(input(field)).not.toHaveAttribute('aria-invalid');
    expectAllCleared();
  });

  it('취소 링크는 같은 영역의 내 정보로 간다', async () => {
    const { router, user } = await openPasswordPage('/me/password');

    await user.click(screen.getByRole('link', { name: '취소' }));

    await waitForPath(router, '/me');
    expect(await screen.findByRole('heading', { name: '내 정보' })).toBeInTheDocument();
  });

  it('관리자 영역 /admin/me/password도 같은 기능이고 취소는 /admin/me로 간다', async () => {
    const { user } = await openPasswordPage('/admin/me/password', mockSuperAdmin);
    expect(screen.getByRole('link', { name: '취소' })).toHaveAttribute('href', '/admin/me');

    await fillAndSubmit(user, {
      current_password: mockSuperAdmin.password,
      new_password: 'admin-new-password',
      new_password_confirm: 'admin-new-password',
    });

    expect(await screen.findByText(PASSWORD_CHANGED_MESSAGE)).toBeInTheDocument();
    expect(mockDb.callCount('logout')).toBe(0);
    expectAllCleared();
  });
});
