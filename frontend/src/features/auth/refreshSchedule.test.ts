import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_PATHS } from '../../api/config';
import { makeStore } from '../../app/store';
import { formatKst, parseKst } from '../../lib/kst';
import { MOCK_ACCESS_TTL_MS, mockDb } from '../../mocks/db';
import { mockSuperAdmin } from '../../mocks/fixtures';
import { apiUrl } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import { probeApi, protectedProbeHandler } from '../../test/probeApi';
import { bootstrapSession, login, logout } from './authThunks';
import {
  computeRefreshDelay,
  MIN_REFRESH_DELAY_MS,
  MIN_RESCHEDULE_AFTER_REFRESH_MS,
  REFRESH_LEAD_MS,
  REFRESH_RETRY_DELAY_MS,
  shouldRetryScheduledRefresh,
} from './refreshSchedule';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SOCKET_SETTLE_MS = 10_000;

describe('computeRefreshDelay', () => {
  const now = Date.UTC(2026, 11, 3, 1, 0, 0); // 2026-12-03 10:00:00 KST

  it('access_expires_at(KST)보다 1분 앞선 시각까지의 지연을 계산한다', () => {
    expect(REFRESH_LEAD_MS).toBe(MINUTE);
    expect(computeRefreshDelay('2026-12-03 10:10:00', now)).toBe(9 * MINUTE);
    expect(computeRefreshDelay('2026-12-03 18:00:00', now)).toBe(8 * HOUR - MINUTE);
  });

  it('이미 1분 안쪽이거나 지난 만료 시각은 최소 지연으로 바로 갱신한다', () => {
    expect(computeRefreshDelay('2026-12-03 10:00:30', now)).toBe(MIN_REFRESH_DELAY_MS);
    expect(computeRefreshDelay('2026-12-03 09:00:00', now)).toBe(MIN_REFRESH_DELAY_MS);
  });

  it('갱신 응답으로 받은 만료 시각이 로컬 기준 이미 지났거나 하한 안쪽이면 예약하지 않는다(시계 어긋남)', () => {
    expect(computeRefreshDelay('2026-12-03 09:00:00', now, { fromRefresh: true })).toBeNull();
    expect(computeRefreshDelay('2026-12-03 10:00:30', now, { fromRefresh: true })).toBeNull();
    // 정상 응답은 로그인·복원 값과 같게 만료 1분 전을 목표로 한다.
    expect(computeRefreshDelay('2026-12-03 18:00:00', now, { fromRefresh: true })).toBe(
      8 * HOUR - MINUTE,
    );
  });

  it('갱신 응답으로 받은 만료 시각의 지연이 10분 미만이면 예약하지 않는다', () => {
    expect(MIN_RESCHEDULE_AFTER_REFRESH_MS).toBe(10 * MINUTE);
    // PC 시계가 서버보다 7시간 55분 앞섬: 서버 기준 +8시간이 로컬 기준 +5분 → 지연 약 4분
    const skewedExpiry = formatKst(now - (7 * HOUR + 55 * MINUTE) + 8 * HOUR);
    expect(skewedExpiry).toBe('2026-12-03 10:05:00');
    expect(computeRefreshDelay(skewedExpiry, now, { fromRefresh: true })).toBeNull();
    // family 만료가 5분 뒤라 액세스 만료도 5분 뒤인 갱신 응답
    expect(computeRefreshDelay('2026-12-03 10:05:00', now, { fromRefresh: true })).toBeNull();
    // 10초~10분 구간(이전 하한과 새 하한 사이)도 예약하지 않는다.
    expect(computeRefreshDelay('2026-12-03 10:01:10', now, { fromRefresh: true })).toBeNull();
    // 경계: 목표 시각(만료 1분 전)까지 10분보다 1ms 모자라면 null, 10분이면 예약한다.
    expect(
      computeRefreshDelay('2026-12-03 10:11:00', now + 1, { fromRefresh: true }),
    ).toBeNull();
    expect(computeRefreshDelay('2026-12-03 10:11:00', now, { fromRefresh: true })).toBe(
      10 * MINUTE,
    );
  });

  it('로그인·복원 값은 10분 미만이어도 예약하고, 이미 임박하면 10초 하한으로 한 번 갱신한다', () => {
    expect(computeRefreshDelay('2026-12-03 10:05:00', now)).toBe(4 * MINUTE);
    expect(computeRefreshDelay('2026-12-03 10:01:05', now, { fromRefresh: false })).toBe(
      MIN_REFRESH_DELAY_MS,
    );
  });

  it('형식이 다른 값은 예약하지 않는다', () => {
    expect(computeRefreshDelay('2026-12-03T10:10:00+09:00', now)).toBeNull();
    expect(computeRefreshDelay('2026-12-03', now)).toBeNull();
    expect(computeRefreshDelay('2026-02-30 10:00:00', now)).toBeNull();
  });

  it('parseKst는 KST 문자열을 UTC+9 기준 epoch로 바꾼다', () => {
    expect(parseKst('2026-12-03 10:00:00')).toBe(now);
  });
});

describe('shouldRetryScheduledRefresh', () => {
  const now = Date.UTC(2026, 11, 3, 1, 9, 0); // 2026-12-03 10:09:00 KST

  it('30초 뒤가 만료 시각보다 앞이면 다시 시도한다', () => {
    expect(REFRESH_RETRY_DELAY_MS).toBe(30_000);
    expect(shouldRetryScheduledRefresh('2026-12-03 10:10:00', now)).toBe(true);
    expect(shouldRetryScheduledRefresh('2026-12-03 10:09:31', now)).toBe(true);
  });

  it('30초 뒤가 만료 시각과 같거나 지나면 다음 401 처리에 맡긴다', () => {
    expect(shouldRetryScheduledRefresh('2026-12-03 10:09:30', now)).toBe(false);
    expect(shouldRetryScheduledRefresh('2026-12-03 10:08:00', now)).toBe(false);
  });

  it('만료 시각이 없거나 형식이 다르면 다시 시도하지 않는다', () => {
    expect(shouldRetryScheduledRefresh(null, now)).toBe(false);
    expect(shouldRetryScheduledRefresh('2026-12-03T10:10:00', now)).toBe(false);
  });
});

describe('만료 직전 자동 갱신 예약(가짜 타이머)', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      now: new Date('2026-12-03T10:00:00+09:00'),
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
  });

  afterEach(async () => {
    // MSW(소켓 수준 가로채기)와 undici 연결 풀은 오류 응답 뒤 소켓 정리에 타이머를 쓴다.
    // 가짜 시간을 조금 흘려 정리를 끝낸 뒤 실제 타이머로 돌려야 다음 테스트의 첫 요청이 멈추지 않는다.
    // (여기서 흘리는 10초 안에는 이 파일의 앱 갱신 예약이 없다.)
    await vi.advanceTimersByTimeAsync(SOCKET_SETTLE_MS);
    vi.useRealTimers();
  });

  async function signedInStore() {
    // 10분 뒤 만료되는 세션: access_expires_at = 2026-12-03 10:10:00
    mockDb.signIn(mockSuperAdmin, { accessTtlMs: 10 * MINUTE });
    const store = makeStore();
    await store.dispatch(bootstrapSession());
    expect(store.getState().auth.status).toBe('authenticated');
    expect(store.getState().auth.accessExpiresAt).toBe('2026-12-03 10:10:00');
    return store;
  }

  it('만료 1분 전에 refresh를 호출하고, 새 access_expires_at으로 다음 갱신을 다시 예약한다', async () => {
    const store = await signedInStore();

    // 10:08:59.999 — 아직 호출하지 않는다.
    await vi.advanceTimersByTimeAsync(9 * MINUTE - 1);
    expect(mockDb.callCount('refresh')).toBe(0);

    // 10:09:00 — 만료 1분 전 자동 갱신
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(mockDb.callCount('refresh')).toBe(1));
    // 목 서버는 갱신 시각 + 8시간을 새 만료 시각으로 준다.
    await vi.waitFor(() =>
      expect(store.getState().auth.accessExpiresAt).toBe('2026-12-03 18:09:00'),
    );

    // 새 만료 시각(18:09:00)의 1분 전(18:08:00)까지는 다시 호출하지 않는다.
    const untilNext = parseKst('2026-12-03 18:08:00')! - Date.now();
    await vi.advanceTimersByTimeAsync(untilNext - 1);
    expect(mockDb.callCount('refresh')).toBe(1);

    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(mockDb.callCount('refresh')).toBe(2));
  });

  it.each([
    ['네트워크 오류', () => HttpResponse.error()],
    ['500', () => new HttpResponse(null, { status: 500 })],
  ])(
    '(R-10) 예약된 사전 갱신이 %s이면 로그아웃하지 않고 30초 뒤 refresh를 다시 호출한다',
    async (_label, failure) => {
      const store = await signedInStore();
      // 각 refresh가 불린 가짜 시계 시각. 첫 호출만 실패시키고 이후는 정상 회전한다.
      const refreshTimes: number[] = [];
      server.use(
        http.post(apiUrl(AUTH_PATHS.refresh), () => {
          mockDb.recordCall('refresh');
          refreshTimes.push(Date.now());
          if (refreshTimes.length === 1) return failure();
          return HttpResponse.json({ access_expires_at: mockDb.refresh() });
        }),
      );

      // 10:09:00 — 예약된 갱신이 일시 오류로 실패한다.
      await vi.advanceTimersByTimeAsync(9 * MINUTE);
      await vi.waitFor(() => expect(refreshTimes).toHaveLength(1));
      expect(refreshTimes[0]).toBe(parseKst('2026-12-03 10:09:00'));
      expect(store.getState().auth).toMatchObject({
        status: 'authenticated',
        accessExpiresAt: '2026-12-03 10:10:00',
      });
      expect(store.getState().auth.user).not.toBeNull();
      expect(mockDb.callCount('logout')).toBe(0);

      // 30초 뒤 다시 시도한다(그 전에는 부르지 않는다). 이번엔 성공해 새 만료 시각을 받는다.
      await vi.advanceTimersByTimeAsync(REFRESH_RETRY_DELAY_MS);
      await vi.waitFor(() => expect(refreshTimes).toHaveLength(2));
      expect(refreshTimes[1] - refreshTimes[0]).toBe(REFRESH_RETRY_DELAY_MS);
      await vi.waitFor(() =>
        expect(store.getState().auth.accessExpiresAt).toBe(
          formatKst(refreshTimes[1] + MOCK_ACCESS_TTL_MS),
        ),
      );
      expect(store.getState().auth.status).toBe('authenticated');
      expect(mockDb.callCount('logout')).toBe(0);
    },
  );

  it('(R-10) 계속 실패해도 로그아웃하지 않고, 다시 시도할 시각이 만료를 넘기면 더 부르지 않는다', async () => {
    const store = await signedInStore();
    const refreshTimes: number[] = [];
    server.use(
      http.post(apiUrl(AUTH_PATHS.refresh), () => {
        mockDb.recordCall('refresh');
        refreshTimes.push(Date.now());
        return HttpResponse.error();
      }),
    );

    // 10:09:00 실패 → 10:09:30 실패 → 10:10:00은 만료 시각이므로 시도하지 않는다.
    await vi.advanceTimersByTimeAsync(9 * MINUTE);
    await vi.waitFor(() => expect(refreshTimes).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(REFRESH_RETRY_DELAY_MS);
    await vi.waitFor(() => expect(refreshTimes).toHaveLength(2));
    await vi.advanceTimersByTimeAsync(10 * MINUTE);

    expect(refreshTimes).toEqual([
      parseKst('2026-12-03 10:09:00'),
      parseKst('2026-12-03 10:09:30'),
    ]);
    expect(store.getState().auth.status).toBe('authenticated');
    expect(mockDb.callCount('logout')).toBe(0);
  });

  it('(R-10) 예약된 갱신이 401이면 다시 시도하지 않고 세션을 비운다', async () => {
    const store = await signedInStore();
    mockDb.expireRefreshToken();

    await vi.advanceTimersByTimeAsync(9 * MINUTE);
    await vi.waitFor(() => expect(store.getState().auth.status).toBe('unauthenticated'));
    await vi.advanceTimersByTimeAsync(5 * MINUTE);

    expect(mockDb.callCount('refresh')).toBe(1);
  });

  it('PC 시계가 서버보다 9시간 앞서 갱신 응답의 만료 시각이 늘 로컬 기준 과거여도 1시간 동안 refresh는 3회 이하이고, 401 → 갱신 → 재시도는 동작한다', async () => {
    const SKEW_MS = 9 * HOUR;
    // 서버 시각 = PC 시각 - 9시간. 서버는 자기 시각 + 8시간을 만료로 주므로 PC 기준으로는 늘 1시간 전이다.
    const serverExpiry = () => formatKst(Date.now() - SKEW_MS + MOCK_ACCESS_TTL_MS);
    server.use(
      http.get(apiUrl(AUTH_PATHS.me), () => {
        mockDb.recordCall('me');
        const session = mockDb.currentSession();
        if (!session) {
          return HttpResponse.json({ code: 'UNAUTHORIZED', message: '로그인이 필요합니다.' }, { status: 401 });
        }
        return HttpResponse.json({ ...session, access_expires_at: serverExpiry() });
      }),
      http.post(apiUrl(AUTH_PATHS.refresh), () => {
        mockDb.recordCall('refresh');
        if (!mockDb.refresh()) {
          return HttpResponse.json({ code: 'UNAUTHORIZED', message: '로그인이 필요합니다.' }, { status: 401 });
        }
        return HttpResponse.json({ access_expires_at: serverExpiry() });
      }),
      protectedProbeHandler,
    );
    mockDb.signIn(mockSuperAdmin);
    const store = makeStore();
    await store.dispatch(bootstrapSession());
    expect(store.getState().auth.status).toBe('authenticated');
    expect(parseKst(store.getState().auth.accessExpiresAt!)).toBeLessThan(Date.now());

    await vi.advanceTimersByTimeAsync(HOUR);

    // 복원 값이 이미 지나 보여 하한(10초) 뒤 한 번 갱신하고, 그 응답도 지나 있으므로 더 예약하지 않는다.
    expect(mockDb.callCount('refresh')).toBeLessThanOrEqual(3);
    expect(mockDb.callCount('refresh')).toBe(1);
    expect(store.getState().auth.status).toBe('authenticated');

    // 그래도 보호 API 401 → 갱신(1회) → 재시도 경로는 그대로 동작한다.
    mockDb.expireAccessToken();
    const result = await store.dispatch(probeApi.endpoints.probe.initiate('skew'));
    expect(result.data).toEqual({ name: 'skew' });
    expect(mockDb.callCount('probe:skew')).toBe(2);
    expect(mockDb.callCount('refresh')).toBe(2);

    // 그 갱신 응답도 지나 있으므로 다시 예약하지 않는다.
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(mockDb.callCount('refresh')).toBe(2);
    expect(store.getState().auth.status).toBe('authenticated');
  });

  it('PC 시계가 서버보다 7시간 55분 앞서 갱신 응답의 만료가 로컬 기준 약 5분 뒤여도 로그인 뒤 1시간 동안 예약된 refresh는 최대 1번이다', async () => {
    const SKEW_MS = 7 * HOUR + 55 * MINUTE;
    // 서버 시각 = PC 시각 - 7시간 55분. 서버는 자기 시각 + 8시간을 만료로 주므로 PC 기준으로는 늘 5분 뒤다.
    const serverExpiry = () => formatKst(Date.now() - SKEW_MS + MOCK_ACCESS_TTL_MS);
    server.use(
      http.post(apiUrl(AUTH_PATHS.adminLogin), async ({ request }) => {
        mockDb.recordCall('admin-login');
        const body = (await request.json()) as { login_id: string; password: string };
        const account = mockDb.authenticate(body.login_id, body.password);
        if (!account) {
          return HttpResponse.json({ code: 'INVALID_CREDENTIALS', message: '실패' }, { status: 401 });
        }
        return HttpResponse.json({ ...mockDb.signIn(account), access_expires_at: serverExpiry() });
      }),
      http.post(apiUrl(AUTH_PATHS.refresh), () => {
        mockDb.recordCall('refresh');
        if (!mockDb.refresh()) {
          return HttpResponse.json({ code: 'UNAUTHORIZED', message: '로그인이 필요합니다.' }, { status: 401 });
        }
        return HttpResponse.json({ access_expires_at: serverExpiry() });
      }),
    );
    const store = makeStore();
    const outcome = await store.dispatch(
      login({ login_id: mockSuperAdmin.user.login_id, password: mockSuperAdmin.password }, 'admin'),
    );
    expect(outcome.ok).toBe(true);
    expect(store.getState().auth.accessExpiresAt).toBe('2026-12-03 10:05:00');

    await vi.advanceTimersByTimeAsync(HOUR);

    // 로그인 값은 만료 1분 전(10:04:00)에 한 번 갱신하고, 그 응답(약 4분 뒤)은 10분 미만이라 다시 예약하지 않는다.
    expect(mockDb.callCount('refresh')).toBeLessThanOrEqual(1);
    expect(mockDb.callCount('refresh')).toBe(1);
    expect(store.getState().auth.status).toBe('authenticated');
  });

  it('로그아웃하면 예약된 refresh가 호출되지 않는다', async () => {
    const store = await signedInStore();

    await store.dispatch(logout());
    expect(mockDb.callCount('logout')).toBe(1);
    expect(store.getState().auth.status).toBe('unauthenticated');

    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(mockDb.callCount('refresh')).toBe(0);
  });
});
