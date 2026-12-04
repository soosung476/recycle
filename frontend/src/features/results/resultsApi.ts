import { api, CURRENT_RESULTS_TAG } from '../../api/api';
import { ADMIN_RESULT_PATHS } from '../../api/config';
import type {
  ActiveResultsResponse,
  ApiError,
  BinHourlyItem,
  BinLatestItem,
  PageResponse,
  ResultApplyResponse,
  ResultBatchListResponse,
  ResultBatchView,
  ResultRowSearchRequest,
  ResultType,
} from '../../api/types';

export const RESULT_BATCHES_TAG = 'ResultBatches';
export const RESULT_BATCH_TAG = 'ResultBatch';

/** 결과 업로드 인자. 파일은 multipart로만 보내고 스토어에 남기지 않도록 `initiate(arg, { track: false })`로 부른다. */
export interface UploadResultArgs {
  file: File;
  result_type: ResultType;
  /** 앞뒤 공백을 지운 값 */
  pin_name: string;
  /** 없으면 파일의 기간으로 새 묶음을 만든다. */
  batch_id: string | null;
}

/** `Retry-After` 헤더(초). 숫자가 아니면 undefined */
function retryAfterOf(headers: Headers | undefined): number | undefined {
  const value = headers?.get('Retry-After');
  if (!value || !/^\d+$/.test(value.trim())) return undefined;
  return Number(value.trim());
}

/**
 * 전처리 결과 관리 API(S7, `/api/v1/admin/results/*`).
 * - 현재 결과·반영 행 조회는 CURRENT_RESULTS_TAG를 단다(반영하면 대시보드·수거함과 함께 다시 받는다).
 * - 대기 묶음 목록은 RESULT_BATCHES_TAG, 묶음 보기는 RESULT_BATCH_TAG(묶음 ID)를 단다.
 * - 업로드는 multipart(`file`·`result_type`·`pin_name`·`batch_id?`)이고 201 응답(묶음 보기)으로 그 묶음 캐시를 채운다.
 *   429는 `Retry-After`를 오류의 `retry_after`에 담는다.
 * - 반영: 성공(세 결과 모두)하면 현재 결과(대시보드·수거함 포함)와 대기 묶음을 다시 받는다. 400 BATCH_NOT_READY는
 *   그 묶음을, 404 BATCH_NOT_FOUND는 목록과 그 묶음을 다시 받는다.
 */
export const resultsApi = api
  .enhanceEndpoints({ addTagTypes: [RESULT_BATCHES_TAG, RESULT_BATCH_TAG] })
  .injectEndpoints({
    endpoints: (build) => ({
      activeResults: build.query<ActiveResultsResponse, void>({
        query: () => ADMIN_RESULT_PATHS.active,
        providesTags: [CURRENT_RESULTS_TAG],
      }),
      resultBatches: build.query<ResultBatchListResponse, void>({
        query: () => ADMIN_RESULT_PATHS.batches,
        providesTags: [RESULT_BATCHES_TAG],
      }),
      resultBatch: build.query<ResultBatchView, string>({
        query: (batchId) => ADMIN_RESULT_PATHS.batch(batchId),
        providesTags: (_result, _error, batchId) => [{ type: RESULT_BATCH_TAG, id: batchId }],
      }),
      searchBinLatest: build.query<PageResponse<BinLatestItem>, ResultRowSearchRequest>({
        query: (body) => ({ url: ADMIN_RESULT_PATHS.binLatestSearch, method: 'POST', body }),
        providesTags: [CURRENT_RESULTS_TAG],
      }),
      searchBinHourly: build.query<PageResponse<BinHourlyItem>, ResultRowSearchRequest>({
        query: (body) => ({ url: ADMIN_RESULT_PATHS.binHourlySearch, method: 'POST', body }),
        providesTags: [CURRENT_RESULTS_TAG],
      }),
      uploadResult: build.mutation<ResultBatchView, UploadResultArgs>({
        query: ({ file, result_type, pin_name, batch_id }) => {
          const form = new FormData();
          form.append('file', file);
          form.append('result_type', result_type);
          form.append('pin_name', pin_name);
          if (batch_id !== null) form.append('batch_id', batch_id);
          return { url: ADMIN_RESULT_PATHS.uploads, method: 'POST', body: form };
        },
        transformErrorResponse: (error: ApiError, meta) => {
          if (error.status !== 429) return error;
          const retryAfter = retryAfterOf(meta?.response?.headers);
          return retryAfter === undefined ? error : { ...error, retry_after: retryAfter };
        },
        invalidatesTags: (result, error, { batch_id }) => {
          if (result) return [RESULT_BATCHES_TAG];
          return error?.code === 'BATCH_NOT_FOUND' && batch_id ? [RESULT_BATCHES_TAG, { type: RESULT_BATCH_TAG, id: batch_id }] : [];
        },
        onQueryStarted: async (_args, { dispatch, queryFulfilled }) => {
          const result = await queryFulfilled.catch(() => null);
          if (!result) return;
          await dispatch(resultsApi.util.upsertQueryData('resultBatch', result.data.batch_id, result.data));
        },
      }),
      cancelResultBatch: build.mutation<ResultBatchView, string>({
        query: (batchId) => ({ url: ADMIN_RESULT_PATHS.cancel(batchId), method: 'POST' }),
        invalidatesTags: (result, error, batchId) =>
          result || error?.code === 'BATCH_NOT_FOUND' ? [RESULT_BATCHES_TAG, { type: RESULT_BATCH_TAG, id: batchId }] : [],
      }),
      applyResultBatch: build.mutation<ResultApplyResponse, string>({
        query: (batchId) => ({ url: ADMIN_RESULT_PATHS.apply(batchId), method: 'POST' }),
        invalidatesTags: (result, error, batchId) => {
          if (result) return [CURRENT_RESULTS_TAG, RESULT_BATCHES_TAG, { type: RESULT_BATCH_TAG, id: batchId }];
          if (error?.code === 'BATCH_NOT_READY') return [{ type: RESULT_BATCH_TAG, id: batchId }];
          if (error?.code === 'BATCH_NOT_FOUND') return [RESULT_BATCHES_TAG, { type: RESULT_BATCH_TAG, id: batchId }];
          return [];
        },
      }),
    }),
  });

export const {
  useActiveResultsQuery,
  useResultBatchesQuery,
  useResultBatchQuery,
  useSearchBinLatestQuery,
  useSearchBinHourlyQuery,
  useCancelResultBatchMutation,
  useApplyResultBatchMutation,
} = resultsApi;
