/**
 * MSW 목 API 핸들러(임시 계약). 브라우저 워커와 테스트(msw/node)가 같은 핸들러를 쓴다.
 */
import { http, HttpResponse } from 'msw';
import { API_BASE_URL, AUTH_PATHS } from '../api/config';
import type { ApiErrorBody, LoginRequest } from '../api/types';
import { mockDb } from './db';

export function apiUrl(path: string): string {
  return `${API_BASE_URL}${path}`;
}

function errorResponse(status: number, body: ApiErrorBody) {
  return HttpResponse.json(body, { status });
}

const unauthorized = () =>
  errorResponse(401, { code: 'UNAUTHORIZED', message: '로그인이 필요합니다.' });

function isLoginRequest(value: unknown): value is LoginRequest {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.login_id === 'string' && typeof record.password === 'string';
}

export const handlers = [
  http.post(apiUrl(AUTH_PATHS.login), async ({ request }) => {
    mockDb.recordCall('login');
    const body: unknown = await request.json().catch(() => null);
    const account = isLoginRequest(body) ? mockDb.findAccount(body.login_id, body.password) : null;
    if (!account) {
      return errorResponse(401, {
        code: 'INVALID_CREDENTIALS',
        message: '아이디 또는 비밀번호가 올바르지 않습니다.',
      });
    }
    return HttpResponse.json(mockDb.signIn(account));
  }),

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

  http.post(apiUrl(AUTH_PATHS.logout), () => {
    mockDb.recordCall('logout');
    mockDb.signOut();
    return new HttpResponse(null, { status: 204 });
  }),

  http.get(apiUrl(AUTH_PATHS.permissions), () => {
    mockDb.recordCall('permissions');
    const session = mockDb.currentSession();
    if (!session) return unauthorized();
    return HttpResponse.json({ menus: mockDb.menusFor(session.user.role) });
  }),
];
