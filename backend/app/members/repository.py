"""역할·회원·회원 이력 저장소.

회원 조회는 `populate_existing`으로 매번 DB 값을 다시 읽는다(A13·K10: 활성 상태·역할을 캐시하지
않음). 같은 세션에 이미 올라온 객체가 있어도 DB의 최신 값으로 덮어쓴다.
"""

import uuid
from collections.abc import Iterable
from datetime import datetime

from sqlalchemy import exists, func, select
from sqlalchemy.orm import Session, lazyload

from app.members.constants import RoleCode
from app.members.models import Member, MemberHistory, Role


def get_role(db: Session, code: RoleCode, *, for_update: bool = False) -> Role | None:
    query = select(Role).where(Role.code == code.value)
    if for_update:
        query = query.with_for_update()
    return db.scalar(query)


def get_role_by_id(db: Session, role_id: uuid.UUID) -> Role | None:
    return db.scalar(select(Role).where(Role.id == role_id))


def list_roles(db: Session) -> list[Role]:
    return list(db.scalars(select(Role).order_by(Role.level.desc())))


def add_role(db: Session, role: Role) -> None:
    db.add(role)


def get_member(db: Session, member_id: uuid.UUID) -> Member | None:
    query = select(Member).where(Member.id == member_id).execution_options(populate_existing=True)
    return db.scalar(query)


def get_member_for_update(db: Session, member_id: uuid.UUID) -> Member | None:
    """회원 행만 잠그고 최신 값을 읽는다(삭제 표시한 회원도 찾음).

    역할은 JOIN하지 않는다(역할 행까지 잠그면 같은 역할의 가입·로그인이 줄을 선다). `member.role`은
    처음 쓸 때 잠그지 않는 조회로 읽는다.
    """
    query = (
        select(Member)
        .where(Member.id == member_id)
        .options(lazyload(Member.role))
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return db.scalar(query)


def count_active_super_admins(db: Session) -> int:
    """삭제되지 않은 활성 최고관리자 수."""
    query = (
        select(func.count())
        .select_from(Member)
        .join(Member.role)
        .where(
            Role.code == RoleCode.SUPER_ADMIN.value,
            Member.is_active.is_(True),
            Member.deleted_at.is_(None),
        )
    )
    return int(db.scalar(query) or 0)


def get_member_by_login_id(
    db: Session, login_id: str, *, for_update: bool = False
) -> Member | None:
    """삭제 표시한 회원도 찾는다(호출한 쪽이 상태를 판단).

    `for_update`이면 회원 행만 잠근다. 역할을 JOIN한 채 잠그면 같은 역할의 모든 로그인이 역할 행
    잠금에서 줄을 서므로, 역할은 잠그지 않는 별도 조회로 읽는다.
    """
    query = (
        select(Member).where(Member.login_id == login_id).execution_options(populate_existing=True)
    )
    if for_update:
        query = query.options(lazyload(Member.role)).with_for_update()
    return db.scalar(query)


def login_id_exists(db: Session, login_id: str) -> bool:
    return bool(db.scalar(select(exists().where(Member.login_id == login_id))))


def email_hash_exists(
    db: Session, email_hash: str, *, exclude_member_id: uuid.UUID | None = None
) -> bool:
    condition = Member.email_hash == email_hash
    if exclude_member_id is not None:
        condition = condition & (Member.id != exclude_member_id)
    return bool(db.scalar(select(exists().where(condition))))


def find_members_with_role(db: Session, code: RoleCode) -> list[Member]:
    """삭제 표시한 회원까지 포함한다."""
    query = select(Member).join(Member.role).where(Role.code == code.value).order_by(Member.id)
    return list(db.scalars(query))


def count_members(db: Session) -> int:
    return int(db.scalar(select(func.count()).select_from(Member)) or 0)


def add_member(db: Session, member: Member) -> None:
    db.add(member)


def add_history(
    db: Session,
    *,
    member_id: uuid.UUID,
    actor_member_id: uuid.UUID | None,
    action: str,
    changed_fields: Iterable[str] = (),
    created_at: datetime | None = None,
) -> MemberHistory:
    """`created_at`을 빼면 지금 시각(KST)으로 남긴다."""
    fields = ",".join(changed_fields) or None
    history = MemberHistory(
        member_id=member_id,
        actor_member_id=actor_member_id,
        action=action,
        changed_fields=fields,
    )
    if created_at is not None:
        history.created_at = created_at
    db.add(history)
    return history
