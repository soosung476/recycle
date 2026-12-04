import {
  fetchBaseQuery,
  type BaseQueryApi,
  type BaseQueryFn,
  type FetchArgs,
  type FetchBaseQueryMeta,
  type QueryReturnValue,
} from '@reduxjs/toolkit/query';
import {
  accessExpiryUpdated,
  menusUpdated,
  passwordChangeRequired,
  sessionCleared,
  type AuthState,
} from '../features/auth/authSlice';
import { API_BASE_URL, AUTH_PATHS } from './config';
import { CLIENT_ERROR_CODES, normalizeError, toTransientClientError } from './errors';
import type { ApiError, PermissionsResponse, RefreshResponse } from './types';

export type AppBaseQuery = BaseQueryFn<
  string | FetchArgs,
  unknown,
  ApiError,
  object,
  FetchBaseQueryMeta
>;

type AppQueryResult = QueryReturnValue<unknown, ApiError, FetchBaseQueryMeta>;

export interface BaseQueryOptions {
  baseUrl?: string;
  /** 테스트에서 실제 요청 객체를 확인할 때 바꿔 끼운다. 기본은 전역 fetch. */
  fetchFn?: typeof fetch;
}

/**
 * 공통 요청: 기본 주소 + `credentials: "include"`(HttpOnly 쿠키 전송) + 오류 정규화.
 */
export function createBaseQuery(options: BaseQueryOptions = {}): AppBaseQuery {
  const rawBaseQuery = fetchBaseQuery({
    baseUrl: options.baseUrl ?? API_BASE_URL,
    credentials: 'include',
    fetchFn: options.fetchFn,
  });
  return async (args, api, extraOptions) => {
    const result = await rawBaseQuery(args, api, extraOptions);
    if (result.error) return { error: normalizeError(result.error), meta: result.meta };
    return { data: result.data, meta: result.meta };
  };
}

/** 401이어도 토큰 갱신을 시도하지 않는 인증 API */
const REFRESH_EXEMPT_PATHS: ReadonlySet<string> = new Set([
  AUTH_PATHS.login,
  AUTH_PATHS.adminLogin,
  AUTH_PATHS.signup,
  AUTH_PATHS.refresh,
  AUTH_PATHS.logout,
]);

/** 403이어도 권한·메뉴를 다시 받지 않는 API (permissions 자체는 무한 반복 방지) */
const PERMISSION_RELOAD_EXEMPT_PATHS: ReadonlySet<string> = new Set([
  AUTH_PATHS.permissions,
  AUTH_PATHS.login,
  AUTH_PATHS.adminLogin,
  AUTH_PATHS.signup,
  AUTH_PATHS.refresh,
  AUTH_PATHS.logout,
]);

/** 임시 비밀번호 회원이 허용 목록 밖 보호 API를 부르면 서버가 주는 403 code */
export const PASSWORD_CHANGE_REQUIRED_CODE = 'PASSWORD_CHANGE_REQUIRED';

function requestPath(args: string | FetchArgs): string {
  const url = typeof args === 'string' ? args : args.url;
  return url.split('?')[0];
}

function isAuthenticated(state: unknown): boolean {
  return (state as { auth?: AuthState }).auth?.status === 'authenticated';
}

function isRefreshResponse(data: unknown): data is RefreshResponse {
  return (
    typeof data === 'object' &&
    data !== null &&
    typeof (data as Record<string, unknown>).access_expires_at === 'string'
  );
}

function isPermissionsResponse(data: unknown): data is PermissionsResponse {
  return (
    typeof data === 'object' &&
    data !== null &&
    Array.isArray((data as Record<string, unknown>).menus)
  );
}

function invalidResponse(status: number): ApiError {
  return {
    status,
    code: CLIENT_ERROR_CODES.invalidResponse,
    message: '서버 응답 형식이 올바르지 않습니다.',
  };
}

/** refresh가 이 상태로 실패하면 리프레시 토큰이 더는 유효하지 않으므로 세션을 끝낸다. */
export function isSessionEndingRefreshStatus(status: number): boolean {
  return status === 401 || status === 403;
}

/**
 * 처음 401을 받은 요청의 AbortSignal과 무관한 요청 컨텍스트(R-11).
 * 그 요청이 취소돼도(resetApiState·구독 해제·직접 abort) 함께 기다리는 갱신은 끝까지 진행된다.
 */
function detachedApi(api: BaseQueryApi): BaseQueryApi {
  const controller = new AbortController();
  return {
    ...api,
    signal: controller.signal,
    abort: (reason?: string) => controller.abort(reason),
  };
}

/**
 * 세션 처리를 덧씌운 baseQuery.
 *
 * - 401(A7·A9): 보호 API가 401을 받으면 `/auth/refresh`를 한 번만(single-flight) 호출하고
 *   성공하면 원래 요청을 1회 재시도한다. login·admin login·signup·refresh·logout의 401은 갱신 대상이 아니다.
 *   - refresh가 401·403이면 인증 상태와 API 캐시를 비운다(화면은 라우트 가드가 로그인 화면으로 보낸다).
 *   - refresh가 네트워크 오류·5xx이면 세션을 유지하고, 원래 요청은 NETWORK_ERROR·SERVER_ERROR로 실패한다(R-10).
 *   - refresh는 처음 401을 받은 요청의 취소 신호와 분리된 독립 요청이다(R-11).
 * - 403 PASSWORD_CHANGE_REQUIRED: 현재 사용자를 임시 비밀번호 상태로 바꾼다(라우트 가드가 강제 변경 화면으로 보낸다).
 *   권한 부족이 아니므로 권한·메뉴는 다시 받지 않는다(G7 예외).
 * - 403(G7): permissions 외 API가 그 밖의 403을 받으면 권한·메뉴를 한 번 다시 받아 상태를 갱신한다.
 * - `/auth/refresh` 호출(자동 갱신 예약 포함)도 같은 single-flight를 탄다.
 */
export function withSessionHandling(baseQuery: AppBaseQuery): AppBaseQuery {
  let refreshInFlight: Promise<AppQueryResult> | null = null;
  // 갱신이 끝날 때마다 1씩 늘린다. 요청을 보낸 뒤 다른 요청이 이미 갱신을 끝냈는지 판단한다.
  let refreshGeneration = 0;
  let lastRefreshResult: AppQueryResult | null = null;
  let permissionsInFlight: Promise<void> | null = null;

  async function performRefresh(api: BaseQueryApi, extraOptions: object): Promise<AppQueryResult> {
    const result = await baseQuery(
      { url: AUTH_PATHS.refresh, method: 'POST' },
      detachedApi(api),
      extraOptions,
    );
    if (!result.error && isRefreshResponse(result.data)) {
      api.dispatch(accessExpiryUpdated(result.data.access_expires_at));
      return result;
    }
    if (result.error && isSessionEndingRefreshStatus(result.error.status)) {
      api.dispatch(sessionCleared('expired'));
      return result;
    }
    // 네트워크 오류·5xx·그 밖의 실패: 세션은 그대로 두고 오류만 돌려준다.
    const error = result.error
      ? toTransientClientError(result.error)
      : invalidResponse(result.meta?.response?.status ?? 0);
    return { error, meta: result.meta };
  }

  function refreshOnce(api: BaseQueryApi, extraOptions: object): Promise<AppQueryResult> {
    if (!refreshInFlight) {
      refreshInFlight = performRefresh(api, extraOptions)
        .then((result) => {
          lastRefreshResult = result;
          return result;
        })
        .finally(() => {
          refreshInFlight = null;
          refreshGeneration += 1;
        });
    }
    return refreshInFlight;
  }

  function reloadPermissionsOnce(api: BaseQueryApi, extraOptions: object): Promise<void> {
    if (!permissionsInFlight) {
      permissionsInFlight = (async () => {
        const result = await handleRequest({ url: AUTH_PATHS.permissions }, api, extraOptions);
        if (!result.error && isPermissionsResponse(result.data)) {
          api.dispatch(menusUpdated(result.data.menus));
        }
      })().finally(() => {
        permissionsInFlight = null;
      });
    }
    return permissionsInFlight;
  }

  async function handleRequest(
    args: string | FetchArgs,
    api: BaseQueryApi,
    extraOptions: object,
  ): Promise<AppQueryResult> {
    const path = requestPath(args);
    if (path === AUTH_PATHS.refresh) return refreshOnce(api, extraOptions);

    const generationAtStart = refreshGeneration;
    let result = await baseQuery(args, api, extraOptions);

    if (result.error?.status === 401 && !REFRESH_EXEMPT_PATHS.has(path)) {
      let refreshResult: AppQueryResult;
      if (refreshInFlight) {
        refreshResult = await refreshInFlight;
      } else if (refreshGeneration !== generationAtStart && lastRefreshResult) {
        // 이 요청이 나간 뒤 다른 요청이 이미 갱신을 끝냈다. 그 결과를 따른다.
        refreshResult = lastRefreshResult;
      } else {
        refreshResult = await refreshOnce(api, extraOptions);
      }

      if (!refreshResult.error) {
        result = await baseQuery(args, api, extraOptions);
      } else if (!isSessionEndingRefreshStatus(refreshResult.error.status)) {
        // 갱신이 일시적으로 실패했다. 세션은 유지하고 원래 요청을 그 오류로 실패시킨다.
        result = { error: refreshResult.error, meta: result.meta };
      }
    }

    if (result.error?.status === 403 && result.error.code === PASSWORD_CHANGE_REQUIRED_CODE) {
      if (isAuthenticated(api.getState())) api.dispatch(passwordChangeRequired());
      return result;
    }

    if (
      result.error?.status === 403 &&
      !PERMISSION_RELOAD_EXEMPT_PATHS.has(path) &&
      isAuthenticated(api.getState())
    ) {
      await reloadPermissionsOnce(api, extraOptions);
    }

    return result;
  }

  return handleRequest;
}

export const baseQueryWithSession = withSessionHandling(createBaseQuery());
