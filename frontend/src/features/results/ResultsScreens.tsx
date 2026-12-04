import { lazy, Suspense } from 'react';
import { ScreenLoading } from '../../components/ScreenLoading';
import { RESULTS_MESSAGES } from './resultLabels';

/** 전처리 결과 관리 화면은 관리자만 쓰므로 따로 나눠(지연 로딩) 첫 번들을 가볍게 둔다. */
const ResultsPage = lazy(() => import('./ResultsPage').then((module) => ({ default: module.ResultsPage })));

/** 전처리 결과 관리 라우트 화면(`/admin/results`). 접근 판정은 MenuRoute(admin_results read)가 한다. */
export function ResultsScreen() {
  return (
    <Suspense fallback={<ScreenLoading title={RESULTS_MESSAGES.title} label={RESULTS_MESSAGES.loading} />}>
      <ResultsPage />
    </Suspense>
  );
}
