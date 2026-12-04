import { useId } from 'react';
import { ActiveResultsCard } from './ActiveResultsCard';
import { useResultMenuActions } from './resultAccess';
import { RESULTS_MESSAGES } from './resultLabels';
import { ResultRowsCard } from './ResultRowsCard';
import { UploadCard } from './UploadCard';

/**
 * 전처리 결과 관리(S7, `/admin/results`): 현재 결과, 결과 올리기·반영(대기 묶음·검사 결과·반영·취소·오류 행 CSV),
 * 반영된 결과 행. 컨트롤은 내 메뉴의 admin_results actions(apply·download)로 정한다.
 */
export function ResultsPage() {
  const titleId = useId();
  const access = useResultMenuActions();
  return (
    <section className="page page--dashboard page--results" aria-labelledby={titleId}>
      <div className="dashboard-header">
        <h1 id={titleId}>{RESULTS_MESSAGES.title}</h1>
      </div>
      <ActiveResultsCard />
      <UploadCard access={access} />
      <ResultRowsCard />
    </section>
  );
}
