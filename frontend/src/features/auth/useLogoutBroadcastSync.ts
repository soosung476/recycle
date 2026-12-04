import { useEffect } from 'react';
import { useAppDispatch } from '../../app/hooks';
import { subscribeLogoutBroadcast } from './authBroadcast';
import { sessionCleared } from './authSlice';

/** 다른 탭의 로그아웃 알림을 받으면 이 탭도 상태를 비운다(로그인 화면 이동은 라우트 가드가 한다). */
export function useLogoutBroadcastSync(): void {
  const dispatch = useAppDispatch();
  useEffect(
    () =>
      subscribeLogoutBroadcast(() => {
        dispatch(sessionCleared('broadcast'));
      }),
    [dispatch],
  );
}
