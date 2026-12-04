import { lazy, Suspense } from 'react';
import { ScreenLoading } from '../../components/ScreenLoading';
import type { Area } from '../../routes/paths';
import { BINS_MESSAGES } from './binsMessages';

/** 목록·상세 화면은 따로 나눠(지연 로딩) 첫 번들을 가볍게 둔다. 상세는 차트 라이브러리를 대시보드와 함께 쓴다. */
const BinListPage = lazy(() =>
  import('./BinListPage').then((module) => ({ default: module.BinListPage })),
);
const BinDetailPage = lazy(() =>
  import('./BinDetailPage').then((module) => ({ default: module.BinDetailPage })),
);

/** 수거함 목록 라우트 화면. 사용자(`/bins`)와 관리자(`/admin/bins`)가 영역만 바꿔 쓴다. */
export function BinListScreen({ area }: { area: Area }) {
  return (
    <Suspense
      fallback={<ScreenLoading title={BINS_MESSAGES.listTitle} label={BINS_MESSAGES.listLoading} />}
    >
      <BinListPage area={area} />
    </Suspense>
  );
}

/** 수거함 상세 라우트 화면(`/bins/:binId`, `/admin/bins/:binId`) */
export function BinDetailScreen({ area }: { area: Area }) {
  return (
    <Suspense
      fallback={<ScreenLoading title={BINS_MESSAGES.detailTitle} label={BINS_MESSAGES.detailLoading} />}
    >
      <BinDetailPage area={area} />
    </Suspense>
  );
}
