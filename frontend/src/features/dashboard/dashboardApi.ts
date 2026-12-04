import { api, CURRENT_RESULTS_TAG } from '../../api/api';
import { DASHBOARD_PATHS } from '../../api/config';
import type {
  DashboardBinHourly,
  DashboardBinHourlyRequest,
  DashboardFilters,
  DashboardSummary,
  DashboardSummaryRequest,
} from '../../api/types';
import type { Area } from '../../routes/paths';

/** 대시보드 자동 새로 고침 간격(U11, 1분) */
export const DASHBOARD_REFRESH_INTERVAL_MS = 60_000;

/** 영역을 함께 넘기는 조회 인자. 영역은 경로만 고르고 본문에는 넣지 않는다. */
export type DashboardSummaryArgs = DashboardSummaryRequest & { area: Area };
export type DashboardBinHourlyArgs = DashboardBinHourlyRequest & { area: Area };

/**
 * 대시보드 API(S3). 영역(user·admin)에 따라 `/api/v1/dashboard/*` 또는
 * `/api/v1/admin/dashboard/*`를 부른다. 조회 조건은 URL 쿼리가 아니라 POST 본문으로 보낸다(F3).
 * 반영된 현재 결과를 읽으므로 CURRENT_RESULTS_TAG를 달아, 전처리 결과를 반영하면(S7) 다시 받는다.
 */
export const dashboardApi = api.injectEndpoints({
  endpoints: (build) => ({
    dashboardFilters: build.query<DashboardFilters, Area>({
      query: (area) => DASHBOARD_PATHS[area].filters,
      providesTags: [CURRENT_RESULTS_TAG],
    }),
    dashboardSummary: build.query<DashboardSummary, DashboardSummaryArgs>({
      query: ({ area, period_start, zone_id }) => ({
        url: DASHBOARD_PATHS[area].summary,
        method: 'POST',
        body: { period_start, zone_id } satisfies DashboardSummaryRequest,
      }),
      providesTags: [CURRENT_RESULTS_TAG],
    }),
    dashboardBinHourly: build.query<DashboardBinHourly, DashboardBinHourlyArgs>({
      query: ({ area, period_start, bin_id }) => ({
        url: DASHBOARD_PATHS[area].binHourly,
        method: 'POST',
        body: { period_start, bin_id } satisfies DashboardBinHourlyRequest,
      }),
      providesTags: [CURRENT_RESULTS_TAG],
    }),
  }),
});

export const {
  useDashboardFiltersQuery,
  useDashboardSummaryQuery,
  useDashboardBinHourlyQuery,
} = dashboardApi;
