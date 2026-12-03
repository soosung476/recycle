import { createApi } from '@reduxjs/toolkit/query/react';
import { baseQueryWithSession } from './baseQuery';
import { AUTH_PATHS } from './config';
import type { AuthSession, LoginRequest, PermissionsResponse, RefreshResponse } from './types';

/**
 * 서버 데이터용 RTK Query API. 이후 스토리는 `api.injectEndpoints`로 엔드포인트를 더한다.
 */
export const api = createApi({
  reducerPath: 'api',
  baseQuery: baseQueryWithSession,
  endpoints: (build) => ({
    me: build.query<AuthSession, void>({
      query: () => AUTH_PATHS.me,
    }),
    permissions: build.query<PermissionsResponse, void>({
      query: () => AUTH_PATHS.permissions,
    }),
    login: build.mutation<AuthSession, LoginRequest>({
      query: (body) => ({ url: AUTH_PATHS.login, method: 'POST', body }),
    }),
    refresh: build.mutation<RefreshResponse, void>({
      query: () => ({ url: AUTH_PATHS.refresh, method: 'POST' }),
    }),
    logout: build.mutation<void, void>({
      query: () => ({ url: AUTH_PATHS.logout, method: 'POST' }),
    }),
  }),
});
