import type { BaseQueryApi } from '@reduxjs/toolkit/query';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { apiUrl } from '../mocks/handlers';
import { server } from '../mocks/server';
import { createBaseQuery } from './baseQuery';
import { API_BASE_URL, DEFAULT_API_BASE_URL, resolveApiBaseUrl } from './config';

function fakeApi(): BaseQueryApi {
  return {
    signal: new AbortController().signal,
    abort: () => {},
    dispatch: vi.fn(),
    getState: () => ({}),
    extra: undefined,
    endpoint: 'test',
    type: 'query',
  };
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('API 기본 주소', () => {
  it('VITE_API_BASE_URL이 없거나 비어 있으면 http://localhost:8000을 쓴다', () => {
    expect(DEFAULT_API_BASE_URL).toBe('http://localhost:8000');
    expect(resolveApiBaseUrl(undefined)).toBe('http://localhost:8000');
    expect(resolveApiBaseUrl('   ')).toBe('http://localhost:8000');
    // 테스트 환경에는 변수가 없으므로 실제 사용 값도 기본 주소다.
    expect(API_BASE_URL).toBe('http://localhost:8000');
  });

  it('값이 있으면 그 주소를 쓰고 끝의 /를 뗀다', () => {
    expect(resolveApiBaseUrl('http://127.0.0.1:9000/')).toBe('http://127.0.0.1:9000');
  });
});

describe('createBaseQuery 요청', () => {
  it('기본 주소 http://localhost:8000과 credentials: "include"로 요청한다', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => jsonResponse({ ok: true }, 200));
    const baseQuery = createBaseQuery({ fetchFn });

    const result = await baseQuery('/api/v1/auth/me', fakeApi(), {});

    expect(result).toMatchObject({ data: { ok: true } });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const request = fetchFn.mock.calls[0][0] as Request;
    expect(request.url).toBe('http://localhost:8000/api/v1/auth/me');
    expect(request.credentials).toBe('include');
  });

  it('POST 요청도 credentials: "include"로 보낸다', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    const baseQuery = createBaseQuery({ fetchFn });

    await baseQuery({ url: '/api/v1/auth/logout', method: 'POST' }, fakeApi(), {});

    const request = fetchFn.mock.calls[0][0] as Request;
    expect(request.method).toBe('POST');
    expect(request.url).toBe('http://localhost:8000/api/v1/auth/logout');
    expect(request.credentials).toBe('include');
  });
});

describe('오류 정규화', () => {
  it('서버 오류 본문의 code·message·field를 그대로 보존한다', async () => {
    const body = { code: 'INVALID_DATETIME', message: '날짜 형식이 올바르지 않습니다.', field: 'start_at' };
    const baseQuery = createBaseQuery({ fetchFn: async () => jsonResponse(body, 400) });

    const result = await baseQuery('/api/v1/anything', fakeApi(), {});

    expect(result.error).toStrictEqual({ status: 400, ...body });
  });

  it('row·trace_id도 보존하고 계약에 없는 키는 버린다', async () => {
    const baseQuery = createBaseQuery({
      fetchFn: async () =>
        jsonResponse(
          { code: 'INVALID_ROW', message: '3행 값이 비었습니다.', row: 3, trace_id: 'tr-1', stack: 'x' },
          400,
        ),
    });

    const result = await baseQuery('/api/v1/anything', fakeApi(), {});

    expect(result.error).toStrictEqual({
      status: 400,
      code: 'INVALID_ROW',
      message: '3행 값이 비었습니다.',
      row: 3,
      trace_id: 'tr-1',
    });
  });

  it('(S9 R-1) 점검 요청 상태 변경 409의 current(객체)를 보존하고, 객체가 아닌 current는 버린다', async () => {
    const current = { request_id: 'r-1', status: 'done', version: 3, processed_by: null };
    const conflict = createBaseQuery({
      fetchFn: async () =>
        jsonResponse({ code: 'INSPECTION_VERSION_CONFLICT', message: '먼저 처리했습니다.', current }, 409),
    });
    expect((await conflict('/api/v1/anything', fakeApi(), {})).error).toStrictEqual({
      status: 409,
      code: 'INSPECTION_VERSION_CONFLICT',
      message: '먼저 처리했습니다.',
      current,
    });

    const scalar = createBaseQuery({
      fetchFn: async () => jsonResponse({ code: 'CONFLICT', message: '충돌', current: 'done' }, 409),
    });
    expect((await scalar('/api/v1/anything', fakeApi(), {})).error).toStrictEqual({
      status: 409,
      code: 'CONFLICT',
      message: '충돌',
    });
  });

  it('네트워크 실패는 NETWORK_ERROR(status 0)로 정규화한다', async () => {
    const baseQuery = createBaseQuery({
      fetchFn: async () => {
        throw new TypeError('Failed to fetch');
      },
    });

    const result = await baseQuery('/api/v1/anything', fakeApi(), {});

    expect(result.error).toMatchObject({ status: 0, code: 'NETWORK_ERROR' });
    expect(result.data).toBeUndefined();
  });

  it('본문 없는 HTTP 500은 SERVER_ERROR로 정규화하며 네트워크 실패와 code가 다르다', async () => {
    const network = await createBaseQuery({
      fetchFn: async () => {
        throw new TypeError('Failed to fetch');
      },
    })('/api/v1/anything', fakeApi(), {});
    const serverError = await createBaseQuery({
      fetchFn: async () => new Response(null, { status: 500 }),
    })('/api/v1/anything', fakeApi(), {});

    expect(serverError.error).toMatchObject({ status: 500, code: 'SERVER_ERROR' });
    expect(serverError.data).toBeUndefined();
    expect(serverError.error?.code).not.toBe(network.error?.code);
  });

  it('JSON이 아닌 5xx 본문(예: 프록시 HTML)도 SERVER_ERROR다', async () => {
    const baseQuery = createBaseQuery({
      fetchFn: async () =>
        new Response('<html>Bad Gateway</html>', {
          status: 502,
          headers: { 'Content-Type': 'application/json' },
        }),
    });

    const result = await baseQuery('/api/v1/anything', fakeApi(), {});

    expect(result.error).toMatchObject({ status: 502, code: 'SERVER_ERROR' });
  });

  it('5xx라도 서버가 준 code·message·trace_id는 보존한다', async () => {
    const body = { code: 'INTERNAL_ERROR', message: '일시적인 오류입니다.', trace_id: 'abc-123' };
    const baseQuery = createBaseQuery({ fetchFn: async () => jsonResponse(body, 500) });

    const result = await baseQuery('/api/v1/anything', fakeApi(), {});

    expect(result.error).toStrictEqual({ status: 500, ...body });
  });

  it('MSW 경유: 네트워크 오류와 500이 서로 다른 code로 정규화된다', async () => {
    server.use(
      http.get(apiUrl('/api/v1/test/network'), () => HttpResponse.error()),
      http.get(apiUrl('/api/v1/test/server'), () => new HttpResponse(null, { status: 500 })),
    );
    const baseQuery = createBaseQuery();

    const network = await baseQuery('/api/v1/test/network', fakeApi(), {});
    const serverError = await baseQuery('/api/v1/test/server', fakeApi(), {});

    expect(network.error).toMatchObject({ status: 0, code: 'NETWORK_ERROR' });
    expect(serverError.error).toMatchObject({ status: 500, code: 'SERVER_ERROR' });
  });

  it('본문 없는 401·403은 UNAUTHORIZED·FORBIDDEN이다', async () => {
    const unauthorized = await createBaseQuery({
      fetchFn: async () => new Response(null, { status: 401 }),
    })('/api/v1/anything', fakeApi(), {});
    const forbidden = await createBaseQuery({
      fetchFn: async () => new Response(null, { status: 403 }),
    })('/api/v1/anything', fakeApi(), {});

    expect(unauthorized.error).toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
    expect(forbidden.error).toMatchObject({ status: 403, code: 'FORBIDDEN' });
  });
});
