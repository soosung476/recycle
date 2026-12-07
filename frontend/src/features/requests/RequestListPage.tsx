import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, NavigationType, useLocation, useNavigationType } from 'react-router';
import { isTransientError, toApiError } from '../../api/errors';
import type {
  AdminInspectionRequestItem,
  AdminInspectionRequestListRequest,
  ApiError,
  MemberRef,
} from '../../api/types';
import { useAppDispatch, useAppSelector } from '../../app/hooks';
import { DelayedSpinner } from '../../components/DelayedSpinner';
import { ErrorNotice } from '../../components/ErrorNotice';
import { ListPagination } from '../../components/ListPagination';
import { isPlainClick } from '../../lib/plainClick';
import { requestDetailPath } from '../../routes/paths';
import { INSPECTION_RESULT_LABELS } from '../bins/binLabels';
import { NO_VALUE, zoneDisplayNames, zoneLabel } from '../dashboard/format';
import { useAdminZonesQuery } from '../members/membersApi';
import { RequestListConditionsCard, type RequestListQuery } from './RequestListConditionsCard';
import { useRequestListQuery } from './requestsApi';
import { REQUESTS_MESSAGES } from './requestsMessages';
import {
  isRequestListReturnState,
  requestListLeftForDetail,
  requestListPageSelected,
  requestListPageSizeSelected,
  requestListQueryApplied,
  requestListRestored,
  selectRequestListConditions,
  selectRequestListRestore,
  type RequestListConditions,
} from './requestsSlice';
import { RequestStatusLabel } from './RequestStatusLabel';

/** 다시 열면(마운트) 같은 조건으로 바로 다시 부른다(상세에서 돌아오거나 상태를 바꾼 뒤 목록 갱신). */
const QUERY_OPTIONS = { refetchOnMountOrArgChange: true } as const;

const COLUMNS = ['요청 시각', '수거함', '구역', '요청자', '상태', '처리 결과', '처리자', '처리 시각'] as const;

/** 목록의 요청자·처리자 칸: 표시 이름 아래에 아이디를 작게 둔다(수거함 칸의 이름·ID와 같은 모양). */
function MemberCell({ member }: { member: MemberRef }) {
  return (
    <>
      <span>{member.display_name}</span> <span className="member-ref__id">({member.login_id})</span>
    </>
  );
}

function errorOf(error: unknown): ApiError | null {
  return error ? toApiError(error) : null;
}

/** 조건으로 고칠 수 있는 오류(400)인지. 네트워크·5xx는 다시 시도 안내로 보인다. */
function isConditionError(error: ApiError | null): boolean {
  return error !== null && !isTransientError(error) && error.status === 400;
}

/** 적용된 조건 → list 본문. 빈 검색어는 null(조건 없음)이다. */
function toListArgs(conditions: RequestListConditions): AdminInspectionRequestListRequest {
  return {
    status: conditions.status,
    keyword: conditions.keyword === '' ? null : conditions.keyword,
    page: conditions.page,
    size: conditions.pageSize,
  };
}

interface RequestTableProps {
  requests: readonly AdminInspectionRequestItem[];
  zoneNames: ReadonlyMap<string, string>;
  /** 일반 클릭으로 상세에 들어갈 때(이동 전). 목록 위치를 기억한다. 새 탭·새 창으로 열면 부르지 않는다. */
  onOpenRequest: (requestId: string) => void;
}

/**
 * 조치 요청 표(R-3). 상태는 글자와 색을 함께 쓰고, 처리 전 값(처리 결과·처리자·처리 시각)은 '—'다.
 * 시각은 서버 값(KST 문자열) 그대로 보인다. 좁은 화면에서는 가로로 스크롤한다.
 */
function RequestTable({ requests, zoneNames, onOpenRequest }: RequestTableProps) {
  return (
    <div className="table-scroll">
      <table className="data-table request-table">
        <caption className="visually-hidden">조치 요청 목록</caption>
        <thead>
          <tr>
            {COLUMNS.map((column) => (
              <th key={column} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {requests.map((request) => (
            <tr key={request.request_id}>
              <td className="time">{request.created_at}</td>
              <th scope="row">
                <Link
                  className="bin-link"
                  to={requestDetailPath(request.request_id)}
                  data-request-id={request.request_id}
                  onClick={(event) => {
                    if (isPlainClick(event)) onOpenRequest(request.request_id);
                  }}
                >
                  <span className="bin-link__name">{request.bin_name}</span>{' '}
                  <span className="bin-link__id">{request.bin_id}</span>
                </Link>
              </th>
              <td className="cell-wrap">{zoneLabel(zoneNames, request)}</td>
              <td>
                <MemberCell member={request.requester} />
              </td>
              <td>
                <RequestStatusLabel status={request.status} />
              </td>
              <td>{request.result ? INSPECTION_RESULT_LABELS[request.result] : NO_VALUE}</td>
              <td>{request.processed_by ? <MemberCell member={request.processed_by} /> : NO_VALUE}</td>
              <td className="time">{request.processed_at ?? NO_VALUE}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * 조치 요청 목록(S9, `/admin/requests`). 순서: 제목 → 조회 조건 → 정렬 설명·표 → 행 수·페이지 이동.
 * 조건은 Redux 상태로 보관하고 URL에 담지 않는다(F3). 상세에서 '목록으로'나 브라우저 뒤로 가기로 돌아오면
 * 같은 조건·쪽으로 다시 부르고 방금 본 요청 링크에 초점을 두며 떠날 때의 세로 스크롤 위치로 되돌린다.
 * 구역 표시는 S4 규칙(이름이 같은 구역은 '이름 · ID')을 전체 구역 목록 기준으로 쓴다.
 */
export function RequestListPage() {
  const dispatch = useAppDispatch();
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const listTitleId = `${idPrefix}-list-title`;
  const listRef = useRef<HTMLElement>(null);
  const conditions = useAppSelector(selectRequestListConditions);
  const restore = useAppSelector(selectRequestListRestore);
  const navigationType = useNavigationType();
  const location = useLocation();

  const listQuery = useRequestListQuery(toListArgs(conditions), QUERY_OPTIONS);
  const zonesQuery = useAdminZonesQuery();
  const list = listQuery.currentData;
  // 쪽·행 수를 바꿔 새 조건을 불러오는 동안에는 직전 표를 그대로 두어(aria-busy) 누른 버튼의 초점을 잃지 않게 한다.
  const shownList = list ?? (listQuery.isFetching ? listQuery.data : undefined);
  const listError = errorOf(listQuery.error);
  const zoneItems = zonesQuery.data?.zones;
  const zoneNames = useMemo(() => zoneDisplayNames(zoneItems ?? []), [zoneItems]);
  // 구역 목록을 받기 전에는 표를 그리지 않는다(구역 표시가 바뀌며 깜빡이지 않게). 실패하면 '이름 · ID'로 보인다.
  const zonesSettled = zonesQuery.isSuccess || zonesQuery.isError;

  // 상세에서 '목록으로'나 브라우저 뒤로 가기로 돌아왔을 때만 위치를 되돌린다. 이 화면을 열 때(마운트)의 복원 정보만 쓴다.
  // 메뉴 등 다른 길로 열었으면 되돌리지 않고 남은 복원 정보를 버린다.
  const [entry] = useState(() => {
    const returning = navigationType === NavigationType.Pop || isRequestListReturnState(location.state);
    return { restore: returning ? restore : null, discard: !returning && restore !== null };
  });
  useEffect(() => {
    if (entry.discard) dispatch(requestListRestored());
  }, [dispatch, entry]);
  const restoredRef = useRef(false);
  const tableShown = list !== undefined && zonesSettled;
  useEffect(() => {
    const target = entry.restore;
    if (!target || restoredRef.current || !tableShown) return;
    restoredRef.current = true;
    const links = listRef.current?.querySelectorAll<HTMLAnchorElement>('a[data-request-id]') ?? [];
    const link = Array.from(links).find((element) => element.dataset.requestId === target.requestId);
    link?.focus({ preventScroll: true });
    window.scrollTo(0, target.scrollY);
    dispatch(requestListRestored());
  }, [dispatch, entry, tableShown]);

  function applyQuery(query: RequestListQuery) {
    const unchanged =
      query.status === conditions.status && query.keyword === conditions.keyword && conditions.page === 1;
    if (unchanged) {
      // 같은 조건으로 다시 조회하면 지금 값을 다시 부른다.
      void listQuery.refetch();
      return;
    }
    dispatch(requestListQueryApplied(query));
  }

  function openRequest(requestId: string) {
    dispatch(requestListLeftForDetail({ requestId, scrollY: window.scrollY }));
  }

  let dataArea: ReactNode;
  if (shownList && zonesSettled) {
    dataArea = (
      <>
        <p className="table-note request-sort-note">{REQUESTS_MESSAGES.sortNote}</p>
        {shownList.items.length === 0 ? (
          <p className="dashboard-notice dashboard-notice--block">{REQUESTS_MESSAGES.emptyList}</p>
        ) : (
          <RequestTable requests={shownList.items} zoneNames={zoneNames} onOpenRequest={openRequest} />
        )}
        <ListPagination
          total={shownList.total}
          page={shownList.page}
          pageSize={shownList.size}
          unit="건"
          selectedPageSize={conditions.pageSize}
          onPage={(page) => dispatch(requestListPageSelected(page))}
          onPageSize={(pageSize) => dispatch(requestListPageSizeSelected(pageSize))}
        />
      </>
    );
  } else if (isConditionError(listError)) {
    dataArea = <p className="dashboard-notice">{REQUESTS_MESSAGES.checkConditions}</p>;
  } else if (listError) {
    dataArea = <ErrorNotice onRetry={() => void listQuery.refetch()} retrying={listQuery.isFetching} />;
  } else {
    dataArea = <DelayedSpinner label={REQUESTS_MESSAGES.listLoading} />;
  }

  return (
    <section className="page page--dashboard page--requests" aria-labelledby={titleId}>
      <div className="dashboard-header">
        <h1 id={titleId}>{REQUESTS_MESSAGES.listTitle}</h1>
      </div>
      <RequestListConditionsCard
        conditions={conditions}
        serverError={isConditionError(listError) ? listError : null}
        onApply={applyQuery}
      />
      <section
        className="dashboard-card request-list"
        aria-labelledby={listTitleId}
        aria-busy={listQuery.isFetching || !zonesSettled}
        ref={listRef}
      >
        <h2 id={listTitleId} className="visually-hidden">
          조치 요청 목록
        </h2>
        {dataArea}
      </section>
    </section>
  );
}
