import { api } from '../../api/api';
import { ADMIN_REQUEST_PATHS } from '../../api/config';
import type {
  AdminInspectionRequestDetail,
  AdminInspectionRequestItem,
  AdminInspectionRequestListRequest,
  AdminInspectionStatusChange,
  PageResponse,
} from '../../api/types';

const REQUEST_LIST_TAG = 'RequestList';
const REQUEST_DETAIL_TAG = 'RequestDetail';

/** 상태 변경 인자: 요청 ID + 본문 */
export interface RequestStatusChangeArgs {
  requestId: string;
  body: AdminInspectionStatusChange;
}

/**
 * 관리자 조치 요청 관리 API(S9). 조회 조건은 URL 쿼리가 아니라 POST 본문으로 보낸다(F3).
 * 상태 변경은 200 응답(바뀐 직후의 상세)으로 상세 캐시를 바꾸고(다시 부르지 않는다) 목록 캐시를 무효화한다.
 * 실패는 화면이 다룬다.
 */
export const requestsApi = api
  .enhanceEndpoints({ addTagTypes: [REQUEST_LIST_TAG, REQUEST_DETAIL_TAG] })
  .injectEndpoints({
    endpoints: (build) => ({
      requestList: build.query<PageResponse<AdminInspectionRequestItem>, AdminInspectionRequestListRequest>({
        query: (body) => ({ url: ADMIN_REQUEST_PATHS.list, method: 'POST', body }),
        providesTags: [REQUEST_LIST_TAG],
      }),
      requestDetail: build.query<AdminInspectionRequestDetail, string>({
        query: (requestId) => ADMIN_REQUEST_PATHS.detail(requestId),
        providesTags: (_result, _error, requestId) => [{ type: REQUEST_DETAIL_TAG, id: requestId }],
      }),
      changeRequestStatus: build.mutation<AdminInspectionRequestDetail, RequestStatusChangeArgs>({
        query: ({ requestId, body }) => ({ url: ADMIN_REQUEST_PATHS.status(requestId), method: 'PUT', body }),
        invalidatesTags: (result) => (result ? [REQUEST_LIST_TAG] : []),
        onQueryStarted: async ({ requestId }, { dispatch, queryFulfilled }) => {
          const result = await queryFulfilled.catch(() => null);
          if (result) {
            dispatch(requestsApi.util.updateQueryData('requestDetail', requestId, () => result.data));
          }
        },
      }),
    }),
  });

export const { useRequestListQuery, useRequestDetailQuery, useChangeRequestStatusMutation } = requestsApi;
