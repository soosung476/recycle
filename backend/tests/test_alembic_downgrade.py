"""Alembic downgrade 회귀 테스트(스토리 ⑤ 검수 R1-1).

MariaDB는 외래 키가 쓰는 인덱스를 따로 지울 수 없고(1553), DDL이 트랜잭션으로 묶이지 않아 중간에
실패하면 반쯤 되돌린 스키마가 남는다. 그래서 테이블을 지우는 downgrade는 0002·0003처럼 테이블만
의존 역순으로 지워야 한다.

공유 테스트 스키마를 실제로 되돌리면 실패 시 다른 테스트까지 깨지므로, 오프라인 모드(`--sql`)로
만든 downgrade SQL을 검사한다(DB에 연결하지 않음).
"""

import io
import re
from collections import defaultdict

import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy.orm import Session

from app.core.config import BACKEND_DIR
from app.core.kst import now_kst
from app.members.constants import MemberAction
from app.members.models import MemberHistory
from app.models import Base
from tests.admin_member_support import target

# 오프라인 모드는 연결하지 않고 방언(MariaDB)만 쓴다
OFFLINE_URL = "mariadb+pymysql://offline@localhost/offline"
_SECTION = re.compile(r"^-- Running downgrade (\S+) -> (\S*)$", re.MULTILINE)  # base는 빈 값
_DROP_TABLE = re.compile(r"^DROP TABLE (\w+)", re.IGNORECASE)
_DROP_INDEX = re.compile(r"\bDROP INDEX (\w+) ON (\w+)", re.IGNORECASE)


def _config(output: io.StringIO | None = None) -> Config:
    config = Config(str(BACKEND_DIR / "alembic.ini"), output_buffer=output)
    config.attributes["database_url"] = OFFLINE_URL
    config.attributes["configure_logging"] = False
    return config


def _downgrade_statements() -> dict[str, list[str]]:
    """리비전 ID -> 그 리비전 downgrade가 실행하는 SQL 문(head에서 base까지 오프라인으로)."""
    output = io.StringIO()
    command.downgrade(_config(output), "head:base", sql=True)
    text = output.getvalue()
    sections: dict[str, list[str]] = {}
    matches = list(_SECTION.finditer(text))
    for match, following in zip(matches, [*matches[1:], None], strict=True):
        body = text[match.end() : following.start() if following else len(text)]
        statements = [s.strip() for s in body.split(";")]
        sections[match.group(1)] = [s for s in statements if s and not s.startswith("--")]
    return sections


DOWNGRADES = _downgrade_statements()
REVISIONS = [script.revision for script in ScriptDirectory.from_config(_config()).walk_revisions()]


def _dropped_tables(statements: list[str]) -> list[str]:
    return [m.group(1) for s in statements if (m := _DROP_TABLE.match(s))]


def test_every_revision_has_offline_downgrade_sql() -> None:
    assert set(DOWNGRADES) == set(REVISIONS)


@pytest.mark.parametrize("revision", REVISIONS)
def test_downgrade_does_not_drop_indexes_of_tables_it_drops(revision: str) -> None:
    # 회귀: 0004가 외래 키가 쓰는 인덱스를 먼저 지우다 1553으로 멈춰 반쯤 되돌린 스키마를 남겼다.
    statements = DOWNGRADES[revision]
    dropped = set(_dropped_tables(statements))

    separate = [
        (index, table)
        for statement in statements
        for index, table in _DROP_INDEX.findall(statement)
        if table in dropped
    ]

    assert separate == [], f"{revision}: 지울 테이블의 인덱스를 따로 지움 {separate}"


@pytest.mark.parametrize("revision", REVISIONS)
def test_downgrade_drops_referencing_tables_first(revision: str) -> None:
    order = {table: i for i, table in enumerate(_dropped_tables(DOWNGRADES[revision]))}
    references: dict[str, set[str]] = defaultdict(set)  # 테이블 -> 그 테이블을 참조하는 테이블
    for table in Base.metadata.sorted_tables:
        for key in table.foreign_keys:
            if key.column.table.name != table.name:
                references[key.column.table.name].add(table.name)

    late = [
        (child, parent)
        for parent, children in references.items()
        for child in children
        if parent in order and child in order and order[child] > order[parent]
    ]

    assert late == [], f"{revision}: 참조하는 테이블보다 먼저 지운 테이블 {late}"


def test_0004_downgrade_reverts_history_column_before_dropping_tables() -> None:
    # 데이터에 따라 실패할 수 있는 열 축소를 먼저 해야 실패해도 지운 테이블이 없다.
    statements = DOWNGRADES["0004"]
    alter = next(i for i, s in enumerate(statements) if "changed_fields VARCHAR(255)" in s)
    first_drop = next(i for i, s in enumerate(statements) if _DROP_TABLE.match(s))

    assert alter < first_drop
    assert _dropped_tables(statements) == [
        "raw_bin_measurements",
        "raw_bin_collections",
        "raw_load_issues",
        "member_zone",
        "raw_bins",
        "raw_load_files",
    ]


def _add_history(db: Session, changed_fields: str) -> None:
    member = target(db, "history01", email="history01@example.com")
    db.add(
        MemberHistory(
            member_id=member.id,
            action=MemberAction.ASSIGN_ZONES.value,
            changed_fields=changed_fields,
            created_at=now_kst(),
        )
    )
    db.flush()


def test_0004_downgrade_stops_before_any_change_when_history_is_too_long(
    db_session: Session, roles: None
) -> None:
    # 255자를 넘는 배정 이력이 있으면 아무것도 바꾸기 전에 멈춘다(SELECT만 실행).
    module = ScriptDirectory.from_config(_config()).get_revision("0004").module
    _add_history(db_session, "zones:" + "x" * 250)

    with pytest.raises(RuntimeError, match="255자를 넘는 이력 1건"):
        module.ensure_history_fits(db_session.connection())


def test_0004_downgrade_precheck_accepts_history_within_limit(
    db_session: Session, roles: None
) -> None:
    module = ScriptDirectory.from_config(_config()).get_revision("0004").module
    _add_history(db_session, "zones:" + "x" * 249)  # 정확히 255자

    module.ensure_history_fits(db_session.connection())
