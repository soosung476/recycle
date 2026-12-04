import { api } from '../../api/api';
import { isTransientError, toApiError } from '../../api/errors';
import type { AppStartListening } from '../../app/store';
import { accessExpiryUpdated, sessionCleared } from './authSlice';
import {
  computeRefreshDelay,
  REFRESH_RETRY_DELAY_MS,
  shouldRetryScheduledRefresh,
} from './refreshSchedule';

export function registerAuthListeners(startListening: AppStartListening): void {
  // 세션이 비워지면(로그아웃·갱신 실패·다른 탭 로그아웃·임시 비밀번호 변경) RTK Query 캐시도 비운다.
  startListening({
    actionCreator: sessionCleared,
    effect: (_action, listenerApi) => {
      listenerApi.dispatch(api.util.resetApiState());
    },
  });

  // 만료 직전 자동 갱신(A7): access_expires_at 1분 전에 refresh를 호출한다.
  // 만료 시각이 바뀔 때마다(로그인·복원·갱신 응답) 기존 예약을 취소하고 다시 예약하며,
  // 로그아웃·세션 종료로 값이 비면 예약만 취소한다.
  // 갱신이 네트워크 오류·5xx로 실패하면 로그아웃하지 않고 30초 뒤 다시 시도한다(R-10).
  // 401·403이면 baseQuery가 세션을 비우므로 여기서는 더 하지 않는다.
  // 갱신 응답(accessExpiryUpdated)의 만료 시각이 로컬 시계로 10분 안쪽이면(서버·PC 시계 어긋남, 세션 만료 임박)
  // 다시 예약하지 않는다.
  startListening({
    predicate: (_action, currentState, previousState) =>
      currentState.auth.accessExpiresAt !== previousState.auth.accessExpiresAt,
    effect: async (action, listenerApi) => {
      listenerApi.cancelActiveListeners();
      const { status, accessExpiresAt } = listenerApi.getState().auth;
      if (status !== 'authenticated' || !accessExpiresAt) return;
      const delayMs = computeRefreshDelay(accessExpiresAt, Date.now(), {
        fromRefresh: accessExpiryUpdated.match(action),
      });
      if (delayMs === null) return;
      await listenerApi.delay(delayMs);

      for (;;) {
        const result = await listenerApi.dispatch(
          api.endpoints.refresh.initiate(undefined, { track: false }),
        );
        if (!result.error || !isTransientError(toApiError(result.error))) return;
        const auth = listenerApi.getState().auth;
        if (auth.status !== 'authenticated') return;
        if (!shouldRetryScheduledRefresh(auth.accessExpiresAt, Date.now())) return;
        await listenerApi.delay(REFRESH_RETRY_DELAY_MS);
      }
    },
  });
}
