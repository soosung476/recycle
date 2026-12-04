import { useId, useMemo, useState } from 'react';
import { DelayedSpinner } from '../../components/DelayedSpinner';
import { ErrorNotice } from '../../components/ErrorNotice';
import { ListPagination } from '../../components/ListPagination';
import { labelOf } from '../account/accountLabels';
import { zoneDisplayNames } from '../dashboard/format';
import { historyActorLabel, historyDetail, MEMBER_HISTORY_PAGE_SIZE } from './memberHistoryFormat';
import { MEMBER_ACTION_LABELS } from './memberLabels';
import { useAdminZonesQuery, useMemberHistoryQuery } from './membersApi';
import { MEMBERS_MESSAGES } from './membersMessages';

const QUERY_OPTIONS = { refetchOnMountOrArgChange: true } as const;

/**
 * 변경 이력(R-11): 최신순 10건씩, 이전·다음으로 넘긴다. 시각·작업·내용·작업자.
 * 이메일·휴대전화·비밀번호 값은 응답에 없고 바뀐 항목 이름만 보인다.
 */
export function MemberHistoryCard({ memberId }: { memberId: string }) {
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const [page, setPage] = useState(1);
  const historyQuery = useMemberHistoryQuery(
    { memberId, page, size: MEMBER_HISTORY_PAGE_SIZE },
    QUERY_OPTIONS,
  );
  const zonesQuery = useAdminZonesQuery();
  const zoneNames = useMemo(() => zoneDisplayNames(zonesQuery.data?.zones ?? []), [zonesQuery.data]);
  const history = historyQuery.currentData ?? (historyQuery.isFetching ? historyQuery.data : undefined);

  let content;
  if (history) {
    content =
      history.items.length === 0 && history.page === 1 ? (
        <p className="dashboard-notice">{MEMBERS_MESSAGES.historyEmpty}</p>
      ) : (
        <>
          <div className="table-scroll">
            <table className="data-table history-table">
              <caption className="visually-hidden">회원 변경 이력</caption>
              <thead>
                <tr>
                  <th scope="col">시각</th>
                  <th scope="col">작업</th>
                  <th scope="col">내용</th>
                  <th scope="col">작업자</th>
                </tr>
              </thead>
              <tbody>
                {history.items.map((item) => (
                  <tr key={item.id}>
                    <td className="time">{item.changed_at}</td>
                    <td>{labelOf(MEMBER_ACTION_LABELS, item.action)}</td>
                    <td className="history-table__detail">{historyDetail(item, zoneNames)}</td>
                    <td>{historyActorLabel(item)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ListPagination
            total={history.total}
            page={history.page}
            pageSize={history.size}
            unit="건"
            navLabel="이력 페이지 이동"
            onPage={setPage}
          />
        </>
      );
  } else if (historyQuery.isError) {
    content = <ErrorNotice onRetry={() => void historyQuery.refetch()} retrying={historyQuery.isFetching} />;
  } else {
    content = <DelayedSpinner label="이력을 불러오는 중입니다" />;
  }

  return (
    <section className="card" aria-labelledby={titleId} aria-busy={historyQuery.isFetching}>
      <h2 id={titleId}>변경 이력</h2>
      {content}
    </section>
  );
}
