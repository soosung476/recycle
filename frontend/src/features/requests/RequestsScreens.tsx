import { lazy, Suspense } from 'react';
import { ScreenLoading } from '../../components/ScreenLoading';
import { REQUESTS_MESSAGES } from './requestsMessages';

/** 조치 요청 관리 화면은 관리자만 쓰므로 따로 나눠(지연 로딩) 첫 번들을 가볍게 둔다. */
const RequestListPage = lazy(() =>
  import('./RequestListPage').then((module) => ({ default: module.RequestListPage })),
);
const RequestDetailPage = lazy(() =>
  import('./RequestDetailPage').then((module) => ({ default: module.RequestDetailPage })),
);

/** 조치 요청 목록 라우트 화면(`/admin/requests`) */
export function RequestListScreen() {
  return (
    <Suspense
      fallback={<ScreenLoading title={REQUESTS_MESSAGES.listTitle} label={REQUESTS_MESSAGES.listLoading} />}
    >
      <RequestListPage />
    </Suspense>
  );
}

/** 조치 요청 상세 라우트 화면(`/admin/requests/:requestId`) */
export function RequestDetailScreen() {
  return (
    <Suspense
      fallback={<ScreenLoading title={REQUESTS_MESSAGES.detailTitle} label={REQUESTS_MESSAGES.detailLoading} />}
    >
      <RequestDetailPage />
    </Suspense>
  );
}
