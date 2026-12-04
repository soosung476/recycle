import type { ReactNode } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';
import { isAdminRole, type MenuAction } from '../api/types';
import { useAppSelector } from '../app/hooks';
import { AppLayout } from '../components/layout/AppLayout';
import { HeaderOnlyLayout } from '../components/layout/HeaderOnlyLayout';
import { SignupPage } from '../features/account/SignupPage';
import { TemporaryPasswordPage } from '../features/account/TemporaryPasswordPage';
import {
  selectAuthStatus,
  selectCurrentUser,
  selectMenus,
  selectSessionEnd,
} from '../features/auth/authSlice';
import { LoginPage } from '../features/auth/LoginPage';
import { loginNoticeForSessionEnd, loginRouteState } from '../features/auth/loginNotice';
import { ComingSoonPage } from '../pages/ComingSoonPage';
import { ForbiddenPage } from '../pages/ForbiddenPage';
import { NotFoundPage } from '../pages/NotFoundPage';
import {
  ADMIN_HOME_PATH,
  CHANGE_REQUIRED_PATH,
  findMenuByPath,
  homePathFor,
  landingPathFor,
  loginPathFor,
  USER_LOGIN_PATH,
  type Area,
} from './paths';

/**
 * 영역 접근 제어(R-8).
 * ① 미인증이면 그 영역의 로그인 화면으로 보낸다(로그아웃·갱신 실패 뒤 이동도 여기서 일어난다).
 *    로그인 시간이 지나 끝난 세션이면 로그인 화면에 만료 안내를 넘긴다. 로그인 화면이 안내를 받으면 종료 정보를
 *    비우므로(sessionEndAcknowledged) 안내는 만료 직후 첫 이동에만 붙는다.
 * ② 임시 비밀번호 계정(must_change_password)은 모든 보호 경로에서 강제 변경 화면으로 보낸다(A15).
 *    로그인 중에 보호 API가 403 PASSWORD_CHANGE_REQUIRED를 줘도 baseQuery가 이 상태로 바꿔 같은 이동이 일어난다.
 * ③ user 역할이 관리자 영역을 열면 403.
 * ④ 관리자 역할이 사용자 영역을 열면 관리자 대시보드로 보낸다.
 * 원래 경로는 기억하지 않는다. 다시 로그인하면 역할별 첫 화면으로 간다(A9).
 */
export function AreaGuard({ area }: { area: Area }) {
  const status = useAppSelector(selectAuthStatus);
  const user = useAppSelector(selectCurrentUser);
  const sessionEnd = useAppSelector(selectSessionEnd);

  if (status !== 'authenticated' || !user) {
    return (
      <Navigate
        to={loginPathFor(area)}
        replace
        state={loginRouteState(loginNoticeForSessionEnd(sessionEnd))}
      />
    );
  }
  if (user.must_change_password) {
    return <Navigate to={CHANGE_REQUIRED_PATH} replace />;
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

/**
 * ⑤ 권한 메뉴에 없는(회수·비활성) 메뉴 경로는 403. action을 주면 그 기능 실행권이 없어도 403(예: 회원 등록은 create).
 * 있으면 그 화면(children), 화면이 아직 없으면 메뉴 이름의 '준비 중' 화면.
 */
export function MenuRoute({
  path,
  action,
  children,
}: {
  path: string;
  action?: MenuAction;
  children?: ReactNode;
}) {
  const menus = useAppSelector(selectMenus);
  const menu = findMenuByPath(menus, path);
  if (!menu || (action !== undefined && !menu.actions.includes(action))) return <ForbiddenPage />;
  return children ?? <ComingSoonPage title={menu.name} />;
}

/**
 * 화면 라우트가 없는 관리자 경로. 권한 메뉴에 그 경로가 있으면(백엔드 시드에 새로 생긴 메뉴 등) MenuRoute의
 * '준비 중' 화면, 없으면 404다.
 */
export function UnlistedMenuRoute() {
  const { pathname } = useLocation();
  const menus = useAppSelector(selectMenus);
  if (!findMenuByPath(menus, pathname)) return <NotFoundPage />;
  return <MenuRoute path={pathname} />;
}

/** ⑥ 이미 로그인한 상태로 로그인 화면에 오면 첫 화면(임시 비밀번호면 변경 화면)으로 보낸다. */
export function LoginRoute({ area }: { area: Area }) {
  const status = useAppSelector(selectAuthStatus);
  const user = useAppSelector(selectCurrentUser);
  if (status === 'authenticated' && user) {
    return <Navigate to={landingPathFor(user)} replace />;
  }
  // 영역이 바뀌면 입력값·오류를 이어 쓰지 않도록 새로 만든다.
  return <LoginPage key={area} area={area} />;
}

/** 회원 가입은 미인증 사용자 전용이다(R-5). */
export function SignupRoute() {
  const status = useAppSelector(selectAuthStatus);
  const user = useAppSelector(selectCurrentUser);
  if (status === 'authenticated' && user) {
    return <Navigate to={landingPathFor(user)} replace />;
  }
  return <SignupPage />;
}

/**
 * 임시 비밀번호 강제 변경 화면(R-8). 사이드바 없이 헤더만 둔다.
 * - 미인증: /login. 다만 임시 비밀번호 변경(password-changed)으로 세션이 끝났으면
 *   그 역할의 로그인 화면(관리자는 /admin/login)으로 보내고 '새 비밀번호로 다시 로그인' 안내를 붙인다.
 *   직접 로그아웃 등 다른 이유로 끝난 세션의 영역은 따르지 않는다.
 * - must_change_password가 false: 역할별 첫 화면
 */
export function ChangeRequiredRoute() {
  const status = useAppSelector(selectAuthStatus);
  const user = useAppSelector(selectCurrentUser);
  const sessionEnd = useAppSelector(selectSessionEnd);

  if (status !== 'authenticated' || !user) {
    const passwordChanged = sessionEnd?.reason === 'password-changed';
    return (
      <Navigate
        to={passwordChanged ? loginPathFor(sessionEnd.area) : USER_LOGIN_PATH}
        replace
        state={loginRouteState(loginNoticeForSessionEnd(sessionEnd))}
      />
    );
  }
  if (!user.must_change_password) {
    return <Navigate to={homePathFor(user.role)} replace />;
  }
  return (
    <HeaderOnlyLayout>
      <TemporaryPasswordPage />
    </HeaderOnlyLayout>
  );
}
