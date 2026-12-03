export const DEFAULT_API_BASE_URL = 'http://localhost:8000';

/** 환경 변수 값이 비어 있으면 기본 주소를 쓰고, 끝의 `/`는 뗀다. */
export function resolveApiBaseUrl(value: string | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed) return DEFAULT_API_BASE_URL;
  return trimmed.replace(/\/+$/, '');
}

export const API_BASE_URL = resolveApiBaseUrl(import.meta.env.VITE_API_BASE_URL);

export const AUTH_PATHS = {
  login: '/api/v1/auth/login',
  me: '/api/v1/auth/me',
  refresh: '/api/v1/auth/refresh',
  logout: '/api/v1/auth/logout',
  permissions: '/api/v1/auth/permissions',
} as const;
