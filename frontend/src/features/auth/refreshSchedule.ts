import { parseKst } from '../../lib/kst';

/** 액세스 토큰 만료 몇 밀리초 전에 미리 갱신할지 */
export const REFRESH_LEAD_MS = 60_000;
/**
 * 로그인·앱 복원으로 받은 만료 시각의 지연 하한. 만료 시각이 이미 1분 안쪽이거나 지난 것처럼 보이면
 * 곧바로가 아니라 이 간격 뒤에 한 번 갱신한다. 반복은 아래 갱신 응답 하한이 막는다.
 */
export const MIN_REFRESH_DELAY_MS = 10_000;
/**
 * 갱신 응답으로 받은 만료 시각을 예약할 최소 지연(10분). 정상 갱신 응답은 거의 8시간 뒤이므로 이보다 짧으면
 * PC 시계가 서버보다 앞서 있거나(예: 7시간 55분 앞서면 약 4분) 세션(family) 만료가 코앞이라 갱신해도 연장되지 않는
 * 경우다. 어느 쪽이든 짧은 간격 갱신만 반복되므로 예약하지 않고 보호 API의 401 → 갱신 → 재시도에 맡긴다.
 */
export const MIN_RESCHEDULE_AFTER_REFRESH_MS = 10 * 60_000;
/** 예약된 사전 갱신이 네트워크 오류·5xx로 실패했을 때 다시 시도할 간격(R-10) */
export const REFRESH_RETRY_DELAY_MS = 30_000;
/** setTimeout이 다룰 수 있는 최대 지연 */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

export interface RefreshDelayOptions {
  /** 이 만료 시각이 방금 끝난 refresh 응답에서 왔는지(로그인·앱 복원이면 false) */
  fromRefresh?: boolean;
}

/**
 * 다음 자동 갱신까지 기다릴 밀리초. `access_expires_at`(KST)보다 1분 앞선 시각을 목표로 한다.
 * 만료 시각 형식이 잘못되면 null(예약하지 않음)이다.
 *
 * 갱신 응답으로 받은 만료 시각이면 목표 시각까지 10분(MIN_RESCHEDULE_AFTER_REFRESH_MS)이 남지 않을 때 null이다.
 * 서버가 방금 새 토큰을 줬는데 로컬 시계로는 곧 만료라는 것은 서버와 PC 시계가 어긋났거나 세션(family) 만료가
 * 가까워 더 연장되지 않는다는 뜻이고, 다시 예약하면 짧은 간격 갱신이 이어진다. 이때는 예약을 멈추고 보호 API의
 * 401 → 갱신(single-flight) → 재시도에 맡긴다.
 * 로그인·앱 복원 값은 하한(10초)까지 당겨 한 번은 갱신해 본다(그 응답이 짧으면 거기서 멈춘다).
 */
export function computeRefreshDelay(
  accessExpiresAt: string,
  nowMs: number,
  { fromRefresh = false }: RefreshDelayOptions = {},
): number | null {
  const expiresAtMs = parseKst(accessExpiresAt);
  if (expiresAtMs === null) return null;
  const delay = expiresAtMs - REFRESH_LEAD_MS - nowMs;
  if (fromRefresh && delay < MIN_RESCHEDULE_AFTER_REFRESH_MS) return null;
  return Math.min(Math.max(delay, MIN_REFRESH_DELAY_MS), MAX_TIMER_DELAY_MS);
}

/**
 * 사전 갱신이 일시적으로 실패한 뒤 30초 뒤에 다시 시도할지. 다시 시도할 시각이 액세스 토큰 만료 시각을
 * 넘기면 시도하지 않고 다음 보호 API의 401 처리(갱신 후 재시도)에 맡긴다.
 */
export function shouldRetryScheduledRefresh(accessExpiresAt: string | null, nowMs: number): boolean {
  if (!accessExpiresAt) return false;
  const expiresAtMs = parseKst(accessExpiresAt);
  if (expiresAtMs === null) return false;
  return nowMs + REFRESH_RETRY_DELAY_MS < expiresAtMs;
}
