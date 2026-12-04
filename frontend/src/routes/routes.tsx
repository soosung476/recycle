import type { ReactNode } from 'react';
import { Navigate, type RouteObject } from 'react-router';
import { MyProfilePage } from '../features/account/MyProfilePage';
import { PasswordChangePage } from '../features/account/PasswordChangePage';
import { BinDetailScreen, BinListScreen } from '../features/bins/BinsScreens';
import { DashboardScreen } from '../features/dashboard/DashboardScreen';
import {
  MemberCreateScreen,
  MemberDetailScreen,
  MemberListScreen,
} from '../features/members/MembersScreens';
import { PermissionsRoute } from '../features/permissions/PermissionsScreens';
import { RawDataScreen } from '../features/rawData/RawDataScreens';
import { RequestDetailScreen, RequestListScreen } from '../features/requests/RequestsScreens';
import { ResultsScreen } from '../features/results/ResultsScreens';
import { NotFoundPage } from '../pages/NotFoundPage';
import { UserHomePage } from '../pages/UserHomePage';
import {
  AreaGuard,
  ChangeRequiredRoute,
  LoginRoute,
  MenuRoute,
  SignupRoute,
  UnlistedMenuRoute,
} from './guards';
import {
  ADMIN_BINS_PATH,
  ADMIN_DASHBOARD_PATH,
  ADMIN_HOME_PATH,
  ADMIN_LOGIN_PATH,
  ADMIN_MEMBER_NEW_PATH,
  ADMIN_MEMBERS_PATH,
  ADMIN_MENU_PATHS,
  ADMIN_PASSWORD_PATH,
  ADMIN_PERMISSIONS_PATH,
  ADMIN_PROFILE_PATH,
  ADMIN_RAW_DATA_PATH,
  ADMIN_REQUESTS_PATH,
  ADMIN_RESULTS_PATH,
  CHANGE_REQUIRED_PATH,
  SIGNUP_PATH,
  USER_BINS_PATH,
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
  [USER_BINS_PATH]: <BinListScreen area="user" />,
  [ADMIN_BINS_PATH]: <BinListScreen area="admin" />,
  [ADMIN_MEMBERS_PATH]: <MemberListScreen />,
  [ADMIN_REQUESTS_PATH]: <RequestListScreen />,
  [ADMIN_RESULTS_PATH]: <ResultsScreen />,
  [ADMIN_RAW_DATA_PATH]: <RawDataScreen />,
  [USER_PROFILE_PATH]: <MyProfilePage area="user" />,
  [USER_PASSWORD_PATH]: <PasswordChangePage area="user" />,
  [ADMIN_PROFILE_PATH]: <MyProfilePage area="admin" />,
  [ADMIN_PASSWORD_PATH]: <PasswordChangePage area="admin" />,
};

function menuRoute(path: string): RouteObject {
  // 권한·메뉴 관리는 최고관리자 잠김 방지(메뉴가 꺼져도 메뉴 설정 탭) 때문에 자체 판정을 쓴다(S6-2 R-3).
  if (path === ADMIN_PERMISSIONS_PATH) return { path, element: <PermissionsRoute /> };
  return { path, element: <MenuRoute path={path}>{MENU_SCREENS[path]}</MenuRoute> };
}

/** 수거함 상세: 접근은 상위 수거함 메뉴(목록 경로)의 판정을 그대로 쓴다. */
function binDetailRoute(listPath: string, area: 'user' | 'admin'): RouteObject {
  return {
    path: `${listPath}/:binId`,
    element: (
      <MenuRoute path={listPath}>
        <BinDetailScreen area={area} />
      </MenuRoute>
    ),
  };
}

/**
 * 회원 등록·상세(S5): 접근은 회원 관리 메뉴의 판정을 그대로 쓰고, 등록은 create 실행권도 본다.
 * 정적 경로(`new`)가 경로 매개변수(`:memberId`)보다 먼저 맞는다.
 */
const memberRoutes: RouteObject[] = [
  {
    path: ADMIN_MEMBER_NEW_PATH,
    element: (
      <MenuRoute path={ADMIN_MEMBERS_PATH} action="create">
        <MemberCreateScreen />
      </MenuRoute>
    ),
  },
  {
    path: `${ADMIN_MEMBERS_PATH}/:memberId`,
    element: (
      <MenuRoute path={ADMIN_MEMBERS_PATH}>
        <MemberDetailScreen />
      </MenuRoute>
    ),
  },
];

/** 조치 요청 상세(S9): 접근은 조치 요청 관리 메뉴(목록 경로)의 판정을 그대로 쓴다. */
const requestDetailRoute: RouteObject = {
  path: `${ADMIN_REQUESTS_PATH}/:requestId`,
  element: (
    <MenuRoute path={ADMIN_REQUESTS_PATH}>
      <RequestDetailScreen />
    </MenuRoute>
  ),
};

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
      binDetailRoute(ADMIN_BINS_PATH, 'admin'),
      ...memberRoutes,
      requestDetailRoute,
      // 화면 라우트가 없는 경로: 권한 메뉴에 있으면 '준비 중', 없으면 404
      { path: '*', element: <UnlistedMenuRoute /> },
    ],
  },
  {
    path: '/',
    element: <AreaGuard area="user" />,
    children: [
      { index: true, element: <UserHomePage /> },
      ...USER_MENU_PATHS.map(menuRoute),
      binDetailRoute(USER_BINS_PATH, 'user'),
    ],
  },
  { path: '*', element: <NotFoundPage standalone /> },
];
