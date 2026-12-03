import { useEffect } from 'react';
import { RouterProvider, type DataRouter } from 'react-router';
import { ErrorNotice } from '../components/ErrorNotice';
import { Spinner } from '../components/Spinner';
import { selectAuthStatus } from '../features/auth/authSlice';
import { bootstrapSession } from '../features/auth/authThunks';
import { useLogoutBroadcastSync } from '../features/auth/useLogoutBroadcastSync';
import { useAppDispatch, useAppSelector } from './hooks';

/**
 * 앱 루트. 시작할 때 인증 상태를 복원하고(R-7), 끝날 때까지 전체 화면 스피너를 보여 준다.
 */
export function App({ router }: { router: DataRouter }) {
  const dispatch = useAppDispatch();
  const status = useAppSelector(selectAuthStatus);

  useLogoutBroadcastSync();

  useEffect(() => {
    void dispatch(bootstrapSession());
  }, [dispatch]);

  if (status === 'idle' || status === 'checking') {
    return <Spinner fullScreen label="로그인 상태를 확인하는 중입니다" />;
  }
  if (status === 'error') {
    return (
      <div className="boot-error">
        <ErrorNotice onRetry={() => void dispatch(bootstrapSession())} />
      </div>
    );
  }
  return <RouterProvider router={router} />;
}
