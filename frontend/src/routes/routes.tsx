import { Navigate, type RouteObject } from 'react-router';
import { NotFoundPage } from '../pages/NotFoundPage';
import { UserHomePage } from '../pages/UserHomePage';
import { AreaGuard, LoginRoute, MenuRoute } from './guards';
import {
  ADMIN_HOME_PATH,
  ADMIN_LOGIN_PATH,
  ADMIN_MENU_PATHS,
  USER_LOGIN_PATH,
  USER_MENU_PATHS,
} from './paths';

/**
 * 사용자 영역은 `/`, 관리자 영역은 `/admin`(G1). 로그인 화면은 영역별로 따로 둔다(G2).
 * 브라우저는 createBrowserRouter, 테스트는 createMemoryRouter로 같은 라우트를 쓴다.
 */
export const appRoutes: RouteObject[] = [
  { path: USER_LOGIN_PATH, element: <LoginRoute area="user" /> },
  { path: ADMIN_LOGIN_PATH, element: <LoginRoute area="admin" /> },
  {
    path: '/admin',
    element: <AreaGuard area="admin" />,
    children: [
      { index: true, element: <Navigate to={ADMIN_HOME_PATH} replace /> },
      ...ADMIN_MENU_PATHS.map((path) => ({ path, element: <MenuRoute path={path} /> })),
      { path: '*', element: <NotFoundPage /> },
    ],
  },
  {
    path: '/',
    element: <AreaGuard area="user" />,
    children: [
      { index: true, element: <UserHomePage /> },
      ...USER_MENU_PATHS.map((path) => ({ path, element: <MenuRoute path={path} /> })),
    ],
  },
  { path: '*', element: <NotFoundPage standalone /> },
];
