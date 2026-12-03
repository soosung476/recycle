"""관리자 회원 관리 테스트 공통 도구: 경로, 대상 회원 생성, API 호출, DB 상태 조회."""

import uuid
from datetime import datetime
from typing import Any

import httpx
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.auth.models import RefreshTokenFamily
from app.members.constants import RoleCode
from app.members.models import Member, MemberHistory
from tests.auth_support import Tokens, make_member, reload_member
from tests.permission_support import call

MEMBERS = "/api/v1/admin/members"
SEARCH = f"{MEMBERS}/search"
API_ROLES = {
    RoleCode.SUPER_ADMIN: "super_admin",
    RoleCode.MIDDLE_ADMIN: "mid_admin",
    RoleCode.ADMIN: "admin",
    RoleCode.USER: "user",
}


def member_url(member_id: Any) -> str:
    return f"{MEMBERS}/{member_id}"


def history_url(member_id: Any) -> str:
    return f"{MEMBERS}/{member_id}/history"


def target(
    db: Session,
    login_id: str,
    role: RoleCode = RoleCode.USER,
    *,
    display_name: str = "대상",
    email: str | None = None,
    phone: str | None = None,
) -> Member:
    """대상 회원을 만든다(`seeded` 필요). 비밀번호는 `tests.auth_support.PASSWORD`."""
    return make_member(db, login_id, role=role, display_name=display_name, email=email, phone=phone)


def search(client: TestClient, tokens: Tokens, **body: Any) -> httpx.Response:
    return call(client, tokens, "POST", SEARCH, json=body)


def detail(client: TestClient, tokens: Tokens, member_id: Any) -> httpx.Response:
    return call(client, tokens, "GET", member_url(member_id))


def patch(client: TestClient, tokens: Tokens, member_id: Any, **body: Any) -> httpx.Response:
    return call(client, tokens, "PATCH", member_url(member_id), json=body)


def put_status(
    client: TestClient, tokens: Tokens, member_id: Any, status: str | None
) -> httpx.Response:
    return call(client, tokens, "PUT", f"{member_url(member_id)}/status", json={"status": status})


def put_role(
    client: TestClient, tokens: Tokens, member_id: Any, role: str | None
) -> httpx.Response:
    return call(client, tokens, "PUT", f"{member_url(member_id)}/role", json={"role": role})


def delete(client: TestClient, tokens: Tokens, member_id: Any) -> httpx.Response:
    return call(client, tokens, "DELETE", member_url(member_id))


def issue_temporary_password(client: TestClient, tokens: Tokens, member_id: Any) -> httpx.Response:
    return call(client, tokens, "POST", f"{member_url(member_id)}/temporary-password")


def history(
    client: TestClient, tokens: Tokens, member_id: Any, page: int = 1, size: int = 20
) -> httpx.Response:
    return call(client, tokens, "POST", history_url(member_id), json={"page": page, "size": size})


def create_body(**overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "login_id": "newbie01",
        "display_name": "새 회원",
        "email": "newbie@example.com",
        "phone": "010-2222-3333",
        "password": "initial passphrase",
        "password_confirm": "initial passphrase",
    }
    body.update(overrides)
    return body


# ---- DB 상태 ----


def member_rows(db: Session) -> tuple[Any, ...]:
    """모든 회원의 바뀔 수 있는 값(거부된 요청 뒤 그대로인지 비교용). 매번 DB에서 읽는다."""
    rows = db.execute(
        select(
            Member.id,
            Member.display_name,
            Member.email_hash,
            Member.email_encrypted,
            Member.phone_encrypted,
            Member.password_hash,
            Member.role_id,
            Member.is_active,
            Member.must_change_password,
            Member.failed_login_count,
            Member.locked_until,
            Member.deleted_at,
        ).order_by(Member.id)
    ).all()
    return tuple(rows)


def history_count(db: Session) -> int:
    return int(db.scalar(select(func.count()).select_from(MemberHistory)) or 0)


def revoked_family_count(db: Session) -> int:
    query = (
        select(func.count())
        .select_from(RefreshTokenFamily)
        .where(RefreshTokenFamily.revoked_at.is_not(None))
    )
    return int(db.scalar(query) or 0)


def db_state(db: Session) -> tuple[Any, ...]:
    """회원 값 + 회원 이력 수 + 폐기된 토큰 묶음 수."""
    return member_rows(db), history_count(db), revoked_family_count(db)


def histories_of(db: Session, member_id: uuid.UUID) -> list[MemberHistory]:
    query = (
        select(MemberHistory)
        .where(MemberHistory.member_id == member_id)
        .order_by(MemberHistory.created_at, MemberHistory.id)
        .execution_options(populate_existing=True)
    )
    return list(db.scalars(query))


def set_member(db: Session, login_id: str, **values: Any) -> Member:
    """회원 열 값을 직접 바꾸고 커밋한다(비활성·삭제·잠금 상태 준비용)."""
    member = reload_member(db, login_id)
    for name, value in values.items():
        setattr(member, name, value)
    db.commit()
    return member


def soft_deleted(db: Session, login_id: str, at: datetime) -> Member:
    return set_member(db, login_id, deleted_at=at)
