"""리프레시 토큰 묶음·토큰·로그인 이력 저장소."""

import uuid
from datetime import datetime

from sqlalchemy import delete, or_, select, update
from sqlalchemy.orm import Session

from app.auth.models import LoginHistory, RefreshToken, RefreshTokenFamily


def add_family(db: Session, family: RefreshTokenFamily) -> None:
    db.add(family)


def add_token(db: Session, token: RefreshToken) -> None:
    db.add(token)


def get_family(
    db: Session, family_id: uuid.UUID, *, for_update: bool = False
) -> RefreshTokenFamily | None:
    query = (
        select(RefreshTokenFamily)
        .where(RefreshTokenFamily.id == family_id)
        .execution_options(populate_existing=True)
    )
    if for_update:
        query = query.with_for_update()
    return db.scalar(query)


def get_family_id_by_token_hash(db: Session, token_hash: str) -> uuid.UUID | None:
    """잠그지 않고 토큰이 속한 묶음 ID만 읽는다(갱신·로그아웃이 묶음 행부터 잠그도록)."""
    query = select(RefreshToken.family_id).where(RefreshToken.token_hash == token_hash)
    return db.scalar(query)


def get_token_by_hash_for_update(db: Session, token_hash: str) -> RefreshToken | None:
    """토큰 행을 잠그고 최신 값을 읽는다. 갱신은 묶음 행을 먼저 잠근 뒤 부른다."""
    query = (
        select(RefreshToken)
        .where(RefreshToken.token_hash == token_hash)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return db.scalar(query)


def revoke_families(db: Session, family_ids: list[uuid.UUID], now: datetime) -> None:
    """묶음과 그 안의 토큰을 폐기한다(이미 폐기된 것은 시각을 바꾸지 않음)."""
    if not family_ids:
        return
    db.execute(
        update(RefreshTokenFamily)
        .where(RefreshTokenFamily.id.in_(family_ids), RefreshTokenFamily.revoked_at.is_(None))
        .values(revoked_at=now)
        .execution_options(synchronize_session=False)
    )
    db.execute(
        update(RefreshToken)
        .where(RefreshToken.family_id.in_(family_ids), RefreshToken.revoked_at.is_(None))
        .values(revoked_at=now)
        .execution_options(synchronize_session=False)
    )


def active_family_ids_for_member(
    db: Session, member_id: uuid.UUID, *, for_update: bool = False
) -> list[uuid.UUID]:
    query = (
        select(RefreshTokenFamily.id)
        .where(RefreshTokenFamily.member_id == member_id, RefreshTokenFamily.revoked_at.is_(None))
        .order_by(RefreshTokenFamily.id)
    )
    if for_update:
        query = query.with_for_update()
    return list(db.scalars(query))


def add_login_history(db: Session, history: LoginHistory) -> None:
    db.add(history)


def delete_stale_tokens(db: Session, cutoff: datetime) -> tuple[int, int]:
    """만료·폐기 시각이 `cutoff` 이전인 묶음과 토큰을 지운다. (지운 토큰 수, 지운 묶음 수)."""
    stale_family = or_(
        RefreshTokenFamily.expires_at <= cutoff, RefreshTokenFamily.revoked_at <= cutoff
    )
    stale_family_ids = select(RefreshTokenFamily.id).where(stale_family)
    tokens = db.execute(
        delete(RefreshToken)
        .where(
            or_(
                RefreshToken.family_id.in_(stale_family_ids),
                RefreshToken.expires_at <= cutoff,
                RefreshToken.revoked_at <= cutoff,
            )
        )
        .execution_options(synchronize_session=False)
    ).rowcount
    families = db.execute(
        delete(RefreshTokenFamily).where(stale_family).execution_options(synchronize_session=False)
    ).rowcount
    return int(tokens or 0), int(families or 0)
