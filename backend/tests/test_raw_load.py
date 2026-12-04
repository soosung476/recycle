"""원본 CSV 적재 명령(스토리 ⑤ AC-2): 작은 임시 CSV로 적재 규칙을 확인한다.

모든 적재는 `db_session`(끝나면 롤백) 안에서 실행한다.
"""

import hashlib
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.raw_data import loader
from app.raw_data.constants import IssueType, LoadStatus, RawKind
from app.raw_data.loader import (
    InvalidValue,
    RawLoadError,
    load_raw_content,
    parse_file_datetime,
    parse_pct,
)
from app.raw_data.models import RawBin, RawBinCollection, RawBinMeasurement, RawLoadFile
from tests.raw_data_support import (
    COLLECTION_HEADER,
    MASTER_HEADER,
    MASTER_ROWS,
    MEASUREMENT_HEADER,
    issues,
    load,
    load_master,
    measurements,
    row_counts,
    run_load,
    write_csv,
)

NOW = datetime(2026, 12, 3, 10, 0, 0)
EMPTY = {
    "raw_bins": 0,
    "raw_bin_measurements": 0,
    "raw_bin_collections": 0,
    "raw_load_files": 0,
    "raw_load_issues": 0,
}


@pytest.fixture
def master(db_session: Session, tmp_path: Path) -> None:
    summary = load_master(db_session, tmp_path, NOW)
    assert (summary.inserted, summary.total_rows) == (len(MASTER_ROWS), len(MASTER_ROWS))


# ---- 앞자리 0 ID ----


def test_leading_zero_ids_are_stored_as_written(db_session: Session, tmp_path: Path) -> None:
    master_csv = write_csv(tmp_path / "master.csv", MASTER_HEADER, *MASTER_ROWS)
    measured = write_csv(
        tmp_path / "measurements.csv", MEASUREMENT_HEADER, "0012,0012,2026-11-28 01:00:00,7"
    )
    collected = write_csv(
        tmp_path / "collections.csv", COLLECTION_HEADER, "007,B007,2026-11-28 02:00:00"
    )

    for kind, path in (("master", master_csv), ("measurements", measured)):
        assert run_load(db_session, kind, path).code == 0
    assert run_load(db_session, "collections", collected).code == 0

    bin_ids = set(db_session.scalars(select(RawBin.bin_id)))
    assert {"B007", "0012"} <= bin_ids and "12" not in bin_ids
    measurement = db_session.scalars(select(RawBinMeasurement)).one()
    assert (measurement.measurement_id, measurement.bin_id) == ("0012", "0012")
    assert db_session.scalars(select(RawBinCollection.collection_id)).one() == "007"


# ---- 헤더 ----


@pytest.mark.parametrize(
    "header",
    [
        "bin_name,bin_id,zone_id,zone_name,bin_type,threshold_pct",  # 순서가 다름
        "bin_id,bin_name,zone_id,zone_name,bin_type",  # 열이 모자람
        "bin_id,bin_name,zone_id,zone_name,bin_type,threshold_pct,memo",  # 열이 더 있음
        "BIN_ID,bin_name,zone_id,zone_name,bin_type,threshold_pct",  # 대소문자 다름
    ],
)
def test_header_mismatch_loads_nothing_and_fails(
    db_session: Session, tmp_path: Path, header: str
) -> None:
    path = write_csv(tmp_path / "master.csv", header, *MASTER_ROWS)

    result = run_load(db_session, "master", path)

    assert result.code != 0
    assert "헤더가 명세와 다릅니다" in result.err and "아무것도 적재하지 않았습니다" in result.err
    assert result.out == ""
    assert row_counts(db_session) == EMPTY


def test_history_header_mismatch_loads_nothing(
    db_session: Session, tmp_path: Path, master: None
) -> None:
    before = row_counts(db_session)
    path = write_csv(
        tmp_path / "m.csv",
        "bin_id,measurement_id,measured_at,fill_pct",
        "B001,M1,2026-11-28 00:00:00,1",
    )

    result = run_load(db_session, "measurements", path)

    assert result.code != 0
    assert row_counts(db_session) == before


def test_bom_and_crlf_are_accepted(db_session: Session, tmp_path: Path) -> None:
    path = write_csv(tmp_path / "master.csv", MASTER_HEADER, *MASTER_ROWS, bom=True, newline="\r\n")

    result = run_load(db_session, "master", path)

    assert result.code == 0, result.err
    rows = db_session.execute(select(RawBin.bin_id, RawBin.source_row, RawBin.threshold_pct)).all()
    assert sorted(rows) == [
        ("0012", 5, Decimal("85.50")),
        ("B001", 2, Decimal("80.00")),
        ("B002", 3, Decimal("90.00")),
        ("B007", 4, Decimal("75.00")),
    ]


@pytest.mark.parametrize(
    ("content", "message"),
    [
        (b"", "헤더 행이 없습니다"),
        ("bin_id,bin_name\n".encode("cp949") + "가".encode("cp949"), "UTF-8"),
        (b'bin_id,bin_name,zone_id,zone_name,bin_type,threshold_pct\n"B001,x', None),
        (MASTER_HEADER.encode() + b"\nB001," + b"x" * 200_000, "CSV 형식 오류"),
    ],
)
def test_unreadable_files_fail_without_writing(
    db_session: Session, tmp_path: Path, content: bytes, message: str | None
) -> None:
    path = tmp_path / "master.csv"
    path.write_bytes(content)

    result = run_load(db_session, "master", path)

    if message is None:  # 따옴표가 닫히지 않은 행: 열 개수 오류로 남는다(파일 오류 아님)
        assert result.code == 0
        assert [row[1] for row in issues(db_session)] == ["INVALID"]
        return
    assert result.code == 1
    assert message in result.err
    assert row_counts(db_session) == EMPTY


def test_missing_file_fails(db_session: Session, tmp_path: Path) -> None:
    result = run_load(db_session, "master", tmp_path / "none.csv")

    assert result.code == 1
    assert "파일을 읽을 수 없습니다" in result.err


# ---- 행 검사 ----


def test_invalid_and_unknown_bin_rows_are_recorded_and_not_loaded(
    db_session: Session, tmp_path: Path, master: None
) -> None:
    path = write_csv(
        tmp_path / "measurements.csv",
        MEASUREMENT_HEADER,
        "M01,B001,2026-11-28 00:00:00,0",  # 2: 경계값 0
        "M02,B001,2026-11-28 00:10:00,100",  # 3: 경계값 100
        "M03,B001,2026-11-28 00:20:00,-1",  # 4
        "M04,B001,2026-11-28 00:30:00,100.01",  # 5
        "M05,B001,2026-11-28 00:40:00,abc",  # 6
        "M06,B001,2026-11-28T00:00:00,10",  # 7
        "M07,B001,2026-02-30 00:00:00,10",  # 8: 없는 날짜
        "M08, ,2026-11-28 00:50:00,10",  # 9: 필수값 공백
        ",B001,2026-11-28 00:50:00,10",  # 10
        "M09,B001,2026-11-28 01:00:00,",  # 11
        "M10,B999,2026-11-28 01:00:00,10",  # 12: 기준에 없는 수거함
        "M11,B001,2026-11-28 01:00:00",  # 13: 열 개수
        "M12,b001,2026-11-28 01:00:00,10",  # 14: ID는 대소문자까지 같아야 기준과 연결
        "M13,B001,2026-11-28 01:00:00,42.725",  # 15: 소수 셋째 자리
    )

    result = run_load(db_session, "measurements", path)

    assert result.code == 0, result.err
    assert "전체 14행, 적재 2, 중복 0, 충돌 0, 오류 12" in result.out
    assert set(measurements(db_session)) == {"M01", "M02"}
    assert issues(db_session) == [
        (4, "INVALID", "fill_pct", "-1"),
        (5, "INVALID", "fill_pct", "100.01"),
        (6, "INVALID", "fill_pct", "abc"),
        (7, "INVALID", "measured_at", "2026-11-28T00:00:00"),
        (8, "INVALID", "measured_at", "2026-02-30 00:00:00"),
        (9, "INVALID", "bin_id", " "),
        (10, "INVALID", "measurement_id", ""),
        (11, "INVALID", "fill_pct", ""),
        (12, "UNKNOWN_BIN", "bin_id", "B999"),
        (13, "INVALID", None, "M11,B001,2026-11-28 01:00:00"),
        (14, "UNKNOWN_BIN", "bin_id", "b001"),
        (15, "INVALID", "fill_pct", "42.725"),
    ]
    record = db_session.scalars(select(RawLoadFile).where(RawLoadFile.kind == "measurements")).one()
    assert (record.total_rows, record.inserted_rows, record.error_rows) == (14, 2, 12)
    assert record.status == LoadStatus.COMPLETED_WITH_ISSUES


def test_invalid_master_rows(db_session: Session, tmp_path: Path) -> None:
    path = write_csv(
        tmp_path / "master.csv",
        MASTER_HEADER,
        "B001,이름,PZ001,구역,종이팩,80",
        "B002,이름,PZ001,구역,종이팩,101",
        "B003,이름,PZ001,구역,종이팩,x",
        "B004,이름,PZ001,,종이팩,80",
        "B005,이름,PZ001,구역,종이팩,1e2",
        f"{'B' * 51},이름,PZ001,구역,종이팩,80",
    )

    result = run_load(db_session, "master", path)

    assert result.code == 0
    assert set(db_session.scalars(select(RawBin.bin_id))) == {"B001"}
    assert [row[:3] for row in issues(db_session)] == [
        (3, "INVALID", "threshold_pct"),
        (4, "INVALID", "threshold_pct"),
        (5, "INVALID", "zone_name"),
        (6, "INVALID", "threshold_pct"),
        (7, "INVALID", "bin_id"),
    ]


def test_invalid_collection_time(db_session: Session, tmp_path: Path, master: None) -> None:
    path = write_csv(
        tmp_path / "collections.csv",
        COLLECTION_HEADER,
        "C1,B001,2026-11-28 09:00:00",
        "C2,B001,2026-11-28 9:00:00",
        "C3,B404,2026-11-28 09:00:00",
    )

    result = run_load(db_session, "collections", path)

    assert result.code == 0
    assert set(db_session.scalars(select(RawBinCollection.collection_id))) == {"C1"}
    assert [row[:3] for row in issues(db_session)] == [
        (3, "INVALID", "collected_at"),
        (4, "UNKNOWN_BIN", "bin_id"),
    ]


def test_overlong_values_are_recorded_clipped_and_the_rest_loads(
    db_session: Session, tmp_path: Path
) -> None:
    # 회귀: TEXT(65,535바이트)를 넘는 원래 값을 그대로 넣다가 DataError로 파일 전체가 실패했다.
    long_name = "가" * 30_000  # 90,000바이트(CSV 한 칸 한도 131,072자 안)
    path = write_csv(
        tmp_path / "master.csv",
        MASTER_HEADER,
        "B001,이름,PZ001,구역,종이팩,80",
        f"B002,{long_name},PZ001,구역,종이팩,80",
        f"B003,이름,PZ001,구역,종이팩,80,{long_name},{long_name}",  # 열 개수 오류(행 전체가 값)
        "B004,이름,PZ001,구역,종이팩,80",
    )

    result = run_load(db_session, "master", path)

    assert result.code == 0, result.err
    assert set(db_session.scalars(select(RawBin.bin_id))) == {"B001", "B004"}
    recorded = issues(db_session)
    assert [row[:3] for row in recorded] == [(3, "INVALID", "bin_name"), (4, "INVALID", None)]
    for _row, _type, _column, raw_value in recorded:
        assert len(raw_value) == loader.RAW_VALUE_MAX
        assert raw_value.endswith(loader.RAW_VALUE_TRUNCATED)
    assert recorded[0][3].startswith("가" * 100)
    assert recorded[1][3].startswith("B003,이름,PZ001")


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (None, None),
        ("", ""),
        ("x" * loader.RAW_VALUE_MAX, "x" * loader.RAW_VALUE_MAX),
        (
            "x" * (loader.RAW_VALUE_MAX + 1),
            "x" * (loader.RAW_VALUE_MAX - len(loader.RAW_VALUE_TRUNCATED))
            + loader.RAW_VALUE_TRUNCATED,
        ),
    ],
)
def test_clip_raw_value(value: str | None, expected: str | None) -> None:
    assert loader.clip_raw_value(value) == expected


def test_values_are_trimmed_and_blank_lines_are_not_rows(
    db_session: Session, tmp_path: Path, master: None
) -> None:
    path = tmp_path / "measurements.csv"
    path.write_text(
        f"{MEASUREMENT_HEADER}\n M1 , B001 ,2026-11-28 00:00:00, 5\n"
        "\nM2,B002,2026-11-28 00:00:00,6\n",
        encoding="utf-8",
    )

    summary = load(db_session, RawKind.MEASUREMENTS, path, NOW)

    assert (summary.total_rows, summary.inserted) == (2, 2)
    rows = measurements(db_session)
    assert (rows["M1"].bin_id, rows["M1"].fill_pct, rows["M1"].source_row) == (
        "B001",
        Decimal("5.00"),
        2,
    )
    assert rows["M2"].source_row == 4  # 빈 줄(3행)도 줄 번호에는 센다


# ---- 중복·충돌 ----


def test_duplicate_and_conflict_rules(db_session: Session, tmp_path: Path, master: None) -> None:
    first = write_csv(
        tmp_path / "measurements.csv", MEASUREMENT_HEADER, "M1,B001,2026-11-28 00:00:00,50"
    )
    load(db_session, RawKind.MEASUREMENTS, first, NOW)
    update = write_csv(
        tmp_path / "measurements_update.csv",
        MEASUREMENT_HEADER,
        "M1,B001,2026-11-28 00:00:00,50.00",  # 2: DB에 같은 값 -> DUPLICATE
        "M2,B002,2026-11-29 00:00:00,10",  # 3: 새 행
        "M2,B002,2026-11-29 00:00:00,10",  # 4: 같은 파일에 다시 -> DUPLICATE
        "M1,B001,2026-11-28 00:00:00,60",  # 5: DB와 다른 값 -> CONFLICT
        "M2,B001,2026-11-29 00:00:00,10",  # 6: 같은 파일 앞 행과 다른 값 -> CONFLICT
    )

    result = run_load(db_session, "measurements", update)

    assert result.code == 0
    assert "전체 5행, 적재 1, 중복 2, 충돌 2, 오류 0" in result.out
    rows = measurements(db_session)
    assert set(rows) == {"M1", "M2"}
    assert rows["M1"].fill_pct == Decimal("50.00")  # 기존 값 유지
    assert (rows["M2"].bin_id, rows["M2"].source_row) == ("B002", 3)
    assert issues(db_session) == [
        (2, "DUPLICATE", "measurement_id", "M1"),
        (4, "DUPLICATE", "measurement_id", "M2"),
        (5, "CONFLICT", "fill_pct", "60"),
        (6, "CONFLICT", "bin_id", "B001"),
    ]


def test_master_conflict_keeps_existing_bin(
    db_session: Session, tmp_path: Path, master: None
) -> None:
    path = write_csv(
        tmp_path / "master_v2.csv",
        MASTER_HEADER,
        "B001,금촌 실습 1호,PZ001,금촌2동 행정복지센터,종이팩,80.00",  # 같은 값
        "B002,바뀐 이름,PZ001,금촌2동 행정복지센터,종이팩,90",  # 다른 값
        "B100,새 수거함,PZ009,새 구역,종이팩,70",
    )

    summary = load(db_session, RawKind.MASTER, path, NOW)

    assert (summary.inserted, summary.duplicates, summary.conflicts) == (1, 1, 1)
    names = dict(db_session.execute(select(RawBin.bin_id, RawBin.bin_name)).all())
    assert names["B002"] == "금촌 실습 2호" and names["B100"] == "새 수거함"


# ---- 순서·멱등 ----


@pytest.mark.parametrize(
    ("kind", "header", "row"),
    [
        ("measurements", MEASUREMENT_HEADER, "M1,B001,2026-11-28 00:00:00,1"),
        ("collections", COLLECTION_HEADER, "C1,B001,2026-11-28 00:00:00"),
    ],
)
def test_history_without_master_fails(
    db_session: Session, tmp_path: Path, kind: str, header: str, row: str
) -> None:
    path = write_csv(tmp_path / f"{kind}.csv", header, row)

    result = run_load(db_session, kind, path)

    assert result.code == 1
    assert "master.csv를 먼저 적재하세요" in result.err
    assert row_counts(db_session) == EMPTY


def test_loading_the_same_file_twice_keeps_row_counts(db_session: Session, tmp_path: Path) -> None:
    master_csv = write_csv(tmp_path / "master.csv", MASTER_HEADER, *MASTER_ROWS)
    measured = write_csv(
        tmp_path / "measurements.csv",
        MEASUREMENT_HEADER,
        "M1,B001,2026-11-28 00:00:00,1",
        "M1,B001,2026-11-28 00:00:00,1",
    )
    for path, kind in ((master_csv, "master"), (measured, "measurements")):
        assert run_load(db_session, kind, path).code == 0
    first = row_counts(db_session)

    again = [
        run_load(db_session, kind, path)
        for path, kind in ((master_csv, "master"), (measured, "measurements"))
    ]

    assert [result.code for result in again] == [0, 0]
    assert all("같은 내용의 파일을 이미 적재했습니다" in result.out for result in again)
    assert row_counts(db_session) == first
    assert first["raw_bins"] == 4 and first["raw_bin_measurements"] == 1


def test_same_rows_in_a_renamed_copy_are_duplicates(
    db_session: Session, tmp_path: Path, master: None
) -> None:
    rows = ("M1,B001,2026-11-28 00:00:00,1", "M2,B001,2026-11-28 00:10:00,2")
    load(
        db_session,
        RawKind.MEASUREMENTS,
        write_csv(tmp_path / "a.csv", MEASUREMENT_HEADER, *rows),
        NOW,
    )
    copy = write_csv(tmp_path / "b.csv", MEASUREMENT_HEADER, *rows, newline="\r\n")  # 내용이 다름

    summary = load(db_session, RawKind.MEASUREMENTS, copy, NOW)

    assert (summary.skipped, summary.inserted, summary.duplicates) == (False, 0, 2)
    assert len(measurements(db_session)) == 2


# ---- 출처 ----


def test_rows_and_load_record_keep_provenance(
    db_session: Session, tmp_path: Path, master: None
) -> None:
    path = write_csv(
        tmp_path / "collections_update.csv",
        COLLECTION_HEADER,
        "C1,B001,2026-11-28 00:00:00",
        "C2,0012,2026-11-28 01:00:00",
    )
    loaded_at = datetime(2026, 12, 3, 11, 22, 33)

    summary = load(db_session, RawKind.COLLECTIONS, path, loaded_at)

    record = db_session.scalars(select(RawLoadFile).where(RawLoadFile.kind == "collections")).one()
    assert (record.file_name, record.loaded_at, record.status) == (
        "collections_update.csv",
        loaded_at,
        LoadStatus.COMPLETED,
    )
    assert record.content_sha256 == hashlib.sha256(path.read_bytes()).hexdigest()
    assert (record.total_rows, record.inserted_rows, record.duplicate_rows) == (2, 2, 0)
    assert (record.conflict_rows, record.error_rows) == (0, 0)
    rows = db_session.execute(
        select(
            RawBinCollection.collection_id,
            RawBinCollection.load_file_id,
            RawBinCollection.source_row,
            RawBinCollection.loaded_at,
        ).order_by(RawBinCollection.collection_id)
    ).all()
    assert [tuple(row) for row in rows] == [
        ("C1", record.id, 2, loaded_at),
        ("C2", record.id, 3, loaded_at),
    ]
    assert summary.loaded_at == loaded_at
    master_rows = db_session.execute(select(RawBin.load_file_id, RawBin.loaded_at)).all()
    assert all(load_id is not None and at == NOW for load_id, at in master_rows)


def test_cli_prints_summary_and_first_issues(
    db_session: Session, tmp_path: Path, master: None
) -> None:
    rows = [f"M{i:02d},B404,2026-11-28 00:00:00,1" for i in range(12)]
    path = write_csv(tmp_path / "measurements.csv", MEASUREMENT_HEADER, *rows)

    result = run_load(db_session, "measurements", path)

    assert result.code == 0
    lines = result.out.splitlines()
    assert lines[0] == (
        "measurements.csv(measurements) 적재 완료: 전체 12행, 적재 0, 중복 0, 충돌 0, 오류 12"
    )
    assert lines[1] == "문제 행 12건(처음 10건, 전체는 raw_load_issues):"
    assert lines[2] == "  2행 UNKNOWN_BIN bin_id: 기준(master)에 없는 수거함입니다."
    assert len(lines) == 12


def test_load_raw_content_rejects_bad_file_name(db_session: Session) -> None:
    with pytest.raises(RawLoadError):
        load_raw_content(db_session, RawKind.MASTER, "", MASTER_HEADER.encode(), NOW)


# ---- 값 파서 ----


@pytest.mark.parametrize(
    ("value", "expected"),
    [("0", "0"), ("100", "100"), ("80.5", "80.5"), ("+5", "5"), (".5", "0.5"), ("42.720", "42.72")],
)
def test_parse_pct_accepts_plain_numbers_in_range(value: str, expected: str) -> None:
    assert parse_pct(value) == Decimal(expected)


@pytest.mark.parametrize(
    "value", ["1e2", "80%", "1,000", "NaN", "Infinity", "-0.01", "100.001", "42.725", "", "--1"]
)
def test_parse_pct_rejects_other_values(value: str) -> None:
    with pytest.raises(InvalidValue):
        parse_pct(value)


@pytest.mark.parametrize(
    "value",
    ["2026-11-28", "2026-11-28T00:00:00", "2026-02-30 00:00:00", "2026-11-28 00:00:00+09:00"],
)
def test_parse_file_datetime_rejects_other_formats(value: str) -> None:
    with pytest.raises(InvalidValue, match="YYYY-MM-DD HH:mm:ss"):
        parse_file_datetime(value)


def test_issue_types_cover_spec() -> None:
    assert {t.value for t in IssueType} == {"DUPLICATE", "CONFLICT", "INVALID", "UNKNOWN_BIN"}


def test_conflict_reason_shows_existing_value(
    db_session: Session, tmp_path: Path, master: None
) -> None:
    load(
        db_session,
        RawKind.COLLECTIONS,
        write_csv(tmp_path / "c.csv", COLLECTION_HEADER, "C1,B001,2026-11-28 00:00:00"),
        NOW,
    )
    changed = write_csv(tmp_path / "c2.csv", COLLECTION_HEADER, "C1,B001,2026-11-28 00:00:01")

    summary = load(db_session, RawKind.COLLECTIONS, changed, NOW)

    [issue] = summary.issues
    assert (issue.issue_type, issue.column_name, issue.raw_value) == (
        IssueType.CONFLICT,
        "collected_at",
        "2026-11-28 00:00:01",
    )
    assert "기존 값 2026-11-28 00:00:00" in issue.reason and "기존 행을 유지" in issue.reason


def test_unique_violation_from_a_concurrent_load_is_retried(
    db_session: Session, tmp_path: Path, master: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """겹친 적재가 같은 ID를 먼저 넣어 고유 제약 위반이 나면 롤백하고 처음부터 다시 한다."""
    calls: list[int] = []
    original = loader._write

    def flaky_write(*args: Any, **kwargs: Any) -> Any:
        calls.append(1)
        if len(calls) == 1:
            raise IntegrityError("INSERT", {}, Exception(1062, "Duplicate entry"))
        return original(*args, **kwargs)

    monkeypatch.setattr(loader, "_write", flaky_write)
    path = write_csv(tmp_path / "m.csv", MEASUREMENT_HEADER, "M1,B001,2026-11-28 00:00:00,1")

    summary = load(db_session, RawKind.MEASUREMENTS, path, NOW)

    assert len(calls) == 2
    assert summary.inserted == 1
    assert row_counts(db_session)["raw_bin_measurements"] == 1
