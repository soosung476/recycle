"""인증 서비스: 가입, 로그인·잠금, 토큰 발급·회전, 로그아웃, 액세스 토큰 인증, 임시 비밀번호 변경,
만료 토큰 정리.

시각은 모두 호출한 쪽이 넘긴 `now`(KST naive 초 단위, `app.core.clock`)를 쓴다.
응답·로그에는 비밀번호·해시·토큰 값을 넣지 않는다.
"""

import contextlib
import logging
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy.orm import Session

from app.auth import repository
from app.auth.constants import (
    IP_ADDRESS_MAX,
    LOCK_DURATION,
    LOGIN_HISTORY_LOGIN_ID_MAX,
    MAX_FAILED_LOGINS,
    TOKEN_RETENTION,
    LoginPortal,
    LoginResult,
)
from app.auth.models import LoginHistory, RefreshToken, RefreshTokenFamily
from app.auth.tokens import (
    ACCESS_TOKEN_MAX_AGE,
    FAMILY_LIFETIME,
    InvalidAccessTokenError,
    access_token_expiry,
    create_access_token,
    decode_access_token,
    hash_refresh_token,
    kst_from_epoch,
    new_refresh_token,
)
from app.core.db import LOCK_CONFLICT_ATTEMPTS, get_sessionmaker, retry_on_conflict
from app.core.errors import BadRequestError, ErrorCode, ForbiddenError, UnauthorizedError
from app.core.ids import uuid7
from app.core.kst import now_kst
from app.core.security import burn_password_check, hash_password, verify_password
from app.members import repository as members_repository
from app.members import service as members_service
from app.members import validation
from app.members.constants import ADMIN_ROLE_CODES, MemberAction, RegistrationSource, RoleCode
from app.members.models import Member

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class IssuedTokens:
    """쿠키로만 내보낼 토큰과 각 쿠키의 Max-Age(초), 액세스 토큰 만료 시각(JWT `exp`와 같은 초)."""

    access_token: str
    access_max_age: int
    refresh_token: str
    refresh_max_age: int
    access_expires_at: datetime  # KST naive


@dataclass(frozen=True)
class LoginOutcome:
    member: Member
    tokens: IssuedTokens


@dataclass(frozen=True)
class AuthContext:
    """액세스 토큰으로 확인한 현재 회원·토큰 묶음과 그 액세스 토큰의 만료 시각(`exp`, KST)."""

    member: Member
    family_id: uuid.UUID
    access_expires_at: datetime


# ---- 가입 ----


def signup(db: Session, new: members_service.NewMember) -> Member:
    """직접 가입: `USER` 역할·`SELF` 경로·활성 상태(R5)."""
    member = members_service.create_member(
        db,
        new,
        role_code=RoleCode.USER,
        source=RegistrationSource.SELF,
        action=MemberAction.SIGNUP,
        self_actor=True,
    )
    db.commit()
    return member


# ---- 로그인 ----


def portal_allows(portal: LoginPortal, role_code: RoleCode) -> bool:
    is_admin = role_code in ADMIN_ROLE_CODES
    return is_admin if portal == LoginPortal.ADMIN else role_code == RoleCode.USER


def login(
    db: Session,
    *,
    login_id: str,
    password: str,
    portal: LoginPortal,
    ip_address: str | None,
    now: datetime,
) -> LoginOutcome:
    """로그인. 실패는 모두 401 `INVALID_CREDENTIALS`(같은 본문)이다.

    로그인 영역 불일치(관리자 3역할의 사용자 로그인, `USER`의 관리자 로그인)는 비밀번호가 맞아도
    같은 401이며 토큰을 주지 않고 연속 실패 수에 넣지 않는다. 로그인 이력에는 `PORTAL_MISMATCH`로
    남긴다. 같은 아이디의 동시 시도는 회원 행 잠금으로 차례로 처리해 실패 수를 정확히 센다.
    """
    normalized = login_id.strip().lower()  # 이력에 남길 입력 아이디
    # 가입 규칙(ASCII 영문 소문자·숫자 등)에 맞지 않는 아이디는 없는 아이디로 처리한다.
    canonical = validation.canonical_login_id(login_id)
    member = (
        members_repository.get_member_by_login_id(db, canonical, for_update=True)
        if canonical is not None
        else None
    )

    def record(result: LoginResult) -> None:
        repository.add_login_history(
            db,
            LoginHistory(
                login_id=normalized[:LOGIN_HISTORY_LOGIN_ID_MAX],
                member_id=member.id if member is not None else None,
                attempted_at=now,
                ip_address=ip_address[:IP_ADDRESS_MAX] if ip_address else None,
                result=result.value,
            ),
        )

    def fail(result: LoginResult) -> UnauthorizedError:
        record(result)
        db.commit()
        logger.info("로그인 실패: result=%s", result)
        return UnauthorizedError(code=ErrorCode.INVALID_CREDENTIALS)

    if member is None:
        burn_password_check(password)
        raise fail(LoginResult.UNKNOWN_LOGIN_ID)
    if member.is_deleted:
        burn_password_check(password)
        raise fail(LoginResult.DELETED)
    if member.locked_until is not None:
        if member.locked_until > now:
            # 잠금 중에는 맞는 비밀번호도 거부하고 잠금을 늘리지 않는다.
            burn_password_check(password)
            raise fail(LoginResult.LOCKED)
        # 잠금이 풀렸으면 실패 수를 0부터 다시 센다.
        member.locked_until = None
        member.failed_login_count = 0

    valid, updated_hash = verify_password(password, member.password_hash)
    if not valid:
        member.failed_login_count += 1
        if member.failed_login_count >= MAX_FAILED_LOGINS:
            member.locked_until = now + LOCK_DURATION
        raise fail(LoginResult.WRONG_PASSWORD)
    if not member.is_active:
        raise fail(LoginResult.INACTIVE)
    if updated_hash is not None:
        member.password_hash = updated_hash

    if not portal_allows(portal, member.role.role_code):
        # 실패 수를 늘리지 않고(초기화도 하지 않음) 일반 실패와 같은 401을 준다.
        logger.info("로그인 영역 불일치: member_id=%s portal=%s", member.id, portal)
        raise fail(LoginResult.PORTAL_MISMATCH)

    member.failed_login_count = 0
    member.locked_until = None
    tokens = _start_family(db, member, now)
    record(LoginResult.SUCCESS)
    db.commit()
    logger.info("로그인 성공: member_id=%s portal=%s", member.id, portal)
    return LoginOutcome(member=member, tokens=tokens)


# ---- 토큰 발급·회전 ----


def _issue_tokens(
    db: Session, member_id: uuid.UUID, family: RefreshTokenFamily, now: datetime
) -> IssuedTokens:
    refresh_value = new_refresh_token()
    repository.add_token(
        db,
        RefreshToken(
            family_id=family.id,
            token_hash=hash_refresh_token(refresh_value),
            created_at=now,
            expires_at=family.expires_at,
        ),
    )
    access_expires_at = access_token_expiry(now, family.expires_at)
    access_value = create_access_token(
        member_id, family.id, issued_at=now, expires_at=access_expires_at
    )
    remaining = family.remaining_seconds(now)
    return IssuedTokens(
        access_token=access_value,
        access_max_age=min(ACCESS_TOKEN_MAX_AGE, remaining),
        refresh_token=refresh_value,
        refresh_max_age=remaining,
        access_expires_at=access_expires_at,
    )


def _start_family(db: Session, member: Member, now: datetime) -> IssuedTokens:
    family = RefreshTokenFamily(
        id=uuid7(), member_id=member.id, logged_in_at=now, expires_at=now + FAMILY_LIFETIME
    )
    repository.add_family(db, family)
    db.flush()  # ORM 관계가 없으므로 토큰(외래 키)보다 묶음을 먼저 INSERT한다.
    return _issue_tokens(db, member.id, family, now)


REFRESH_ATTEMPTS = LOCK_CONFLICT_ATTEMPTS


def refresh(db: Session, *, refresh_token: str | None, now: datetime) -> IssuedTokens:
    """리프레시 토큰 회전(A7). 실패는 모두 401(호출한 라우터가 쿠키를 지운다).

    - 이미 사용한 토큰이 다시 오면 탈취로 보고 그 묶음 전체를 폐기한다.
    - 같은 토큰(또는 같은 묶음)의 동시 요청은 묶음 행 잠금(SELECT … FOR UPDATE)에서 차례로
      처리된다. 뒤에 온 요청은 앞 요청이 커밋한 뒤 토큰 행을 잠그고 최신 값을 읽으므로 '이미 사용한
      토큰'으로 판정되어 묶음이 폐기된다(`_rotate` 참고).
    - 그래도 잠금 충돌(교착·잠금 대기 초과 등, 로그아웃·정리 작업과의 드문 경합)이 나면 롤백하고
      처음부터 다시 한다(모두 `REFRESH_ATTEMPTS`번). 다시 할 때는 앞 요청이 커밋한 결과를 본다.
    """
    if not refresh_token:
        raise UnauthorizedError()
    token_hash = hash_refresh_token(refresh_token)
    return retry_on_conflict(
        db, lambda: _rotate(db, token_hash, now), label="갱신", attempts=REFRESH_ATTEMPTS
    )


def _rotate(db: Session, token_hash: str, now: datetime) -> IssuedTokens:
    """갱신 한 번(트랜잭션 하나). 잠금 순서는 묶음 행 -> 토큰 행이다.

    토큰 행을 먼저 잠그면 교착이 난다: 앞 요청이 토큰 행 X를 잠근 채 새 토큰을 INSERT할 때,
    고유 인덱스(`token_hash`) 중복 검사가 새 값 바로 다음 키에 공유 next-key 잠금을 요청한다.
    그 다음 키가 X이고 뒤 요청이 X의 잠금을 기다리고 있으면 서로를 기다리게 된다(1213). 묶음
    행에서 먼저 줄을 세우면 앞 요청이 끝날 때까지 X를 기다리는 요청이 없다.

    묶음 ID는 잠그지 않는 조회로 찾은 뒤 그 트랜잭션을 끝낸다. REPEATABLE READ에서 일반 SELECT는
    스냅숏을 만들고, MariaDB(`innodb_snapshot_isolation`)는 스냅숏 뒤에 바뀐 행을 잠글 때 오류를
    내므로, 잠금은 새 트랜잭션의 첫 문장부터 시작한다.
    """

    def reject() -> UnauthorizedError:
        db.rollback()  # 잡은 행 잠금을 바로 푼다
        return UnauthorizedError()

    family_id = repository.get_family_id_by_token_hash(db, token_hash)
    db.rollback()
    if family_id is None:
        raise UnauthorizedError()
    family = repository.get_family(db, family_id, for_update=True)
    if family is None:
        raise reject()
    token = repository.get_token_by_hash_for_update(db, token_hash)
    if token is None or token.family_id != family.id:
        raise reject()
    if token.used_at is not None:
        repository.revoke_families(db, [family.id], now)
        db.commit()
        logger.warning("사용한 리프레시 토큰 재사용: 묶음 폐기 family_id=%s", family.id)
        raise UnauthorizedError()
    if token.revoked_at is not None or token.expires_at <= now or not family.is_usable(now):
        raise reject()
    member = members_repository.get_member(db, family.member_id)
    if member is None or member.is_deleted or not member.is_active:
        raise reject()

    token.used_at = now
    tokens = _issue_tokens(db, member.id, family, now)
    db.commit()
    return tokens


# ---- 로그아웃·묶음 폐기 ----


def logout(
    db: Session, *, refresh_token: str | None, access_token: str | None, now: datetime
) -> None:
    """리프레시 쿠키 또는 액세스 토큰의 `sid`로 찾은 묶음을 폐기한다.

    액세스 토큰은 서명만 확인하고 만료는 보지 않는다(만료 뒤에도 로그아웃할 수 있게). 찾은 묶음이
    없거나 이미 폐기됐어도 성공으로 본다(여러 번 불러도 같음). 다른 묶음(다른 기기)은 건드리지
    않는다.

    동시성: 같은 묶음의 로그아웃·갱신이 겹쳐도 성공하고 묶음 전체(겹친 갱신이 만든 새 토큰 포함)가
    폐기되어야 한다. 묶음 ID를 찾는 일반 조회는 스냅숏을 만들므로 그 트랜잭션을 끝내고(rollback),
    폐기 UPDATE를 새 트랜잭션의 첫 문장으로 실행한다. UPDATE는 앞선 요청의 행 잠금을 기다렸다가
    최신 커밋 값을 대상으로 하므로 MariaDB의 1020 오류(스냅숏 뒤에 바뀐 행)가 나지 않는다. 그래도
    나는 잠금 충돌(교착 등)은 롤백하고 다시 한다.
    """
    family_ids: set[uuid.UUID] = set()
    if refresh_token:
        family_id = repository.get_family_id_by_token_hash(db, hash_refresh_token(refresh_token))
        if family_id is not None:
            family_ids.add(family_id)
    if access_token:
        with contextlib.suppress(InvalidAccessTokenError):
            family_ids.add(decode_access_token(access_token, now=None).family_id)
    db.rollback()  # 조회 트랜잭션(스냅숏)을 끝낸다
    if not family_ids:
        return
    ordered = sorted(family_ids)  # 여러 묶음은 늘 같은 순서로 잠근다

    def revoke() -> None:
        repository.revoke_families(db, ordered, now)
        db.commit()

    retry_on_conflict(db, revoke, label="로그아웃")


def revoke_all_sessions(db: Session, member_id: uuid.UUID, now: datetime) -> int:
    """회원의 모든 토큰 묶음을 폐기한다(계정 비활성화 등에서 사용). 커밋은 호출한 쪽이 한다.

    폐기한 묶음 수를 돌려준다. 매 요청 묶음 상태를 확인하므로 남은 액세스 토큰도 다음 요청부터 401.

    묶음 행을 잠그며 찾으므로(SELECT … FOR UPDATE) 같은 묶음의 갱신·로그아웃과 차례로 처리되고,
    먼저 커밋된 갱신이 만든 새 토큰까지 폐기한다. 잠금 문장은 스냅숏을 만들지 않으므로 호출한 쪽이
    이 함수를 트랜잭션의 첫머리(또는 일반 조회 뒤 rollback한 다음)에서 부르면 잠금 충돌이 나지
    않는다. 이미 일반 조회로 스냅숏을 만든 트랜잭션에서 부르다 잠금 충돌이 나면 `OperationalError`가
    그대로 올라가고, API에서는 409 `CONCURRENT_UPDATE`(다시 시도)로 응답된다.
    """
    family_ids = repository.active_family_ids_for_member(db, member_id, for_update=True)
    repository.revoke_families(db, family_ids, now)
    return len(family_ids)


# ---- 액세스 토큰 인증 ----


def authenticate(db: Session, access_token: str, *, now: datetime) -> AuthContext:
    """서명·만료를 검사하고 매 요청 DB에서 회원(존재·미삭제·활성)과 묶음(미폐기·미만료)을 읽는다.

    캐시하지 않는다(A13·K10). 하나라도 맞지 않으면 401 `UNAUTHORIZED`.
    """
    try:
        claims = decode_access_token(access_token, now=now)
    except InvalidAccessTokenError:
        raise UnauthorizedError() from None
    member = members_repository.get_member(db, claims.member_id)
    if member is None or member.is_deleted or not member.is_active:
        raise UnauthorizedError()
    family = repository.get_family(db, claims.family_id)
    if family is None or family.member_id != member.id or not family.is_usable(now):
        raise UnauthorizedError()
    return AuthContext(
        member=member, family_id=family.id, access_expires_at=kst_from_epoch(claims.expires_at)
    )


# ---- 임시 비밀번호 변경(A15) ----


def change_temporary_password(
    db: Session, context: AuthContext, *, new_password: str, now: datetime
) -> None:
    """새 비밀번호를 저장하고 변경 필요 표시를 지운 뒤 현재 묶음을 폐기한다(다시 로그인).

    변경 필요 표시가 없는 회원은 403 `PASSWORD_CHANGE_NOT_REQUIRED`.
    """
    member = context.member
    if not member.must_change_password:
        raise ForbiddenError(code=ErrorCode.PASSWORD_CHANGE_NOT_REQUIRED)
    same_as_temporary, _ = verify_password(new_password, member.password_hash)
    if same_as_temporary:
        raise BadRequestError("임시 비밀번호와 다른 비밀번호를 입력하세요.", field="new_password")

    member.password_hash = hash_password(new_password)
    member.must_change_password = False
    members_repository.add_history(
        db,
        member_id=member.id,
        actor_member_id=member.id,
        action=MemberAction.CHANGE_TEMPORARY_PASSWORD.value,
        changed_fields=["password"],
    )
    repository.revoke_families(db, [context.family_id], now)
    db.commit()
    logger.info("임시 비밀번호 변경: member_id=%s", member.id)


# ---- 만료 토큰 정리(주기 작업) ----


def purge_stale_tokens(
    db: Session, now: datetime, retention: timedelta = TOKEN_RETENTION
) -> tuple[int, int]:
    """만료·폐기된 지 `retention`이 지난 토큰과 묶음을 지운다(멱등). 커밋하지 않는다."""
    return repository.delete_stale_tokens(db, now - retention)


def cleanup_expired_tokens() -> None:
    """`app.jobs`가 `exclusive_job`으로 등록하는 주기 작업."""
    with get_sessionmaker()() as db:
        tokens, families = purge_stale_tokens(db, now_kst())
        db.commit()
    logger.info("만료 토큰 정리: 토큰 %d개, 묶음 %d개 삭제", tokens, families)
