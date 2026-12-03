import { api } from '../../api/api';
import type { AppStartListening } from '../../app/store';
import { sessionCleared } from './authSlice';
import { computeRefreshDelay } from './refreshSchedule';

export function registerAuthListeners(startListening: AppStartListening): void {
  // 세션이 비워지면(로그아웃·갱신 실패·다른 탭 로그아웃) RTK Query 캐시도 비운다.
  startListening({
    actionCreator: sessionCleared,
    effect: (_action, listenerApi) => {
      listenerApi.dispatch(api.util.resetApiState());
    },
  });

  // 만료 직전 자동 갱신(A7): access_expires_at 1분 전에 refresh를 호출한다.
  // 만료 시각이 바뀔 때마다(로그인·복원·갱신 응답) 기존 예약을 취소하고 다시 예약하며,
  // 로그아웃·세션 종료로 값이 비면 예약만 취소한다.
  startListening({
    predicate: (_action, currentState, previousState) =>
      currentState.auth.accessExpiresAt !== previousState.auth.accessExpiresAt,
    effect: async (_action, listenerApi) => {
      listenerApi.cancelActiveListeners();
      const { status, accessExpiresAt } = listenerApi.getState().auth;
      if (status !== 'authenticated' || !accessExpiresAt) return;
      const delayMs = computeRefreshDelay(accessExpiresAt, Date.now());
      if (delayMs === null) return;
      await listenerApi.delay(delayMs);
      await listenerApi.dispatch(api.endpoints.refresh.initiate(undefined, { track: false }));
    },
  });
}
