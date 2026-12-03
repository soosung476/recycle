import { parseKst } from '../../lib/kst';

/** 액세스 토큰 만료 몇 밀리초 전에 미리 갱신할지 */
export const REFRESH_LEAD_MS = 60_000;
/**
 * 계산한 지연이 너무 짧을 때의 하한. 서버와 PC 시계가 크게 어긋나 만료 시각이 이미 지난 것처럼
 * 보이면 갱신이 끝없이 이어질 수 있어 최소 간격을 둔다.
 */
export const MIN_REFRESH_DELAY_MS = 10_000;
/** setTimeout이 다룰 수 있는 최대 지연 */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/**
 * 다음 자동 갱신까지 기다릴 밀리초. `access_expires_at`(KST)보다 1분 앞선 시각을 목표로 한다.
 * 만료 시각 형식이 잘못되면 null(예약하지 않음)이다.
 */
export function computeRefreshDelay(accessExpiresAt: string, nowMs: number): number | null {
  const expiresAtMs = parseKst(accessExpiresAt);
  if (expiresAtMs === null) return null;
  const delay = expiresAtMs - REFRESH_LEAD_MS - nowMs;
  return Math.min(Math.max(delay, MIN_REFRESH_DELAY_MS), MAX_TIMER_DELAY_MS);
}
