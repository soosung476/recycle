import { useEffect, useState } from 'react';
import { RouterProvider, type DataRouter } from 'react-router';
import { ErrorNotice } from '../components/ErrorNotice';
import { Spinner } from '../components/Spinner';
import { selectAuthStatus } from '../features/auth/authSlice';
import { bootstrapSession } from '../features/auth/authThunks';
import { useLogoutBroadcastSync } from '../features/auth/useLogoutBroadcastSync';
import { useAppDispatch, useAppSelector } from './hooks';

/**
 * 앱 루트. 시작할 때 인증 상태를 복원하고(R-7), 끝날 때까지 전체 화면 스피너를 보여 준다.
 * 복원이 실패하면 오류 안내와 다시 시도를 보이고, 다시 시도하는 동안에는 그 버튼을 잠근다.
 */
export function App({ router }: { router: DataRouter }) {
  const dispatch = useAppDispatch();
  const status = useAppSelector(selectAuthStatus);
  const [retrying, setRetrying] = useState(false);

  useLogoutBroadcastSync();

  useEffect(() => {
    void dispatch(bootstrapSession());
  }, [dispatch]);

  async function handleRetry() {
    if (retrying) return;
    setRetrying(true);
    await dispatch(bootstrapSession());
    setRetrying(false);
  }

  // 시작 실패 안내의 다시 시도 중에는 전체 화면 스피너로 바꾸지 않고 같은 안내에서 버튼만 잠근다.
  if (status === 'error' || (retrying && status === 'checking')) {
    return (
      <div className="boot-error">
        <ErrorNotice onRetry={() => void handleRetry()} retrying={retrying} />
      </div>
    );
  }
  if (status === 'idle' || status === 'checking') {
    return <Spinner fullScreen label="로그인 상태를 확인하는 중입니다" />;
  }
  return <RouterProvider router={router} />;
}
