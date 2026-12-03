import type { ReactNode } from 'react';
import { Navigate, type RouteObject } from 'react-router';
import { MyProfilePage } from '../features/account/MyProfilePage';
import { PasswordChangePage } from '../features/account/PasswordChangePage';
import { DashboardScreen } from '../features/dashboard/DashboardScreen';
import { NotFoundPage } from '../pages/NotFoundPage';
import { UserHomePage } from '../pages/UserHomePage';
import { AreaGuard, ChangeRequiredRoute, LoginRoute, MenuRoute, SignupRoute } from './guards';
import {
  ADMIN_DASHBOARD_PATH,
  ADMIN_HOME_PATH,
  ADMIN_LOGIN_PATH,
  ADMIN_MENU_PATHS,
  ADMIN_PASSWORD_PATH,
  ADMIN_PROFILE_PATH,
  CHANGE_REQUIRED_PATH,
  SIGNUP_PATH,
  USER_DASHBOARD_PATH,
  USER_LOGIN_PATH,
  USER_MENU_PATHS,
  USER_PASSWORD_PATH,
  USER_PROFILE_PATH,
} from './paths';

/** 만들어진 메뉴 화면. 여기에 없는 메뉴 경로는 '준비 중' 화면을 보여 준다. */
const MENU_SCREENS: Partial<Record<string, ReactNode>> = {
  [USER_DASHBOARD_PATH]: <DashboardScreen area="user" />,
  [ADMIN_DASHBOARD_PATH]: <DashboardScreen area="admin" />,
  [USER_PROFILE_PATH]: <MyProfilePage area="user" />,
  [USER_PASSWORD_PATH]: <PasswordChangePage area="user" />,
  [ADMIN_PROFILE_PATH]: <MyProfilePage area="admin" />,
  [ADMIN_PASSWORD_PATH]: <PasswordChangePage area="admin" />,
};

function menuRoute(path: string): RouteObject {
  return { path, element: <MenuRoute path={path}>{MENU_SCREENS[path]}</MenuRoute> };
}

/**
 * 사용자 영역은 `/`, 관리자 영역은 `/admin`(G1). 로그인 화면은 영역별로 따로 둔다(G2).
 * 회원 가입과 임시 비밀번호 변경은 메뉴가 아닌 공개·특수 경로다.
 * 브라우저는 createBrowserRouter, 테스트는 createMemoryRouter로 같은 라우트를 쓴다.
 */
export const appRoutes: RouteObject[] = [
  { path: USER_LOGIN_PATH, element: <LoginRoute area="user" /> },
  { path: ADMIN_LOGIN_PATH, element: <LoginRoute area="admin" /> },
  { path: SIGNUP_PATH, element: <SignupRoute /> },
  { path: CHANGE_REQUIRED_PATH, element: <ChangeRequiredRoute /> },
  {
    path: '/admin',
    element: <AreaGuard area="admin" />,
    children: [
      { index: true, element: <Navigate to={ADMIN_HOME_PATH} replace /> },
      ...ADMIN_MENU_PATHS.map(menuRoute),
      { path: '*', element: <NotFoundPage /> },
    ],
  },
  {
    path: '/',
    element: <AreaGuard area="user" />,
    children: [
      { index: true, element: <UserHomePage /> },
      ...USER_MENU_PATHS.map(menuRoute),
    ],
  },
  { path: '*', element: <NotFoundPage standalone /> },
];
