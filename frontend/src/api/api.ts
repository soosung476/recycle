import { createApi } from '@reduxjs/toolkit/query/react';
import { baseQueryWithSession } from './baseQuery';
import { ACCOUNT_PATHS, AUTH_PATHS } from './config';
import type {
  AuthSession,
  ChangePasswordRequest,
  ChangeTemporaryPasswordRequest,
  LoginRequest,
  MyProfile,
  PermissionsResponse,
  RefreshResponse,
  SignupRequest,
  UpdateMyProfileRequest,
} from './types';

/**
 * 반영된 현재 결과를 읽는 조회(대시보드·수거함·전처리 결과 관리의 현재 결과·반영 행)가 함께 다는 태그.
 * 전처리 결과를 반영하면(S7) 이 태그를 무효화해 현재 결과를 다시 받는다.
 */
export const CURRENT_RESULTS_TAG = 'CurrentResults';

/**
 * 서버 데이터용 RTK Query API. 이후 스토리는 `api.injectEndpoints`로 엔드포인트를 더한다.
 *
 * 비밀번호가 담긴 mutation(login·adminLogin·signup·changePassword·changeTemporaryPassword)은
 * 스토어에 인자가 남지 않도록 `initiate(arg, { track: false })`로만 호출한다.
 */
export const api = createApi({
  reducerPath: 'api',
  baseQuery: baseQueryWithSession,
  tagTypes: [CURRENT_RESULTS_TAG],
  endpoints: (build) => ({
    me: build.query<AuthSession, void>({
      query: () => AUTH_PATHS.me,
    }),
    permissions: build.query<PermissionsResponse, void>({
      query: () => AUTH_PATHS.permissions,
    }),
    /** 사용자 로그인: user 역할만 성공한다. */
    login: build.mutation<AuthSession, LoginRequest>({
      query: (body) => ({ url: AUTH_PATHS.login, method: 'POST', body }),
    }),
    /** 관리자 로그인: 관리자 역할만 성공한다. */
    adminLogin: build.mutation<AuthSession, LoginRequest>({
      query: (body) => ({ url: AUTH_PATHS.adminLogin, method: 'POST', body }),
    }),
    refresh: build.mutation<RefreshResponse, void>({
      query: () => ({ url: AUTH_PATHS.refresh, method: 'POST' }),
    }),
    logout: build.mutation<void, void>({
      query: () => ({ url: AUTH_PATHS.logout, method: 'POST' }),
    }),
    /** 회원 가입 → 201. 응답 본문에 의존하지 않는다. */
    signup: build.mutation<void, SignupRequest>({
      query: (body) => ({ url: AUTH_PATHS.signup, method: 'POST', body }),
      transformResponse: () => undefined,
    }),
    getMyProfile: build.query<MyProfile, void>({
      query: () => ACCOUNT_PATHS.profile,
    }),
    /** 내 정보 수정. 응답(최신 정보)으로 조회 캐시를 바꾸는 일은 화면이 한다. */
    updateMyProfile: build.mutation<MyProfile, UpdateMyProfileRequest>({
      query: (body) => ({ url: ACCOUNT_PATHS.profile, method: 'PATCH', body }),
    }),
    changePassword: build.mutation<void, ChangePasswordRequest>({
      query: (body) => ({ url: ACCOUNT_PATHS.password, method: 'PUT', body }),
    }),
    changeTemporaryPassword: build.mutation<void, ChangeTemporaryPasswordRequest>({
      query: (body) => ({ url: ACCOUNT_PATHS.temporaryPassword, method: 'PUT', body }),
    }),
  }),
});

export const { useGetMyProfileQuery } = api;
