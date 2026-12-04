import { api } from '../../api/api';
import { ADMIN_RAW_DATA_PATHS } from '../../api/config';
import type {
  PageResponse,
  RawBinItem,
  RawBinSearchRequest,
  RawCollectionItem,
  RawCollectionSearchRequest,
  RawDataFilesResponse,
  RawMeasurementItem,
  RawMeasurementSearchRequest,
} from '../../api/types';

/**
 * 별도 데이터 관리 API(S8, `/api/v1/admin/raw-data/*`). 조회만 있다(원본 적재는 콘솔 명령).
 * 검색 조건은 POST 본문으로 보내고 목록은 `{items, total, page, size}`이다.
 */
export const rawDataApi = api.injectEndpoints({
  endpoints: (build) => ({
    rawDataFiles: build.query<RawDataFilesResponse, void>({
      query: () => ADMIN_RAW_DATA_PATHS.files,
    }),
    searchRawBins: build.query<PageResponse<RawBinItem>, RawBinSearchRequest>({
      query: (body) => ({ url: ADMIN_RAW_DATA_PATHS.binsSearch, method: 'POST', body }),
    }),
    searchRawMeasurements: build.query<PageResponse<RawMeasurementItem>, RawMeasurementSearchRequest>({
      query: (body) => ({ url: ADMIN_RAW_DATA_PATHS.measurementsSearch, method: 'POST', body }),
    }),
    searchRawCollections: build.query<PageResponse<RawCollectionItem>, RawCollectionSearchRequest>({
      query: (body) => ({ url: ADMIN_RAW_DATA_PATHS.collectionsSearch, method: 'POST', body }),
    }),
  }),
});

export const {
  useRawDataFilesQuery,
  useSearchRawBinsQuery,
  useSearchRawMeasurementsQuery,
  useSearchRawCollectionsQuery,
} = rawDataApi;
