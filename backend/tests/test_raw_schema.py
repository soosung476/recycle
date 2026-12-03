"""원본·담당 구역 테이블 스키마(스토리 ⑤ AC-1): information_schema로 인덱스·고유 제약·콜레이션·
외래 키를 확인한다(마이그레이션을 적용한 테스트 스키마)."""

from collections import defaultdict

import pytest
from sqlalchemy import text
from sqlalchemy.orm import Session


def _indexes(db: Session, table: str) -> dict[str, tuple[tuple[str, ...], bool]]:
    """인덱스 이름 -> (열 순서, 고유 여부). PRIMARY 제외."""
    rows = db.execute(
        text(
            "SELECT INDEX_NAME, COLUMN_NAME, SEQ_IN_INDEX, NON_UNIQUE"
            " FROM information_schema.STATISTICS"
            " WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND INDEX_NAME <> 'PRIMARY'"
            " ORDER BY INDEX_NAME, SEQ_IN_INDEX"
        ),
        {"table": table},
    ).all()
    columns: dict[str, list[str]] = defaultdict(list)
    unique: dict[str, bool] = {}
    for name, column, _seq, non_unique in rows:
        columns[name].append(column)
        unique[name] = not non_unique
    return {name: (tuple(cols), unique[name]) for name, cols in columns.items()}


def _index_columns(db: Session, table: str) -> set[tuple[str, ...]]:
    return {cols for cols, _ in _indexes(db, table).values()}


def _unique_columns(db: Session, table: str) -> set[tuple[str, ...]]:
    return {cols for cols, is_unique in _indexes(db, table).values() if is_unique}


def test_measurement_table_has_e8_indexes(db_session: Session) -> None:
    columns = _index_columns(db_session, "raw_bin_measurements")

    assert ("measured_at",) in columns
    assert ("bin_id", "measured_at") in columns


def test_collection_table_has_time_indexes(db_session: Session) -> None:
    columns = _index_columns(db_session, "raw_bin_collections")

    assert ("collected_at",) in columns
    assert ("bin_id", "collected_at") in columns


@pytest.mark.parametrize(
    ("table", "unique"),
    [
        ("raw_bins", {("bin_id",)}),
        ("raw_bin_measurements", {("measurement_id",)}),
        ("raw_bin_collections", {("collection_id",)}),
        ("member_zone", {("member_id", "zone_id")}),
        ("raw_load_files", set()),
        ("raw_load_issues", set()),
    ],
)
def test_business_keys_are_unique(
    db_session: Session, table: str, unique: set[tuple[str, ...]]
) -> None:
    assert _unique_columns(db_session, table) == unique


def test_id_columns_compare_exactly_and_tables_use_ci_default(db_session: Session) -> None:
    rows = db_session.execute(
        text(
            "SELECT TABLE_NAME, COLUMN_NAME, COLLATION_NAME FROM information_schema.COLUMNS"
            " WHERE TABLE_SCHEMA = DATABASE()"
            " AND TABLE_NAME IN ('raw_bins', 'raw_bin_measurements', 'raw_bin_collections',"
            " 'member_zone') AND COLLATION_NAME IS NOT NULL"
        )
    ).all()
    collations = {(table, column): collation for table, column, collation in rows}

    for key in (
        ("raw_bins", "bin_id"),
        ("raw_bins", "zone_id"),
        ("raw_bins", "bin_type"),
        ("raw_bin_measurements", "measurement_id"),
        ("raw_bin_measurements", "bin_id"),
        ("raw_bin_collections", "collection_id"),
        ("raw_bin_collections", "bin_id"),
        ("member_zone", "zone_id"),
    ):
        assert collations[key] == "utf8mb4_bin", key
    assert collations[("raw_bins", "bin_name")] == "utf8mb4_unicode_ci"
    assert collations[("raw_bins", "zone_name")] == "utf8mb4_unicode_ci"


def test_history_tables_reference_master_by_business_key(db_session: Session) -> None:
    rows = db_session.execute(
        text(
            "SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME"
            " FROM information_schema.KEY_COLUMN_USAGE"
            " WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL"
            " AND TABLE_NAME LIKE 'raw\\_%'"
        )
    ).all()
    references = {
        (table, column): (ref_table, ref_column) for table, column, ref_table, ref_column in rows
    }

    assert references[("raw_bin_measurements", "bin_id")] == ("raw_bins", "bin_id")
    assert references[("raw_bin_collections", "bin_id")] == ("raw_bins", "bin_id")
    for table in ("raw_bins", "raw_bin_measurements", "raw_bin_collections", "raw_load_issues"):
        assert references[(table, "load_file_id")] == ("raw_load_files", "id")


def test_value_columns_have_spec_types(db_session: Session) -> None:
    rows = db_session.execute(
        text(
            "SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE FROM information_schema.COLUMNS"
            " WHERE TABLE_SCHEMA = DATABASE() AND COLUMN_NAME IN"
            " ('threshold_pct', 'fill_pct', 'measured_at', 'collected_at', 'loaded_at', 'id')"
            " AND TABLE_NAME LIKE 'raw\\_%'"
        )
    ).all()
    types = {(table, column): column_type for table, column, column_type in rows}

    assert types[("raw_bins", "threshold_pct")] == "decimal(5,2)"
    assert types[("raw_bin_measurements", "fill_pct")] == "decimal(5,2)"
    assert types[("raw_bin_measurements", "measured_at")] == "datetime"
    assert types[("raw_bin_collections", "collected_at")] == "datetime"
    assert {types[(t, "id")] for t, _ in types} == {"binary(16)"}
