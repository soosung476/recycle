import { useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Link, NavigationType, useLocation, useNavigationType } from 'react-router';
import { isTransientError, toApiError } from '../../api/errors';
import type { AdminMemberItem, AdminMemberSearchRequest, ApiError } from '../../api/types';
import { useAppDispatch, useAppSelector } from '../../app/hooks';
import { DelayedSpinner } from '../../components/DelayedSpinner';
import { ErrorNotice } from '../../components/ErrorNotice';
import { ListPagination } from '../../components/ListPagination';
import { StatusBadge } from '../../components/StatusBadge';
import { lastPageOf } from '../../lib/pagination';
import { ADMIN_MEMBER_NEW_PATH, memberDetailPath } from '../../routes/paths';
import {
  ACCOUNT_STATUS_LABELS,
  ACCOUNT_STATUS_TONES,
  labelOf,
  REGISTERED_VIA_LABELS,
  ROLE_LABELS,
  toneOf,
} from '../account/accountLabels';
import { NO_VALUE } from '../dashboard/format';
import { useMemberMenuActions } from './memberAccess';
import { MemberListConditionsCard, type MemberListQuery } from './MemberListConditionsCard';
import { useSearchMembersQuery } from './membersApi';
import { MEMBERS_MESSAGES } from './membersMessages';
import {
  isMemberListReturnState,
  memberListLeftForDetail,
  memberListPageSelected,
  memberListPageSizeSelected,
  memberListQueryApplied,
  memberListRestored,
  memberNoticeOf,
  selectMemberListConditions,
  selectMemberListRestore,
  type MemberListConditions,
} from './membersSlice';

/** 다시 열면(마운트) 같은 조건으로 바로 다시 부른다(상세에서 돌아오거나 삭제한 뒤 목록 갱신). */
const QUERY_OPTIONS = { refetchOnMountOrArgChange: true } as const;

const COLUMNS = ['아이디', '표시 이름', '이메일', '휴대전화', '역할', '상태', '등록 경로', '가입일'] as const;

function errorOf(error: unknown): ApiError | null {
  return error ? toApiError(error) : null;
}

/** 입력란·조건으로 고칠 수 있는 오류(400)인지. 네트워크·5xx는 다시 시도 안내로 보인다. */
function isConditionError(error: ApiError | null): boolean {
  return error !== null && !isTransientError(error) && error.status === 400;
}

/** 적용된 조건 → search 본문. 빈 검색어는 null(조건 없음)이다. */
function toSearchArgs(conditions: MemberListConditions): AdminMemberSearchRequest {
  return {
    keyword: conditions.keyword === '' ? null : conditions.keyword,
    role: conditions.role,
    status: conditions.status,
    page: conditions.page,
    size: conditions.pageSize,
  };
}

/** 새 탭·새 창으로 여는 클릭(Ctrl·Cmd·Shift·Alt·가운데 버튼)이 아닌 일반 클릭인지 */
function isPlainClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

interface MemberTableProps {
  members: readonly AdminMemberItem[];
  /** 일반 클릭으로 상세에 들어갈 때(이동 전). 목록 위치를 기억한다. */
  onOpenMember: (memberId: string) => void;
}

/**
 * 회원 표(R-3 ②). 이메일·휴대전화는 서버가 가린 값을 그대로 보이고, 상태는 글자와 색을 함께 쓴다.
 * 좁은 화면에서는 가로로 스크롤한다.
 */
function MemberTable({ members, onOpenMember }: MemberTableProps) {
  return (
    <div className="table-scroll">
      <table className="data-table member-table">
        <caption className="visually-hidden">회원 목록</caption>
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
          {members.map((member) => (
            <tr key={member.id}>
              <th scope="row">
                <Link
                  className="member-link"
                  to={memberDetailPath(member.id)}
                  data-member-id={member.id}
                  onClick={(event) => {
                    if (isPlainClick(event)) onOpenMember(member.id);
                  }}
                >
                  {member.login_id}
                </Link>
              </th>
              <td>{member.display_name}</td>
              <td>{member.email}</td>
              <td>{member.phone ?? NO_VALUE}</td>
              <td>{labelOf(ROLE_LABELS, member.role)}</td>
              <td>
                <StatusBadge
                  tone={toneOf(ACCOUNT_STATUS_TONES, member.status)}
                  label={labelOf(ACCOUNT_STATUS_LABELS, member.status)}
                />
              </td>
              <td>{labelOf(REGISTERED_VIA_LABELS, member.registered_via)}</td>
              <td className="time">{member.created_at}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * 회원 목록(S5, `/admin/members`). 순서: 제목·'회원 등록' → 조회 조건 → 표 → 행 수·페이지 이동.
 * 조건은 Redux 상태로 보관하고 URL에 담지 않는다(F3). 상세에서 '회원 목록으로'나 브라우저 뒤로 가기로 돌아오면
 * 같은 조건으로 다시 부르고 방금 본 회원 링크에 초점을 두며 떠날 때의 세로 스크롤 위치로 되돌린다.
 */
export function MemberListPage() {
  const dispatch = useAppDispatch();
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const listTitleId = `${idPrefix}-list-title`;
  const listRef = useRef<HTMLElement>(null);
  const conditions = useAppSelector(selectMemberListConditions);
  const restore = useAppSelector(selectMemberListRestore);
  const actions = useMemberMenuActions();
  const navigationType = useNavigationType();
  const location = useLocation();
  const [notice, setNotice] = useState(() => memberNoticeOf(location.state));

  const listQuery = useSearchMembersQuery(toSearchArgs(conditions), QUERY_OPTIONS);
  const list = listQuery.currentData;
  // 쪽·행 수를 바꿔 새 조건을 불러오는 동안에는 직전 표를 그대로 두어(aria-busy) 누른 버튼의 초점을 잃지 않게 한다.
  const shownList = list ?? (listQuery.isFetching ? listQuery.data : undefined);
  const listError = errorOf(listQuery.error);

  // 빈 쪽 보정: 마지막 쪽의 회원을 삭제하는 등으로 지금 쪽이 비었으면 마지막 쪽으로 다시 부른다(서버는 쪽을 보정하지 않는다).
  useEffect(() => {
    if (!list || list.items.length > 0 || list.page <= 1) return;
    const lastPage = lastPageOf(list.total, list.size);
    if (lastPage < list.page) dispatch(memberListPageSelected(lastPage));
  }, [dispatch, list]);

  // 상세에서 '회원 목록으로'나 브라우저 뒤로 가기로 돌아왔을 때만 위치를 되돌린다. 이 화면을 열 때(마운트)의 복원 정보만 쓴다.
  // 메뉴 등 다른 길로 열었으면 되돌리지 않고 남은 복원 정보를 버린다.
  const [entry] = useState(() => {
    const returning =
      navigationType === NavigationType.Pop || isMemberListReturnState(location.state);
    return { restore: returning ? restore : null, discard: !returning && restore !== null };
  });
  useEffect(() => {
    if (entry.discard) dispatch(memberListRestored());
  }, [dispatch, entry]);
  const restoredRef = useRef(false);
  useEffect(() => {
    const target = entry.restore;
    if (!target || restoredRef.current || !list) return;
    restoredRef.current = true;
    const links = listRef.current?.querySelectorAll<HTMLAnchorElement>('a[data-member-id]') ?? [];
    const link = Array.from(links).find((element) => element.dataset.memberId === target.memberId);
    link?.focus({ preventScroll: true });
    window.scrollTo(0, target.scrollY);
    dispatch(memberListRestored());
  }, [dispatch, entry, list]);

  function applyQuery(query: MemberListQuery) {
    setNotice(null);
    const unchanged =
      query.keyword === conditions.keyword &&
      query.role === conditions.role &&
      query.status === conditions.status &&
      conditions.page === 1;
    if (unchanged) {
      // 같은 조건으로 다시 조회하면 지금 값을 다시 부른다.
      void listQuery.refetch();
      return;
    }
    dispatch(memberListQueryApplied(query));
  }

  function openMember(memberId: string) {
    dispatch(memberListLeftForDetail({ memberId, scrollY: window.scrollY }));
  }

  let dataArea: ReactNode;
  // 빈 쪽을 보정하는 동안(지금 쪽이 비었고 1쪽이 아님)에는 표 대신 불러오는 중으로 둔다.
  const correcting = shownList !== undefined && shownList.items.length === 0 && shownList.page > 1;
  if (shownList && !correcting) {
    dataArea = (
      <>
        {shownList.items.length === 0 ? (
          <p className="dashboard-notice dashboard-notice--block">{MEMBERS_MESSAGES.emptyList}</p>
        ) : (
          <>
            <MemberTable members={shownList.items} onOpenMember={openMember} />
            <p className="table-note">{MEMBERS_MESSAGES.maskedNote}</p>
          </>
        )}
        <ListPagination
          total={shownList.total}
          page={shownList.page}
          pageSize={shownList.size}
          unit="명"
          selectedPageSize={conditions.pageSize}
          onPage={(page) => {
            setNotice(null);
            dispatch(memberListPageSelected(page));
          }}
          onPageSize={(pageSize) => {
            setNotice(null);
            dispatch(memberListPageSizeSelected(pageSize));
          }}
        />
      </>
    );
  } else if (isConditionError(listError)) {
    dataArea = <p className="dashboard-notice">{MEMBERS_MESSAGES.checkConditions}</p>;
  } else if (listError) {
    dataArea = <ErrorNotice onRetry={() => void listQuery.refetch()} retrying={listQuery.isFetching} />;
  } else {
    dataArea = <DelayedSpinner label={MEMBERS_MESSAGES.listLoading} />;
  }

  return (
    <section className="page page--dashboard page--members" aria-labelledby={titleId}>
      <div className="dashboard-header">
        <h1 id={titleId}>{MEMBERS_MESSAGES.listTitle}</h1>
        {actions.create && (
          <Link className="button" to={ADMIN_MEMBER_NEW_PATH}>
            {MEMBERS_MESSAGES.createButton}
          </Link>
        )}
      </div>
      {notice === 'deleted' && (
        <p role="status" className="form-success">
          {MEMBERS_MESSAGES.deleted}
        </p>
      )}
      <MemberListConditionsCard
        conditions={conditions}
        serverError={isConditionError(listError) ? listError : null}
        onApply={applyQuery}
      />
      <section
        className="dashboard-card member-list"
        aria-labelledby={listTitleId}
        aria-busy={listQuery.isFetching}
        ref={listRef}
      >
        <h2 id={listTitleId} className="visually-hidden">
          회원 목록
        </h2>
        {dataArea}
      </section>
    </section>
  );
}
