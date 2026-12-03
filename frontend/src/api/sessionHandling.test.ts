import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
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

  it('/api/v1/auth/login이 401을 받아도 refresh를 호출하지 않는다', async () => {
    const store = makeStore();

    const outcome = await store.dispatch(
      login({ login_id: mockSuperAdmin.user.login_id, password: 'wrong-password' }),
    );

    expect(outcome).toMatchObject({ ok: false, error: { status: 401, code: 'INVALID_CREDENTIALS' } });
    expect(mockDb.callCount('login')).toBe(1);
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
