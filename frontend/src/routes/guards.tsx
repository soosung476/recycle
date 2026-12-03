import { Navigate, Outlet } from 'react-router';
import { isAdminRole } from '../api/types';
import { useAppSelector } from '../app/hooks';
import { AppLayout } from '../components/layout/AppLayout';
import { selectAuthStatus, selectCurrentUser, selectMenus } from '../features/auth/authSlice';
import { LoginPage } from '../features/auth/LoginPage';
import { ComingSoonPage } from '../pages/ComingSoonPage';
import { ForbiddenPage } from '../pages/ForbiddenPage';
import { ADMIN_HOME_PATH, findMenuByPath, homePathFor, loginPathFor, type Area } from './paths';

/**
 * 영역 접근 제어(R-8).
 * ① 미인증이면 그 영역의 로그인 화면으로 보낸다(로그아웃·갱신 실패 뒤 이동도 여기서 일어난다).
 * ② user 역할이 관리자 영역을 열면 403.
 * ③ 관리자 역할이 사용자 영역을 열면 관리자 대시보드로 보낸다.
 * 원래 경로는 기억하지 않는다. 다시 로그인하면 역할별 첫 화면으로 간다(A9).
 */
export function AreaGuard({ area }: { area: Area }) {
  const status = useAppSelector(selectAuthStatus);
  const user = useAppSelector(selectCurrentUser);

  if (status !== 'authenticated' || !user) {
    return <Navigate to={loginPathFor(area)} replace />;
  }
  if (area === 'admin' && !isAdminRole(user.role)) {
    return (
      <AppLayout>
        <ForbiddenPage />
      </AppLayout>
    );
  }
  if (area === 'user' && isAdminRole(user.role)) {
    return <Navigate to={ADMIN_HOME_PATH} replace />;
  }
  return (
    <AppLayout>
      <Outlet />
    </AppLayout>
  );
}

/** ④ 권한 메뉴에 없는(회수·비활성) 메뉴 경로는 403. 있으면 메뉴 이름의 '준비 중' 화면. */
export function MenuRoute({ path }: { path: string }) {
  const menus = useAppSelector(selectMenus);
  const menu = findMenuByPath(menus, path);
  if (!menu) return <ForbiddenPage />;
  return <ComingSoonPage title={menu.name} />;
}

/** ⑥ 이미 로그인한 상태로 로그인 화면에 오면 역할별 첫 화면으로 보낸다. */
export function LoginRoute({ area }: { area: Area }) {
  const status = useAppSelector(selectAuthStatus);
  const user = useAppSelector(selectCurrentUser);
  if (status === 'authenticated' && user) {
    return <Navigate to={homePathFor(user.role)} replace />;
  }
  return <LoginPage area={area} />;
}
