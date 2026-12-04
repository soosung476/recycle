import { useId, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toApiError } from '../../api/errors';
import { isAdminRole, type AdminMemberDetail, type Role } from '../../api/types';
import { useAppSelector } from '../../app/hooks';
import { DelayedSpinner } from '../../components/DelayedSpinner';
import { ErrorNotice } from '../../components/ErrorNotice';
import { StatusBadge } from '../../components/StatusBadge';
import { ADMIN_MEMBERS_PATH, ADMIN_PROFILE_PATH } from '../../routes/paths';
import {
  ACCOUNT_STATUS_LABELS,
  ACCOUNT_STATUS_TONES,
  labelOf,
  REGISTERED_VIA_LABELS,
  ROLE_LABELS,
  toneOf,
} from '../account/accountLabels';
import { selectCurrentUser } from '../auth/authSlice';
import { NO_VALUE } from '../dashboard/format';
import { MemberAccountCard, type MemberAccountAbilities } from './MemberAccountCard';
import { useMemberMenuActions, type MemberMenuActions } from './memberAccess';
import { MemberEditCard } from './MemberEditCard';
import { MemberHistoryCard } from './MemberHistoryCard';
import { assignableRoles } from './memberRules';
import { useMemberDetailQuery } from './membersApi';
import { MEMBERS_MESSAGES } from './membersMessages';
import { MEMBER_LIST_RETURN_STATE, memberNoticeState } from './membersSlice';
import { useMemberNotice } from './useMemberNotice';
import { MemberZonesCard } from './MemberZonesCard';

const QUERY_OPTIONS = { refetchOnMountOrArgChange: true } as const;

/** 회원 상세 제목: '표시 이름 (아이디)' */
function memberTitleOf(detail: Pick<AdminMemberDetail, 'display_name' | 'login_id'>): string {
  return `${detail.display_name} (${detail.login_id})`;
}

/** 요청자 실행권과 manageable로 계정 관리 카드에서 보일 조작을 고른다. */
function accountAbilities(
  actions: MemberMenuActions,
  detail: AdminMemberDetail,
  requesterRole: Role | null,
): MemberAccountAbilities {
  const manageable = detail.manageable;
  return {
    status: actions.status && manageable,
    roles: actions.update && manageable && requesterRole ? assignableRoles(requesterRole, detail.role) : [],
    temporaryPassword: actions.update && manageable,
    delete: actions.delete && manageable,
  };
}

function hasAbility(can: MemberAccountAbilities): boolean {
  return can.status || can.roles.length > 0 || can.temporaryPassword || can.delete;
}

/** 제목 아래 배지: 역할·상태·로그인 잠금·임시 비밀번호 변경 필요 */
function MemberBadges({ detail }: { detail: AdminMemberDetail }) {
  return (
    <ul className="member-badges" aria-label="회원 상태">
      <li>
        <span className="role-badge">{labelOf(ROLE_LABELS, detail.role)}</span>
      </li>
      <li>
        <StatusBadge
          tone={toneOf(ACCOUNT_STATUS_TONES, detail.status)}
          label={labelOf(ACCOUNT_STATUS_LABELS, detail.status)}
        />
      </li>
      {detail.locked && (
        <li>
          <StatusBadge tone="warning" label="로그인 잠금" />
        </li>
      )}
      {detail.must_change_password && (
        <li>
          <StatusBadge tone="warning" label="임시 비밀번호 변경 필요" />
        </li>
      )}
    </ul>
  );
}

/** 기본 정보(이메일·휴대전화 전체 값) */
function MemberInfoCard({ detail }: { detail: AdminMemberDetail }) {
  const titleId = useId();
  return (
    <section className="card" aria-labelledby={titleId}>
      <h2 id={titleId}>기본 정보</h2>
      <dl className="definition-grid">
        <dt>아이디</dt>
        <dd>{detail.login_id}</dd>
        <dt>표시 이름</dt>
        <dd>{detail.display_name}</dd>
        <dt>이메일</dt>
        <dd>{detail.email}</dd>
        <dt>휴대전화</dt>
        <dd>{detail.phone ?? NO_VALUE}</dd>
        <dt>역할</dt>
        <dd>{labelOf(ROLE_LABELS, detail.role)}</dd>
        <dt>상태</dt>
        <dd>{labelOf(ACCOUNT_STATUS_LABELS, detail.status)}</dd>
        <dt>등록 경로</dt>
        <dd>{labelOf(REGISTERED_VIA_LABELS, detail.registered_via)}</dd>
        <dt>가입일</dt>
        <dd>{detail.created_at}</dd>
        <dt>최근 변경 시각</dt>
        <dd>{detail.updated_at}</dd>
      </dl>
    </section>
  );
}

/**
 * 회원 상세(S5, `/admin/members/:memberId`). 접근은 회원 관리 메뉴(MenuRoute) 판정을 따른다.
 * 순서: 기본 정보 → 정보 수정 → 계정 관리 → 담당 구역 → 변경 이력. 바꿀 수 없는 회원(manageable=false)은 조회만 보인다.
 * 없는(삭제된) 회원이나 형식이 틀린 ID는 '찾을 수 없음' 안내를 보인다.
 */
export function MemberDetailPage() {
  const { memberId = '' } = useParams();
  const titleId = useId();
  const navigate = useNavigate();
  const currentUser = useAppSelector(selectCurrentUser);
  const actions = useMemberMenuActions();
  // 등록 완료 안내는 이 화면을 열 때 한 번만 보이고, 뒤로·앞으로 가기로 돌아와도 다시 보이지 않는다.
  const [notice] = useMemberNotice();

  const detailQuery = useMemberDetailQuery(memberId, QUERY_OPTIONS);
  const detail = detailQuery.currentData;
  const detailError = detailQuery.error ? toApiError(detailQuery.error) : null;
  // 없거나 삭제된 회원(404)과 형식이 틀린 ID(400 field: member_id)는 같은 '찾을 수 없음' 안내를 보인다.
  const notFound =
    detailError !== null &&
    (detailError.status === 404 || (detailError.status === 400 && detailError.field === 'member_id'));
  const refetchDetail = () => void detailQuery.refetch();

  let title: string = MEMBERS_MESSAGES.detailTitle;
  let badges: ReactNode = null;
  let content: ReactNode;
  if (notFound) {
    content = (
      <div className="dashboard-notice dashboard-notice--block">
        <p className="not-found__message">{MEMBERS_MESSAGES.notFound}</p>
        <p>
          <Link to={ADMIN_MEMBERS_PATH} state={MEMBER_LIST_RETURN_STATE}>
            {MEMBERS_MESSAGES.goToList}
          </Link>
        </p>
      </div>
    );
  } else if (detail) {
    title = memberTitleOf(detail);
    badges = <MemberBadges detail={detail} />;
    const isSelf = currentUser?.id === detail.id;
    const can = accountAbilities(actions, detail, currentUser?.role ?? null);
    const canEdit = actions.update && detail.manageable;
    content = (
      <>
        {detailError && <ErrorNotice onRetry={refetchDetail} retrying={detailQuery.isFetching} />}
        {!detail.manageable && (
          <div className="form-notice member-readonly">
            <p>{MEMBERS_MESSAGES.readOnly}</p>
            {isSelf && (
              <p>
                <Link to={ADMIN_PROFILE_PATH}>{MEMBERS_MESSAGES.myProfileLink}</Link>
              </p>
            )}
          </div>
        )}
        <MemberInfoCard detail={detail} />
        {canEdit && <MemberEditCard key={`edit-${detail.id}`} detail={detail} onStale={refetchDetail} />}
        {hasAbility(can) && (
          <MemberAccountCard
            key={`account-${detail.id}`}
            detail={detail}
            can={can}
            onStale={refetchDetail}
            onDeleted={() =>
              navigate(ADMIN_MEMBERS_PATH, { replace: true, state: memberNoticeState('deleted') })
            }
          />
        )}
        {detail.role === 'user' ? (
          <MemberZonesCard key={`zones-${detail.id}`} memberId={detail.id} canEdit={canEdit} onStale={refetchDetail} />
        ) : (
          isAdminRole(detail.role) && (
            <p className="dashboard-notice member-zones-note">{MEMBERS_MESSAGES.zonesAdminRole}</p>
          )
        )}
        <MemberHistoryCard key={`history-${detail.id}`} memberId={detail.id} />
      </>
    );
  } else if (detailError) {
    content = <ErrorNotice onRetry={refetchDetail} retrying={detailQuery.isFetching} />;
  } else {
    content = <DelayedSpinner label={MEMBERS_MESSAGES.detailLoading} />;
  }

  return (
    <section className="page page--dashboard page--member-detail" aria-labelledby={titleId}>
      <p className="back-link-row">
        <Link to={ADMIN_MEMBERS_PATH} state={MEMBER_LIST_RETURN_STATE} className="back-link">
          <span aria-hidden="true">← </span>
          {MEMBERS_MESSAGES.backToList}
        </Link>
      </p>
      <div className="dashboard-header member-header">
        <h1 id={titleId}>{title}</h1>
        {badges}
      </div>
      {notice === 'created' && detail && (
        <p role="status" className="form-success">
          {MEMBERS_MESSAGES.created}
        </p>
      )}
      {content}
    </section>
  );
}
