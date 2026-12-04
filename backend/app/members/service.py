"""회원 서비스: 역할 시드, 회원 생성(가입·최고관리자·관리자 등록 공통), 관리자 정보 수정(내 정보
수정과 같은 규칙), 아이디·이메일 중복 처리.

중복은 먼저 조회로 확인하고(친절한 409), 동시 요청이 그 사이를 지나가도 DB 고유 제약 위반
(`IntegrityError`)을 같은 409로 바꾼다. 커밋은 호출한 서비스가 한다.
"""

import logging
import uuid
from dataclasses import dataclass

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, ErrorCode
from app.core.security import decrypt_pii, email_hmac, encrypt_pii, hash_password
from app.members import repository
from app.members.constants import ROLE_SPECS, MemberAction, RegistrationSource, RoleCode
from app.members.models import Member, Role

logger = logging.getLogger(__name__)

LOGIN_ID_CONSTRAINT = "uq_member_login_id"
EMAIL_HASH_CONSTRAINT = "uq_member_email_hash"


@dataclass(frozen=True)
class RoleSeedResult:
    added: int
    updated: int
    total: int


def seed_roles(db: Session) -> RoleSeedResult:
    """역할 4개를 넣거나 이름·등급을 맞춘다(여러 번 실행해도 결과가 같음). 커밋하지 않는다."""
    added = updated = 0
    for spec in ROLE_SPECS:
        role = repository.get_role(db, spec.code)
        if role is None:
            repository.add_role(db, Role(code=spec.code.value, name=spec.name, level=spec.level))
            added += 1
        elif (role.name, role.level) != (spec.name, spec.level):
            role.name, role.level = spec.name, spec.level
            updated += 1
    db.flush()
    return RoleSeedResult(added=added, updated=updated, total=len(repository.list_roles(db)))


@dataclass(frozen=True)
class NewMember:
    """검증·정규화를 마친 가입 값(`app.members.validation`)."""

    login_id: str
    display_name: str
    email: str
    phone: str | None
    password: str


def duplicate_login_id_error() -> ConflictError:
    return ConflictError(code=ErrorCode.DUPLICATE_LOGIN_ID, field="login_id")


def duplicate_email_error() -> ConflictError:
    return ConflictError(code=ErrorCode.DUPLICATE_EMAIL, field="email")


def conflict_from_integrity_error(exc: IntegrityError) -> ConflictError | None:
    """고유 제약 위반을 409로 바꾼다. 다른 제약 위반이면 None(메시지는 로그에 남기지 않음)."""
    detail = str(exc.orig)
    if LOGIN_ID_CONSTRAINT in detail:
        return duplicate_login_id_error()
    if EMAIL_HASH_CONSTRAINT in detail:
        return duplicate_email_error()
    return None


def flush_or_conflict(db: Session) -> None:
    """flush하고, 아이디·이메일 고유 제약 위반이면 롤백한 뒤 409를 던진다."""
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        conflict = conflict_from_integrity_error(exc)
        if conflict is None:
            raise
        raise conflict from None


def create_member(
    db: Session,
    new: NewMember,
    *,
    role_code: RoleCode,
    source: RegistrationSource,
    action: MemberAction,
    self_actor: bool,
    actor_member_id: uuid.UUID | None = None,
    must_change_password: bool = False,
) -> Member:
    """회원을 만들고 이력을 남긴다(커밋하지 않음). 아이디·이메일 중복은 409.

    이력의 작업자: `self_actor`이면 만든 회원 본인(가입), 아니면 `actor_member_id`(관리자 등록은
    요청한 관리자, 콘솔 시드 명령은 None).
    """
    if repository.login_id_exists(db, new.login_id):
        raise duplicate_login_id_error()
    email_hash = email_hmac(new.email)
    if repository.email_hash_exists(db, email_hash):
        raise duplicate_email_error()
    role = repository.get_role(db, role_code)
    if role is None:
        raise RuntimeError("역할이 없습니다. 먼저 `uv run python -m app.cli seed`를 실행하세요.")

    member = Member(
        login_id=new.login_id,
        display_name=new.display_name,
        email_encrypted=encrypt_pii(new.email),
        email_hash=email_hash,
        phone_encrypted=encrypt_pii(new.phone) if new.phone else None,
        password_hash=hash_password(new.password),
        role=role,
        is_active=True,
        registration_source=source.value,
        must_change_password=must_change_password,
        failed_login_count=0,
    )
    repository.add_member(db, member)
    flush_or_conflict(db)
    repository.add_history(
        db,
        member_id=member.id,
        actor_member_id=member.id if self_actor else actor_member_id,
        action=action.value,
    )
    db.flush()
    logger.info("회원 생성: member_id=%s role=%s action=%s", member.id, role_code, action)
    return member


@dataclass(frozen=True)
class ProfileUpdate:
    """검증·정규화를 마친 정보 수정 값. None인 표시 이름·이메일은 바꾸지 않는다.

    휴대전화는 `phone_sent`일 때만 바꾸고, 그때 `phone`이 None이면 지운다.
    """

    display_name: str | None
    email: str | None
    phone: str | None
    phone_sent: bool


def apply_profile_update(db: Session, member: Member, update: ProfileUpdate) -> list[str]:
    """표시 이름·이메일·휴대전화를 바꾸고 실제로 바뀐 항목 이름을 돌려준다(커밋·이력 없음).

    모든 검사를 마친 뒤에 값을 바꾸므로, 실패하면 기존 정보가 그대로다. 다른 회원이 쓰는
    이메일(본인 기존 주소 제외)은 409 `DUPLICATE_EMAIL`이고, 동시 수정으로 고유 제약에 걸려도 같은
    409다(롤백됨). 바뀐 것이 없으면 아무것도 쓰지 않고 빈 목록을 돌려준다.
    """
    changed: list[str] = []
    new_display_name = member.display_name
    new_email_hash: str | None = None
    new_phone_encrypted = member.phone_encrypted

    if update.display_name is not None and update.display_name != member.display_name:
        new_display_name = update.display_name
        changed.append("display_name")
    if update.email is not None:
        email_hash = email_hmac(update.email)
        if email_hash != member.email_hash:
            if repository.email_hash_exists(db, email_hash, exclude_member_id=member.id):
                raise duplicate_email_error()
            new_email_hash = email_hash
            changed.append("email")
    if update.phone_sent:
        current_phone = decrypt_pii(member.phone_encrypted) if member.phone_encrypted else None
        if update.phone != current_phone:
            new_phone_encrypted = encrypt_pii(update.phone) if update.phone else None
            changed.append("phone")

    if not changed:
        return changed

    member.display_name = new_display_name
    if new_email_hash is not None and update.email is not None:
        member.email_hash = new_email_hash
        member.email_encrypted = encrypt_pii(update.email)
    member.phone_encrypted = new_phone_encrypted
    flush_or_conflict(db)  # 동시 수정으로 이메일 고유 제약에 걸리면 409
    return changed
