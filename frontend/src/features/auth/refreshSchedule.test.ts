import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeStore } from '../../app/store';
import { parseKst } from '../../lib/kst';
import { mockDb } from '../../mocks/db';
import { mockSuperAdmin } from '../../mocks/fixtures';
import { bootstrapSession, logout } from './authThunks';
import { computeRefreshDelay, MIN_REFRESH_DELAY_MS, REFRESH_LEAD_MS } from './refreshSchedule';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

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

  it('형식이 다른 값은 예약하지 않는다', () => {
    expect(computeRefreshDelay('2026-12-03T10:10:00+09:00', now)).toBeNull();
    expect(computeRefreshDelay('2026-12-03', now)).toBeNull();
    expect(computeRefreshDelay('2026-02-30 10:00:00', now)).toBeNull();
  });

  it('parseKst는 KST 문자열을 UTC+9 기준 epoch로 바꾼다', () => {
    expect(parseKst('2026-12-03 10:00:00')).toBe(now);
  });
});

describe('만료 직전 자동 갱신 예약(가짜 타이머)', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      now: new Date('2026-12-03T10:00:00+09:00'),
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
  });

  afterEach(() => {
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

  it('로그아웃하면 예약된 refresh가 호출되지 않는다', async () => {
    const store = await signedInStore();

    await store.dispatch(logout());
    expect(mockDb.callCount('logout')).toBe(1);
    expect(store.getState().auth.status).toBe('unauthenticated');

    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(mockDb.callCount('refresh')).toBe(0);
  });
});
