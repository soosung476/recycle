import { api, CURRENT_RESULTS_TAG } from '../../api/api';
import { BIN_PATHS, INSPECTION_REQUESTS_PATH } from '../../api/config';
import type {
  BinDetail,
  BinDetailRequest,
  BinFilters,
  BinListRequest,
  BinListResponse,
  CreateInspectionRequest,
  InspectionRequest,
} from '../../api/types';
import type { Area } from '../../routes/paths';

/** 영역을 함께 넘기는 조회 인자. 영역은 경로만 고르고 본문에는 넣지 않는다. */
export type BinListArgs = BinListRequest & { area: Area };
export type BinDetailArgs = BinDetailRequest & { area: Area };

const BIN_LIST_TAG = 'BinList';
const BIN_DETAIL_TAG = 'BinDetail';

/**
 * 수거함 API(S4). 영역(user·admin)에 따라 `/api/v1/bins/*` 또는 `/api/v1/admin/bins/*`를 부른다.
 * 조회 조건은 URL 쿼리가 아니라 POST 본문으로 보낸다(F3). 점검 요청 등록은 사용자 영역에만 있다.
 * 등록에 성공하면 목록·상세 캐시를 무효화해 '처리 중' 표시와 내 요청 목록을 다시 받는다.
 * 반영된 현재 결과를 읽으므로 CURRENT_RESULTS_TAG를 달아, 전처리 결과를 반영하면(S7) 다시 받는다.
 */
export const binsApi = api
  .enhanceEndpoints({ addTagTypes: [BIN_LIST_TAG, BIN_DETAIL_TAG] })
  .injectEndpoints({
    endpoints: (build) => ({
      binFilters: build.query<BinFilters, Area>({
        query: (area) => BIN_PATHS[area].filters,
        providesTags: [CURRENT_RESULTS_TAG],
      }),
      binList: build.query<BinListResponse, BinListArgs>({
        query: ({ area, ...body }) => ({
          url: BIN_PATHS[area].list,
          method: 'POST',
          body: body satisfies BinListRequest,
        }),
        providesTags: [BIN_LIST_TAG, CURRENT_RESULTS_TAG],
      }),
      binDetail: build.query<BinDetail, BinDetailArgs>({
        query: ({ area, period_start, bin_id }) => ({
          url: BIN_PATHS[area].detail,
          method: 'POST',
          body: { period_start, bin_id } satisfies BinDetailRequest,
        }),
        providesTags: [BIN_DETAIL_TAG, CURRENT_RESULTS_TAG],
      }),
      createInspectionRequest: build.mutation<InspectionRequest, CreateInspectionRequest>({
        query: (body) => ({ url: INSPECTION_REQUESTS_PATH, method: 'POST', body }),
        invalidatesTags: (result) => (result ? [BIN_LIST_TAG, BIN_DETAIL_TAG] : []),
      }),
    }),
  });

export const {
  useBinFiltersQuery,
  useBinListQuery,
  useBinDetailQuery,
  useCreateInspectionRequestMutation,
} = binsApi;
