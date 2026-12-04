import type { FetchBaseQueryError } from '@reduxjs/toolkit/query';
import type { ApiError, ApiErrorBody } from './types';

/** 응답을 받지 못한 요청(네트워크 실패·시간 초과)의 status 값 */
export const NO_RESPONSE_STATUS = 0;

export const CLIENT_ERROR_CODES = {
  network: 'NETWORK_ERROR',
  server: 'SERVER_ERROR',
  badRequest: 'BAD_REQUEST',
  unauthorized: 'UNAUTHORIZED',
  forbidden: 'FORBIDDEN',
  notFound: 'NOT_FOUND',
  conflict: 'CONFLICT',
  http: 'HTTP_ERROR',
  invalidResponse: 'INVALID_RESPONSE',
  unknown: 'UNKNOWN_ERROR',
} as const;

const DEFAULT_MESSAGES: Record<string, string> = {
  [CLIENT_ERROR_CODES.network]: '서버에 연결하지 못했습니다. 네트워크 상태를 확인해 주세요.',
  [CLIENT_ERROR_CODES.server]: '서버에서 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.',
  [CLIENT_ERROR_CODES.badRequest]: '요청 값을 확인해 주세요.',
  [CLIENT_ERROR_CODES.unauthorized]: '로그인이 필요합니다.',
  [CLIENT_ERROR_CODES.forbidden]: '권한이 없습니다.',
  [CLIENT_ERROR_CODES.notFound]: '대상을 찾을 수 없습니다.',
  [CLIENT_ERROR_CODES.conflict]: '다른 변경과 충돌했습니다. 다시 확인해 주세요.',
  [CLIENT_ERROR_CODES.http]: '요청을 처리하지 못했습니다.',
  [CLIENT_ERROR_CODES.invalidResponse]: '서버 응답 형식이 올바르지 않습니다.',
  [CLIENT_ERROR_CODES.unknown]: '요청을 처리하지 못했습니다.',
};

function defaultMessage(code: string): string {
  return DEFAULT_MESSAGES[code] ?? DEFAULT_MESSAGES[CLIENT_ERROR_CODES.unknown];
}

/**
 * 응답을 받지 못했거나(네트워크) 서버 내부 오류(5xx)인지. 입력값을 고칠 수 있는 오류가 아니므로
 * 화면은 입력란 오류 대신 다시 시도를 안내하고, 토큰 갱신이 이렇게 실패하면 세션을 유지한다.
 */
export function isTransientError(error: Pick<ApiError, 'status'>): boolean {
  return error.status === NO_RESPONSE_STATUS || error.status >= 500;
}

/**
 * 일시적 오류를 클라이언트 code(NETWORK_ERROR·SERVER_ERROR)로 맞춘다. 추적 ID는 남긴다.
 * 일시적 오류가 아니면 그대로 돌려준다.
 */
export function toTransientClientError(error: ApiError): ApiError {
  if (error.status === NO_RESPONSE_STATUS) return networkError();
  if (error.status < 500) return error;
  const normalized: ApiError = {
    status: error.status,
    code: CLIENT_ERROR_CODES.server,
    message: defaultMessage(CLIENT_ERROR_CODES.server),
  };
  if (error.trace_id) normalized.trace_id = error.trace_id;
  return normalized;
}

function codeForStatus(status: number): string {
  if (status >= 500) return CLIENT_ERROR_CODES.server;
  switch (status) {
    case 400:
      return CLIENT_ERROR_CODES.badRequest;
    case 401:
      return CLIENT_ERROR_CODES.unauthorized;
    case 403:
      return CLIENT_ERROR_CODES.forbidden;
    case 404:
      return CLIENT_ERROR_CODES.notFound;
    case 409:
      return CLIENT_ERROR_CODES.conflict;
    default:
      return status >= 200 && status < 300
        ? CLIENT_ERROR_CODES.invalidResponse
        : CLIENT_ERROR_CODES.http;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 서버 오류 본문에서 계약 필드만 그대로 꺼낸다. `code`가 없으면 null이다. */
function readErrorBody(data: unknown): ApiErrorBody | null {
  if (!isRecord(data) || typeof data.code !== 'string' || data.code === '') return null;
  const body: ApiErrorBody = {
    code: data.code,
    message: typeof data.message === 'string' ? data.message : defaultMessage(data.code),
  };
  if (typeof data.field === 'string') body.field = data.field;
  if (typeof data.row === 'number' && Number.isFinite(data.row)) body.row = data.row;
  if (typeof data.trace_id === 'string') body.trace_id = data.trace_id;
  // 점검 요청 상태 변경 409의 현재 요청(InspectionRequestConflictResponse.current)
  if (isRecord(data.current)) body.current = data.current;
  return body;
}

function fromHttpResponse(status: number, data: unknown): ApiError {
  const body = readErrorBody(data);
  if (body) return { status, ...body };
  const code = codeForStatus(status);
  return { status, code, message: defaultMessage(code) };
}

function networkError(): ApiError {
  return {
    status: NO_RESPONSE_STATUS,
    code: CLIENT_ERROR_CODES.network,
    message: defaultMessage(CLIENT_ERROR_CODES.network),
  };
}

/**
 * fetchBaseQuery 오류를 `{status, code, message, field?, row?, trace_id?, current?}`로 정규화한다.
 * - 서버가 준 code·message·field·row·trace_id·current(409 충돌 응답의 현재 값)는 그대로 보존한다.
 * - 네트워크 실패는 NETWORK_ERROR, 본문 없는 5xx는 SERVER_ERROR로 구분한다.
 * 어떤 경우에도 빈 데이터나 0으로 바꾸지 않는다.
 */
export function normalizeError(error: FetchBaseQueryError): ApiError {
  if (typeof error.status === 'number') return fromHttpResponse(error.status, error.data);
  switch (error.status) {
    case 'FETCH_ERROR':
    case 'TIMEOUT_ERROR':
      return networkError();
    case 'PARSING_ERROR':
      return fromHttpResponse(error.originalStatus, null);
    default:
      return {
        status: NO_RESPONSE_STATUS,
        code: CLIENT_ERROR_CODES.unknown,
        message: defaultMessage(CLIENT_ERROR_CODES.unknown),
      };
  }
}

export function isApiError(value: unknown): value is ApiError {
  return (
    isRecord(value) &&
    typeof value.status === 'number' &&
    typeof value.code === 'string' &&
    typeof value.message === 'string'
  );
}

/** RTK Query 결과의 error(ApiError 또는 SerializedError 등)를 ApiError로 맞춘다. */
export function toApiError(value: unknown): ApiError {
  if (isApiError(value)) return value;
  return {
    status: NO_RESPONSE_STATUS,
    code: CLIENT_ERROR_CODES.unknown,
    message: defaultMessage(CLIENT_ERROR_CODES.unknown),
  };
}
