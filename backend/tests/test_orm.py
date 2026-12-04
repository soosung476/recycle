import random
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import Engine, MetaData, String, event, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column
from sqlalchemy.schema import CreateTable

from app.core.ids import uuid7
from app.core.orm import (
    NAMING_CONVENTION,
    TABLE_OPTIONS,
    Base,
    KSTDateTimeColumn,
    SoftDeleteMixin,
    TimestampMixin,
    UUIDBinary,
    UUIDPrimaryKeyMixin,
    table_args,
)


class _SampleBase(DeclarativeBase):
    """앱 메타데이터를 더럽히지 않도록 테스트 전용 Base에 같은 옵션을 준다."""

    metadata = MetaData(naming_convention=NAMING_CONVENTION)
    __table_args__ = TABLE_OPTIONS


class Sample(UUIDPrimaryKeyMixin, TimestampMixin, SoftDeleteMixin, _SampleBase):
    __tablename__ = "zz_test_sample"
    name: Mapped[str] = mapped_column(String(50))


EXPECTED_TABLE_OPTIONS = "ENGINE=InnoDB CHARSET=utf8mb4 COLLATE utf8mb4_unicode_ci"
CREATE_STATEMENTS: list[str] = []


@pytest.fixture(scope="module")
def sample_table(engine: Engine) -> Iterator[None]:
    # DDL은 암묵적 커밋이 되므로 테스트 트랜잭션 밖에서 만들고 끝나면 지운다.
    # 실제로 실행한 CREATE TABLE 문을 모아 테이블 옵션이 들어갔는지 본다(스키마 기본값과 구분).
    def capture(*args: Any) -> None:
        statement = str(args[2])  # (conn, cursor, statement, parameters, context, executemany)
        if statement.lstrip().upper().startswith("CREATE TABLE"):
            CREATE_STATEMENTS.append(statement)

    _SampleBase.metadata.drop_all(engine)
    event.listen(engine, "before_cursor_execute", capture)
    try:
        _SampleBase.metadata.create_all(engine)
    finally:
        event.remove(engine, "before_cursor_execute", capture)
    try:
        yield
    finally:
        _SampleBase.metadata.drop_all(engine)


def test_base_uses_common_table_options_and_naming() -> None:
    options = {
        "engine": "InnoDB",
        "charset": "utf8mb4",
        "collate": "utf8mb4_unicode_ci",
    }
    assert Base.__table_args__ == TABLE_OPTIONS
    for prefix in ("mariadb", "mysql"):
        assert {key: TABLE_OPTIONS[f"{prefix}_{key}"] for key in options} == options
    assert Base.metadata.naming_convention["pk"] == "pk_%(table_name)s"


@pytest.mark.parametrize("url", ["mariadb+pymysql://u:p@h/x", "mysql+pymysql://u:p@h/x"])
def test_create_table_ddl_has_table_options_for_each_dialect(url: str) -> None:
    # 회귀: `mariadb+pymysql` 방언은 `mariadb_` 접두 옵션만 읽어 `mysql_` 옵션이 빠지던 문제
    dialect = make_url(url).get_dialect()()
    ddl = str(CreateTable(Sample.__table__).compile(dialect=dialect))

    assert EXPECTED_TABLE_OPTIONS in ddl


def test_executed_create_table_on_app_engine_has_table_options(
    sample_table: None, engine: Engine
) -> None:
    assert engine.dialect.name == "mariadb"
    statements = [sql for sql in CREATE_STATEMENTS if "zz_test_sample" in sql]
    assert statements, "CREATE TABLE 문을 잡지 못함"
    assert all(EXPECTED_TABLE_OPTIONS in sql for sql in statements)


def test_table_args_merges_items_and_options() -> None:
    marker = object()
    assert table_args(marker, comment="x") == (marker, {**TABLE_OPTIONS, "comment": "x"})


def test_table_is_utf8mb4_ci_with_binary_id_and_second_datetime(
    sample_table: None, db_session: Session
) -> None:
    collation = db_session.execute(
        text(
            "SELECT TABLE_COLLATION FROM information_schema.TABLES"
            " WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'zz_test_sample'"
        )
    ).scalar_one()
    columns = dict(
        db_session.execute(
            text(
                "SELECT COLUMN_NAME, CONCAT(COLUMN_TYPE, '/', IS_NULLABLE)"
                " FROM information_schema.COLUMNS"
                " WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'zz_test_sample'"
            )
        ).all()
    )

    assert collation == "utf8mb4_unicode_ci"
    assert columns["id"] == "binary(16)/NO"
    assert columns["created_at"] == "datetime/NO"
    assert columns["updated_at"] == "datetime/NO"
    assert columns["deleted_at"] == "datetime/YES"


def test_rows_sort_by_uuid7_in_generation_order(sample_table: None, db_session: Session) -> None:
    generated = [uuid7() for _ in range(50)]
    shuffled = generated[:]
    random.Random(7).shuffle(shuffled)
    db_session.add_all(Sample(id=value, name=str(i)) for i, value in enumerate(shuffled))
    db_session.flush()

    ordered = db_session.scalars(select(Sample.id).order_by(Sample.id)).all()

    assert ordered == generated
    assert all(isinstance(value, uuid.UUID) and value.version == 7 for value in ordered)


def test_mixins_fill_id_and_kst_timestamps(sample_table: None, db_session: Session) -> None:
    row = Sample(name="a")
    db_session.add(row)
    db_session.flush()
    db_session.expire(row)

    assert row.id.version == 7
    assert row.created_at.tzinfo is None and row.created_at.microsecond == 0
    assert row.updated_at >= row.created_at
    assert row.deleted_at is None and not row.is_deleted


def test_updated_at_changes_on_update(sample_table: None, db_session: Session) -> None:
    old = datetime(2020, 1, 1, 0, 0, 0)
    row = Sample(name="a", created_at=old, updated_at=old)
    db_session.add(row)
    db_session.flush()

    row.name = "b"
    db_session.flush()

    assert row.created_at == old
    assert row.updated_at > old


def test_soft_delete_marks_deleted_at_without_removing_row(
    sample_table: None, db_session: Session
) -> None:
    row = Sample(name="a")
    db_session.add(row)
    db_session.flush()

    row.soft_delete(datetime(2026, 11, 28, 3, 0, 0, tzinfo=UTC))
    db_session.flush()
    db_session.expire(row)

    assert row.deleted_at == datetime(2026, 11, 28, 12, 0, 0)
    assert row.is_deleted
    assert db_session.scalar(select(Sample).where(Sample.id == row.id)) is row


def test_column_types_convert_values() -> None:
    value = uuid7()
    binary = UUIDBinary()
    assert binary.process_bind_param(value, None) == value.bytes
    assert binary.process_bind_param(str(value), None) == value.bytes
    assert binary.process_result_value(value.bytes, None) == value
    assert binary.process_bind_param(None, None) is None

    column = KSTDateTimeColumn()
    aware = datetime(2026, 11, 27, 15, 0, 0, 500_000, tzinfo=UTC)
    assert column.process_bind_param(aware, None) == datetime(2026, 11, 28, 0, 0, 0)
    assert column.process_bind_param(None, None) is None
