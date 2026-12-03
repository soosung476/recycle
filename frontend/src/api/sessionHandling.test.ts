import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { makeStore } from '../app/store';
import { bootstrapSession, login } from '../features/auth/authThunks';
import { mockDb } from '../mocks/db';
import { adminMenus, mockSuperAdmin } from '../mocks/fixtures';
import { apiUrl } from '../mocks/handlers';
import { server } from '../mocks/server';
import { forbiddenProbeHandler, probeApi, protectedProbeHandler } from '../test/probeApi';
import { api } from './api';
import { AUTH_PATHS } from './config';

async function signedInStore() {
  mockDb.signIn(mockSuperAdmin);
  const store = makeStore();
  await store.dispatch(bootstrapSession());
  expect(store.getState().auth.status).toBe('authenticated');
  return store;
}

describe('401 처리와 토큰 갱신(A7)', () => {
  it('보호 API 3개가 동시에 401을 받으면 refresh는 1회만 호출되고 세 요청 모두 재시도로 성공한다', async () => {
    server.use(protectedProbeHandler);
    const store = await signedInStore();
    mockDb.expireAccessToken();

    const results = await Promise.all(
      ['a', 'b', 'c'].map((name) => store.dispatch(probeApi.endpoints.probe.initiate(name))),
    );

    expect(mockDb.callCount('refresh')).toBe(1);
    expect(results.map((result) => result.data)).toEqual([
      { name: 'a' },
      { name: 'b' },
      { name: 'c' },
    ]);
    expect(results.every((result) => result.error === undefined)).toBe(true);
    // 각 요청은 401 한 번 + 재시도 한 번
    expect(['a', 'b', 'c'].map((name) => mockDb.callCount(`probe:${name}`))).toEqual([2, 2, 2]);
    expect(store.getState().auth.status).toBe('authenticated');
  });

  it('refresh 응답의 새 access_expires_at을 상태에 반영한다', async () => {
    server.use(protectedProbeHandler);
    const store = await signedInStore();
    mockDb.expireAccessToken();
    server.use(
      http.post(apiUrl(AUTH_PATHS.refresh), () => {
        mockDb.recordCall('refresh');
        mockDb.refresh();
        return HttpResponse.json({ access_expires_at: '2099-01-01 09:00:00' });
      }),
    );

    await store.dispatch(probeApi.endpoints.probe.initiate('a'));

    expect(store.getState().auth.accessExpiresAt).toBe('2099-01-01 09:00:00');
  });

  it('refresh가 401이면 인증 상태와 API 캐시를 비운다', async () => {
    server.use(protectedProbeHandler);
    const store = await signedInStore();
    expect(Object.keys(store.getState().api.queries).length).toBeGreaterThan(0);
    mockDb.expireAccessToken();
    mockDb.expireRefreshToken();

    const result = await store.dispatch(probeApi.endpoints.probe.initiate('a'));

    expect(mockDb.callCount('refresh')).toBe(1);
    expect(result.data).toBeUndefined();
    expect(store.getState().auth).toMatchObject({
      status: 'unauthenticated',
      user: null,
      menus: [],
      accessExpiresAt: null,
    });
    expect(store.getState().api.queries).toEqual({});
  });

  it('/api/v1/admin/auth/login이 401을 받아도 refresh를 호출하지 않는다', async () => {
    const store = makeStore();

    const outcome = await store.dispatch(
      login({ login_id: mockSuperAdmin.user.login_id, password: 'wrong-password' }, 'admin'),
    );

    expect(outcome).toMatchObject({
      ok: false,
      stage: 'login',
      error: { status: 401, code: 'INVALID_CREDENTIALS' },
    });
    expect(mockDb.callCount('admin-login')).toBe(1);
    expect(mockDb.callCount('refresh')).toBe(0);
  });

  it('/api/v1/auth/logout·/refresh의 401도 갱신 대상이 아니다', async () => {
    const store = makeStore();

    await store.dispatch(api.endpoints.logout.initiate(undefined, { track: false }));
    server.use(
      http.post(apiUrl(AUTH_PATHS.logout), () => {
        mockDb.recordCall('logout');
        return HttpResponse.json({ code: 'UNAUTHORIZED', message: '로그인이 필요합니다.' }, { status: 401 });
      }),
    );
    await store.dispatch(api.endpoints.logout.initiate(undefined, { track: false }));
    await store.dispatch(api.endpoints.refresh.initiate(undefined, { track: false }));

    expect(mockDb.callCount('logout')).toBe(2);
    // 직접 호출한 refresh 1회뿐이며, 그 401로 다시 refresh하지 않는다.
    expect(mockDb.callCount('refresh')).toBe(1);
  });

  it('갱신 성공 뒤 재시도도 401이면 다시 갱신하지 않는다(1회 재시도)', async () => {
    server.use(
      http.get(apiUrl('/api/v1/test/probe/:name'), () => {
        mockDb.recordCall('probe');
        return HttpResponse.json({ code: 'UNAUTHORIZED', message: '로그인이 필요합니다.' }, { status: 401 });
      }),
    );
    const store = await signedInStore();

    const result = await store.dispatch(probeApi.endpoints.probe.initiate('a'));

    expect(result.error).toMatchObject({ status: 401 });
    expect(mockDb.callCount('probe')).toBe(2);
    expect(mockDb.callCount('refresh')).toBe(1);
  });
});

describe('refresh 실패 유형별 처리(R-10, S1 권고 2)', () => {
  it.each([
    ['네트워크 오류', () => HttpResponse.error(), { status: 0, code: 'NETWORK_ERROR' }],
    ['500', () => new HttpResponse(null, { status: 500 }), { status: 500, code: 'SERVER_ERROR' }],
    [
      '본문 있는 503',
      () =>
        HttpResponse.json(
          { code: 'INTERNAL_ERROR', message: '일시적인 오류입니다.', trace_id: 'tr-9' },
          { status: 503 },
        ),
      { status: 503, code: 'SERVER_ERROR', trace_id: 'tr-9' },
    ],
  ])(
    '(①) 보호 API 401 뒤 refresh가 %s이면 세션을 유지하고 원래 요청은 일시 오류로 실패한다',
    async (_label, resolver, expectedError) => {
      server.use(protectedProbeHandler);
      const store = await signedInStore();
      const authBefore = store.getState().auth;
      mockDb.expireAccessToken();
      server.use(
        http.post(apiUrl(AUTH_PATHS.refresh), () => {
          mockDb.recordCall('refresh');
          return resolver();
        }),
      );

      const result = await store.dispatch(probeApi.endpoints.probe.initiate('a'));

      expect(result.data).toBeUndefined();
      expect(result.error).toMatchObject(expectedError);
      expect(mockDb.callCount('refresh')).toBe(1);
      // 원래 요청은 재시도하지 않는다(401 한 번).
      expect(mockDb.callCount('probe:a')).toBe(1);
      expect(store.getState().auth).toEqual(authBefore);
      expect(Object.keys(store.getState().api.queries).length).toBeGreaterThan(0);
    },
  );

  it('(①) 일시 오류 뒤 서버가 살아나면 다음 401에서 다시 갱신해 성공한다', async () => {
    server.use(protectedProbeHandler);
    const store = await signedInStore();
    mockDb.expireAccessToken();
    server.use(http.post(apiUrl(AUTH_PATHS.refresh), () => HttpResponse.error(), { once: true }));

    const failed = await store.dispatch(probeApi.endpoints.probe.initiate('a'));
    expect(failed.error).toMatchObject({ code: 'NETWORK_ERROR' });

    const retried = await store.dispatch(
      probeApi.endpoints.probe.initiate('a', { forceRefetch: true }),
    );
    expect(retried.data).toEqual({ name: 'a' });
    expect(mockDb.callCount('refresh')).toBe(1);
    expect(store.getState().auth.status).toBe('authenticated');
  });

  it.each([401, 403])('(②) refresh가 %s이면 세션과 API 캐시를 비운다', async (status) => {
    server.use(protectedProbeHandler);
    const store = await signedInStore();
    mockDb.expireAccessToken();
    server.use(
      http.post(apiUrl(AUTH_PATHS.refresh), () => {
        mockDb.recordCall('refresh');
        return HttpResponse.json({ code: 'REFRESH_REJECTED', message: '다시 로그인해 주세요.' }, { status });
      }),
    );

    const result = await store.dispatch(probeApi.endpoints.probe.initiate('a'));

    // 세션 종료로 API 캐시를 비우면서 진행 중이던 원래 요청도 끝난다(데이터 없음).
    expect(result.data).toBeUndefined();
    expect(mockDb.callCount('refresh')).toBe(1);
    expect(store.getState().auth).toMatchObject({ status: 'unauthenticated', user: null });
    expect(store.getState().auth.sessionEnd).toEqual({ reason: 'expired', area: 'admin' });
    expect(store.getState().api.queries).toEqual({});
  });

  it('동시에 401을 받은 요청들이 같은 refresh 네트워크 오류를 함께 받고 refresh는 1회다', async () => {
    server.use(protectedProbeHandler);
    const store = await signedInStore();
    mockDb.expireAccessToken();
    server.use(
      http.post(apiUrl(AUTH_PATHS.refresh), () => {
        mockDb.recordCall('refresh');
        return HttpResponse.error();
      }),
    );

    const results = await Promise.all(
      ['a', 'b', 'c'].map((name) => store.dispatch(probeApi.endpoints.probe.initiate(name))),
    );

    expect(mockDb.callCount('refresh')).toBe(1);
    expect(results.map((result) => result.error)).toEqual([
      expect.objectContaining({ code: 'NETWORK_ERROR' }),
      expect.objectContaining({ code: 'NETWORK_ERROR' }),
      expect.objectContaining({ code: 'NETWORK_ERROR' }),
    ]);
    expect(store.getState().auth.status).toBe('authenticated');
  });
});

describe('single-flight refresh와 취소(R-11, S1 권고 4)', () => {
  it('처음 401을 받은 요청을 취소해도 refresh는 계속되고, 기다리던 요청은 재시도로 성공한다', async () => {
    server.use(protectedProbeHandler);
    const store = await signedInStore();
    mockDb.expireAccessToken();
    let releaseRefresh: () => void = () => {};
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    let refreshAborted = false;
    server.use(
      http.post(apiUrl(AUTH_PATHS.refresh), async ({ request }) => {
        mockDb.recordCall('refresh');
        request.signal.addEventListener('abort', () => {
          refreshAborted = true;
        });
        await refreshGate;
        const accessExpiresAt = mockDb.refresh();
        return HttpResponse.json({ access_expires_at: accessExpiresAt });
      }),
    );

    // a: 401 → refresh 시작(대기)
    const first = store.dispatch(probeApi.endpoints.probe.initiate('a'));
    await vi.waitFor(() => expect(mockDb.callCount('refresh')).toBe(1));
    // b, c: 401 → 진행 중인 refresh를 기다린다.
    const others = ['b', 'c'].map((name) => store.dispatch(probeApi.endpoints.probe.initiate(name)));
    await vi.waitFor(() => {
      expect(mockDb.callCount('probe:b')).toBe(1);
      expect(mockDb.callCount('probe:c')).toBe(1);
    });

    first.abort();
    const firstResult = await first;
    releaseRefresh();
    const otherResults = await Promise.all(others);

    expect(firstResult.error).toMatchObject({ name: 'AbortError' });
    expect(refreshAborted).toBe(false);
    expect(otherResults.map((result) => result.data)).toEqual([{ name: 'b' }, { name: 'c' }]);
    expect(otherResults.every((result) => result.error === undefined)).toBe(true);
    // single-flight: 세 요청이 401을 받았어도 refresh는 정확히 1회다.
    expect(mockDb.callCount('refresh')).toBe(1);
    expect(store.getState().auth.status).toBe('authenticated');
    expect(mockDb.currentSession()).not.toBeNull();
  });

  it('처음 요청의 구독이 해제되어도(unsubscribe) refresh는 끝까지 진행된다', async () => {
    server.use(protectedProbeHandler);
    const store = await signedInStore();
    mockDb.expireAccessToken();
    let releaseRefresh: () => void = () => {};
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    server.use(
      http.post(apiUrl(AUTH_PATHS.refresh), async () => {
        mockDb.recordCall('refresh');
        await refreshGate;
        return HttpResponse.json({ access_expires_at: mockDb.refresh() });
      }),
    );

    const first = store.dispatch(probeApi.endpoints.probe.initiate('a'));
    await vi.waitFor(() => expect(mockDb.callCount('refresh')).toBe(1));
    const second = store.dispatch(probeApi.endpoints.probe.initiate('b'));
    await vi.waitFor(() => expect(mockDb.callCount('probe:b')).toBe(1));

    first.unsubscribe();
    first.abort();
    releaseRefresh();
    const secondResult = await second;

    expect(secondResult.data).toEqual({ name: 'b' });
    expect(mockDb.callCount('refresh')).toBe(1);
    expect(store.getState().auth.status).toBe('authenticated');
  });
});

describe('403 처리(G7)', () => {
  it('일반 보호 API가 403이면 권한·메뉴를 1회 다시 받아 상태를 갱신한다', async () => {
    server.use(forbiddenProbeHandler);
    const store = await signedInStore();
    expect(mockDb.callCount('permissions')).toBe(1);
    const reducedMenus = adminMenus.filter((menu) => menu.key !== 'admin-system');
    mockDb.setMenus('super_admin', reducedMenus);

    const result = await store.dispatch(probeApi.endpoints.probe.initiate('a'));

    expect(result.error).toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(mockDb.callCount('permissions')).toBe(2);
    expect(store.getState().auth.menus).toEqual(reducedMenus);
  });

  it('/api/v1/auth/permissions 자체가 403이면 다시 호출하지 않는다', async () => {
    const store = await signedInStore();
    server.use(
      http.get(apiUrl(AUTH_PATHS.permissions), () => {
        mockDb.recordCall('permissions');
        return HttpResponse.json({ code: 'FORBIDDEN', message: '권한이 없습니다.' }, { status: 403 });
      }),
    );

    const result = await store.dispatch(
      api.endpoints.permissions.initiate(undefined, { forceRefetch: true, subscribe: false }),
    );

    expect(result.error).toMatchObject({ status: 403 });
    // 복원 1회 + 직접 호출 1회. 403으로 인한 추가 호출은 없다.
    expect(mockDb.callCount('permissions')).toBe(2);
  });

  it('일반 API 403 → 권한 재조회도 403이면 더 반복하지 않는다', async () => {
    server.use(forbiddenProbeHandler);
    const store = await signedInStore();
    server.use(
      http.get(apiUrl(AUTH_PATHS.permissions), () => {
        mockDb.recordCall('permissions');
        return HttpResponse.json({ code: 'FORBIDDEN', message: '권한이 없습니다.' }, { status: 403 });
      }),
    );

    await store.dispatch(probeApi.endpoints.probe.initiate('a'));

    expect(mockDb.callCount('permissions')).toBe(2);
    // 재조회가 실패하면 기존 메뉴를 빈 값으로 바꾸지 않는다.
    expect(store.getState().auth.menus).toEqual(adminMenus);
  });

  it('동시에 403을 받은 요청들도 권한 재조회는 1회다', async () => {
    server.use(forbiddenProbeHandler);
    const store = await signedInStore();

    await Promise.all(
      ['a', 'b', 'c'].map((name) => store.dispatch(probeApi.endpoints.probe.initiate(name))),
    );

    expect(mockDb.callCount('permissions')).toBe(2);
  });
});
