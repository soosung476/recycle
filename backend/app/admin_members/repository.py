"""관리자 회원 관리 저장소: 회원 검색, 회원 이력 조회.

잠금이 필요한 회원 조회·최고관리자 수는 `app.members.repository`에 있다.
"""

import uuid
from dataclasses import dataclass
from typing import Any

from sqlalchemy import ColumnElement, String, func, or_, select
from sqlalchemy.orm import Session, aliased, contains_eager

from app.members.models import Member, MemberHistory, Role

# 대소문자만 무시하고 비교한다(양쪽을 소문자로 바꾼 뒤 이진 콜레이션). 테이블 콜레이션
# (`utf8mb4_unicode_ci`)에 맡기면 악센트·전각 문자도 같게 본다.
_EXACT_COLLATION = "utf8mb4_bin"


def _contains_ignoring_case(column: Any, keyword: str) -> ColumnElement[bool]:
    lowered = func.lower(column, type_=String).collate(_EXACT_COLLATION)
    return lowered.contains(keyword.lower(), autoescape=True)


def search_members(
    db: Session,
    *,
    keyword: str | None,
    role_code: str | None,
    is_active: bool | None,
    offset: int,
    limit: int,
) -> tuple[list[Member], int]:
    """삭제되지 않은 회원을 조건(AND)으로 찾는다. 가입일 최신순(같으면 ID 역순)."""
    conditions: list[ColumnElement[bool]] = [Member.deleted_at.is_(None)]
    if keyword:
        conditions.append(
            or_(
                _contains_ignoring_case(Member.login_id, keyword),
                _contains_ignoring_case(Member.display_name, keyword),
            )
        )
    if role_code is not None:
        conditions.append(Role.code == role_code)
    if is_active is not None:
        conditions.append(Member.is_active.is_(is_active))

    total = db.scalar(select(func.count()).select_from(Member).join(Member.role).where(*conditions))
    page = (
        select(Member)
        .join(Member.role)
        .options(contains_eager(Member.role))
        .where(*conditions)
        .order_by(Member.created_at.desc(), Member.id.desc())
        .offset(offset)
        .limit(limit)
        .execution_options(populate_existing=True)
    )
    return list(db.scalars(page)), int(total or 0)


def member_exists(db: Session, member_id: uuid.UUID) -> bool:
    """삭제 표시한 회원도 있는 것으로 본다(이력은 삭제 뒤에도 조회)."""
    return db.scalar(select(Member.id).where(Member.id == member_id)) is not None


@dataclass(frozen=True)
class HistoryRow:
    history: MemberHistory
    actor_login_id: str | None
    actor_display_name: str | None


def search_history(
    db: Session, member_id: uuid.UUID, *, offset: int, limit: int
) -> tuple[list[HistoryRow], int]:
    """한 회원의 이력(최신순: 시각 역순, 같으면 ID 역순)과 작업자 아이디·표시 이름."""
    actor = aliased(Member)
    condition = MemberHistory.member_id == member_id
    total = db.scalar(select(func.count()).select_from(MemberHistory).where(condition))
    page = (
        select(MemberHistory, actor.login_id, actor.display_name)
        .outerjoin(actor, MemberHistory.actor_member_id == actor.id)
        .where(condition)
        .order_by(MemberHistory.created_at.desc(), MemberHistory.id.desc())
        .offset(offset)
        .limit(limit)
    )
    rows = [HistoryRow(*row) for row in db.execute(page).all()]
    return rows, int(total or 0)
