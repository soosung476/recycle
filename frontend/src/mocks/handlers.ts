/**
 * MSW 목 API 핸들러(임시 계약). 브라우저 워커와 테스트(msw/node)가 같은 핸들러를 쓴다.
 */
import { http, HttpResponse } from 'msw';
import { ACCOUNT_PATHS, API_BASE_URL, AUTH_PATHS } from '../api/config';
import { isAdminRole, type ApiErrorBody, type LoginRequest, type Role } from '../api/types';
import {
  validatePasswordChange,
  validateProfileUpdate,
  validateSignup,
  validateTemporaryPasswordChange,
} from '../features/account/validation';
import type { FieldErrors } from '../components/form/formErrors';
import { mockDb } from './db';

export function apiUrl(path: string): string {
  return `${API_BASE_URL}${path}`;
}

function errorResponse(status: number, body: ApiErrorBody) {
  return HttpResponse.json(body, { status });
}

const noContent = () => new HttpResponse(null, { status: 204 });

const unauthorized = () =>
  errorResponse(401, { code: 'UNAUTHORIZED', message: '로그인이 필요합니다.' });

/** 관리자 역할·없는 아이디·틀린 비밀번호·다른 영역 계정 모두 같은 응답이다. */
const invalidCredentials = () =>
  errorResponse(401, {
    code: 'INVALID_CREDENTIALS',
    message: '아이디 또는 비밀번호가 올바르지 않습니다.',
  });

function isLoginRequest(value: unknown): value is LoginRequest {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.login_id === 'string' && typeof record.password === 'string';
}

async function readJson(request: Request): Promise<unknown> {
  return request.json().catch(() => null);
}

/** 본문에서 문자열 항목을 꺼낸다. 없거나 문자열이 아니면 빈 값(=필수 누락)으로 본다. */
function stringField(body: unknown, key: string): string {
  if (typeof body !== 'object' || body === null) return '';
  const value = (body as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : '';
}

/** 서버도 화면과 같은 규칙으로 다시 검사한다. 첫 오류 항목을 field로 돌려준다(400). */
function validationError(errors: FieldErrors<string>) {
  const [field, message] = Object.entries(errors)[0] as [string, string];
  return errorResponse(400, { code: 'VALIDATION_ERROR', message, field });
}

/** 로그인 영역 분리(R-1 ①②): 영역에 맞지 않는 역할은 비밀번호가 맞아도 401이고 세션을 만들지 않는다. */
function loginHandler(path: string, callKey: string, allowRole: (role: Role) => boolean) {
  return http.post(apiUrl(path), async ({ request }) => {
    const body = await readJson(request);
    mockDb.recordCall(callKey, body);
    const account = isLoginRequest(body) ? mockDb.authenticate(body.login_id, body.password) : null;
    if (!account || !allowRole(account.user.role)) return invalidCredentials();
    return HttpResponse.json(mockDb.signIn(account));
  });
}

export const handlers = [
  loginHandler(AUTH_PATHS.login, 'login', (role) => role === 'user'),
  loginHandler(AUTH_PATHS.adminLogin, 'admin-login', (role) => isAdminRole(role)),

  http.get(apiUrl(AUTH_PATHS.me), () => {
    mockDb.recordCall('me');
    const session = mockDb.currentSession();
    return session ? HttpResponse.json(session) : unauthorized();
  }),

  http.post(apiUrl(AUTH_PATHS.refresh), () => {
    mockDb.recordCall('refresh');
    const accessExpiresAt = mockDb.refresh();
    return accessExpiresAt
      ? HttpResponse.json({ access_expires_at: accessExpiresAt })
      : unauthorized();
  }),

  // 여러 번 불려도 204다.
  http.post(apiUrl(AUTH_PATHS.logout), () => {
    mockDb.recordCall('logout');
    mockDb.signOut();
    return noContent();
  }),

  http.get(apiUrl(AUTH_PATHS.permissions), () => {
    mockDb.recordCall('permissions');
    const session = mockDb.currentSession();
    if (!session) return unauthorized();
    return HttpResponse.json({ menus: mockDb.menusFor(session.user.role) });
  }),

  http.post(apiUrl(AUTH_PATHS.signup), async ({ request }) => {
    const body = await readJson(request);
    mockDb.recordCall('signup', body);
    const phone = (body as Record<string, unknown> | null)?.phone;
    const result = validateSignup({
      login_id: stringField(body, 'login_id'),
      display_name: stringField(body, 'display_name'),
      email: stringField(body, 'email'),
      phone: typeof phone === 'string' ? phone : '',
      password: stringField(body, 'password'),
      password_confirm: stringField(body, 'password_confirm'),
    });
    if (!result.ok) return validationError(result.errors);
    if (mockDb.isLoginIdTaken(result.value.login_id)) {
      return errorResponse(409, {
        code: 'DUPLICATE_LOGIN_ID',
        message: '이미 사용 중인 아이디입니다.',
        field: 'login_id',
      });
    }
    if (mockDb.isEmailTaken(result.value.email)) {
      return errorResponse(409, {
        code: 'DUPLICATE_EMAIL',
        message: '이미 사용 중인 이메일입니다.',
        field: 'email',
      });
    }
    mockDb.createAccount(result.value);
    return new HttpResponse(null, { status: 201 });
  }),

  http.get(apiUrl(ACCOUNT_PATHS.profile), () => {
    mockDb.recordCall('profile');
    const account = mockDb.currentAccount();
    return account ? HttpResponse.json(mockDb.toProfile(account)) : unauthorized();
  }),

  http.patch(apiUrl(ACCOUNT_PATHS.profile), async ({ request }) => {
    const body = await readJson(request);
    mockDb.recordCall('profile:update', body);
    const account = mockDb.currentAccount();
    if (!account) return unauthorized();
    const phone = (body as Record<string, unknown> | null)?.phone;
    const result = validateProfileUpdate({
      display_name: stringField(body, 'display_name'),
      email: stringField(body, 'email'),
      phone: typeof phone === 'string' ? phone : '',
    });
    if (!result.ok) return validationError(result.errors);
    if (mockDb.isEmailTaken(result.value.email, account.user.id)) {
      return errorResponse(409, {
        code: 'DUPLICATE_EMAIL',
        message: '이미 사용 중인 이메일입니다.',
        field: 'email',
      });
    }
    return HttpResponse.json(mockDb.toProfile(mockDb.updateProfile(account.user.id, result.value)));
  }),

  // 비밀번호 변경은 지금 세션과 다른 기기의 로그인을 유지한다(A12).
  http.put(apiUrl(ACCOUNT_PATHS.password), async ({ request }) => {
    const body = await readJson(request);
    mockDb.recordCall('password', body);
    const account = mockDb.currentAccount();
    if (!account) return unauthorized();
    const result = validatePasswordChange({
      current_password: stringField(body, 'current_password'),
      new_password: stringField(body, 'new_password'),
      new_password_confirm: stringField(body, 'new_password_confirm'),
    });
    if (!result.ok) return validationError(result.errors);
    if (result.value.current_password !== account.password) {
      return errorResponse(400, {
        code: 'CURRENT_PASSWORD_MISMATCH',
        message: '현재 비밀번호가 올바르지 않습니다.',
        field: 'current_password',
      });
    }
    mockDb.setPassword(account.user.id, result.value.new_password);
    return noContent();
  }),

  // 임시 비밀번호 변경(A15): 성공하면 세션을 끝내고 must_change_password를 끈다.
  http.put(apiUrl(ACCOUNT_PATHS.temporaryPassword), async ({ request }) => {
    const body = await readJson(request);
    mockDb.recordCall('password:temporary', body);
    const account = mockDb.currentAccount();
    if (!account) return unauthorized();
    if (!account.user.must_change_password) {
      return errorResponse(403, {
        code: 'PASSWORD_CHANGE_NOT_REQUIRED',
        message: '임시 비밀번호를 변경할 대상이 아닙니다.',
      });
    }
    const result = validateTemporaryPasswordChange({
      new_password: stringField(body, 'new_password'),
      new_password_confirm: stringField(body, 'new_password_confirm'),
    });
    if (!result.ok) return validationError(result.errors);
    mockDb.setPassword(account.user.id, result.value.new_password, { clearMustChange: true });
    mockDb.signOut();
    return noContent();
  }),
];
