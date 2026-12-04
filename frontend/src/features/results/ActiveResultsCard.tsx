import { useId } from 'react';
import type { ActiveResultPeriod } from '../../api/types';
import { DelayedSpinner } from '../../components/DelayedSpinner';
import { ErrorNotice } from '../../components/ErrorNotice';
import { formatCount } from '../dashboard/format';
import { FILE_FORMAT_LABELS, RESULT_TYPE_LABELS, RESULTS_MESSAGES } from './resultLabels';
import { useActiveResultsQuery } from './resultsApi';

function ActivePeriod({ period }: { period: ActiveResultPeriod }) {
  const titleId = useId();
  const range = `${period.period_start} ~ ${period.period_end}`;
  return (
    <article className="result-period" aria-labelledby={titleId}>
      <h3 id={titleId}>{range}</h3>
      <dl className="dashboard-meta">
        <div className="dashboard-meta__item">
          <dt>반영 시각</dt>
          <dd className="time">{period.applied_at}</dd>
        </div>
        <div className="dashboard-meta__item">
          <dt>업로드 시각</dt>
          <dd className="time">{period.uploaded_at}</dd>
        </div>
      </dl>
      <div className="table-scroll">
        <table className="data-table">
          <caption className="visually-hidden">{range} 현재 파일</caption>
          <thead>
            <tr>
              <th scope="col">결과 종류</th>
              <th scope="col">파일명</th>
              <th scope="col">형식</th>
              <th scope="col">출력 Pin</th>
              <th scope="col">업로드 시각</th>
              <th scope="col">행 수</th>
            </tr>
          </thead>
          <tbody>
            {period.files.map((file) => (
              <tr key={file.result_type}>
                <th scope="row">{RESULT_TYPE_LABELS[file.result_type] ?? file.result_type}</th>
                <td>{file.file_name}</td>
                <td>{FILE_FORMAT_LABELS[file.file_format] ?? file.file_format}</td>
                <td>{file.pin_name}</td>
                <td className="time">{file.uploaded_at}</td>
                <td className="num">{formatCount(file.row_count)}행</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </article>
  );
}

/**
 * 현재 결과(R-3): 기간(시작 최신순)마다 반영 시각·업로드 시각과 결과 종류별 현재 파일. 이전 업로드 목록·파일 열기·
 * 다운로드는 없다(명세 7.3 '현재 파일만'). 시각은 서버 KST 문자열을 그대로 보인다.
 */
export function ActiveResultsCard() {
  const titleId = useId();
  const query = useActiveResultsQuery();
  const data = query.currentData ?? (query.isFetching ? query.data : undefined);

  let body;
  if (data) {
    body =
      data.periods.length === 0 ? (
        <p className="dashboard-notice dashboard-notice--block">{RESULTS_MESSAGES.activeEmpty}</p>
      ) : (
        data.periods.map((period) => <ActivePeriod key={period.period_start} period={period} />)
      );
  } else if (query.isError) {
    body = <ErrorNotice onRetry={() => void query.refetch()} retrying={query.isFetching} />;
  } else {
    body = <DelayedSpinner label={RESULTS_MESSAGES.activeLoading} />;
  }

  return (
    <section className="dashboard-card" aria-labelledby={titleId} aria-busy={query.isFetching}>
      <h2 id={titleId}>{RESULTS_MESSAGES.activeTitle}</h2>
      {body}
    </section>
  );
}
