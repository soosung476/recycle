import { lazy, Suspense, useId } from 'react';
import { DelayedSpinner } from '../../components/DelayedSpinner';
import type { Area } from '../../routes/paths';
import { BINS_MESSAGES } from './binsMessages';

/** 목록·상세 화면은 따로 나눠(지연 로딩) 첫 번들을 가볍게 둔다. 상세는 차트 라이브러리를 대시보드와 함께 쓴다. */
const BinListPage = lazy(() =>
  import('./BinListPage').then((module) => ({ default: module.BinListPage })),
);
const BinDetailPage = lazy(() =>
  import('./BinDetailPage').then((module) => ({ default: module.BinDetailPage })),
);

/** 화면 코드를 받는 동안: 제목은 바로 보이고, 오래 걸리면 스피너를 보인다. */
function ScreenLoading({ title, label }: { title: string; label: string }) {
  const titleId = useId();
  return (
    <section className="page page--dashboard" aria-labelledby={titleId}>
      <div className="dashboard-header">
        <h1 id={titleId}>{title}</h1>
      </div>
      <DelayedSpinner label={label} />
    </section>
  );
}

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
