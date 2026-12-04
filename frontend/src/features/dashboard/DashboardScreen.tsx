import { lazy, Suspense, useId } from 'react';
import { DelayedSpinner } from '../../components/DelayedSpinner';
import type { Area } from '../../routes/paths';
import { DASHBOARD_MESSAGES } from './dashboardMessages';

/** 차트 라이브러리를 포함한 대시보드 화면은 따로 나눠(지연 로딩) 첫 번들을 가볍게 둔다(R-15). */
const DashboardPage = lazy(() =>
  import('./DashboardPage').then((module) => ({ default: module.DashboardPage })),
);

/** 대시보드 코드를 받는 동안: 제목은 바로 보이고, 오래 걸리면 스피너를 보인다. */
function DashboardLoading() {
  const titleId = useId();
  return (
    <section className="page page--dashboard" aria-labelledby={titleId}>
      <div className="dashboard-header">
        <h1 id={titleId}>대시보드</h1>
      </div>
      <DelayedSpinner label={DASHBOARD_MESSAGES.loading} handOff />
    </section>
  );
}

/** 대시보드 라우트 화면. 관리자(`/admin/dashboard`)와 사용자(`/dashboard`)가 영역만 바꿔 쓴다. */
export function DashboardScreen({ area }: { area: Area }) {
  return (
    <Suspense fallback={<DashboardLoading />}>
      <DashboardPage area={area} />
    </Suspense>
  );
}
