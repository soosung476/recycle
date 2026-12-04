"""인증·회원 테이블 스키마(AC-1): 고유 제약은 앱 검사와 별개로 DB가 직접 막는다."""

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.security import email_hmac, encrypt_pii
from app.members import repository as members_repository
from app.members.constants import RoleCode
from app.members.models import Member

TABLES = {
    "role",
    "member",
    "member_history",
    "login_history",
    "refresh_token_family",
    "refresh_token",
}


def _unique_columns(db: Session, table: str) -> set[str]:
    rows = db.execute(
        text(
            "SELECT COLUMN_NAME FROM information_schema.STATISTICS"
            " WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table"
            " AND NON_UNIQUE = 0 AND INDEX_NAME <> 'PRIMARY'"
        ),
        {"table": table},
    )
    return {row[0] for row in rows}


def test_tables_exist_with_binary_uuid_primary_keys(db_session: Session) -> None:
    rows = db_session.execute(
        text(
            "SELECT TABLE_NAME, COLUMN_TYPE FROM information_schema.COLUMNS"
            " WHERE TABLE_SCHEMA = DATABASE() AND COLUMN_NAME = 'id' AND COLUMN_KEY = 'PRI'"
        )
    ).all()
    id_types: dict[str, str] = {str(row[0]): str(row[1]) for row in rows}

    assert set(id_types) >= TABLES
    assert {id_types[table] for table in TABLES} == {"binary(16)"}


def test_db_unique_constraints(db_session: Session) -> None:
    assert _unique_columns(db_session, "member") == {"login_id", "email_hash"}
    assert _unique_columns(db_session, "refresh_token") == {"token_hash"}
    assert _unique_columns(db_session, "role") == {"code"}


def _raw_member(db: Session, login_id: str, email: str) -> Member:
    role = members_repository.get_role(db, RoleCode.USER)
    assert role is not None
    return Member(
        login_id=login_id,
        display_name="x",
        email_encrypted=encrypt_pii(email),
        email_hash=email_hmac(email),
        password_hash="$argon2id$dummy",
        role=role,
    )


@pytest.mark.parametrize(
    ("second_login_id", "second_email"),
    [("ALICE01", "other@example.com"), ("bob01", "alice@example.com")],
)
def test_db_rejects_duplicate_login_id_or_email_hash(
    db_session: Session, roles: None, second_login_id: str, second_email: str
) -> None:
    db_session.add(_raw_member(db_session, "alice01", "alice@example.com"))
    db_session.flush()

    db_session.add(_raw_member(db_session, second_login_id, second_email))
    with pytest.raises(IntegrityError):
        db_session.flush()
    db_session.rollback()
