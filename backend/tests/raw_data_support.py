"""원본 데이터 테스트 공통 도구: 임시 CSV 작성, 적재 실행, 원본 행·문제 행 조회."""

import io
from contextlib import nullcontext
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.cli import Console, main
from app.raw_data.constants import RawKind
from app.raw_data.loader import LoadSummary, load_raw_file
from app.raw_data.models import (
    RawBin,
    RawBinCollection,
    RawBinMeasurement,
    RawLoadFile,
    RawLoadIssue,
)

MASTER_HEADER = "bin_id,bin_name,zone_id,zone_name,bin_type,threshold_pct"
MEASUREMENT_HEADER = "measurement_id,bin_id,measured_at,fill_pct"
COLLECTION_HEADER = "collection_id,bin_id,collected_at"

# 작은 기준 목록: 같은 이름의 구역 2개(PZ002·PZ005), 앞자리 0 ID(0012)
MASTER_ROWS = (
    "B001,금촌 실습 1호,PZ001,금촌2동 행정복지센터,종이팩,80",
    "B002,금촌 실습 2호,PZ001,금촌2동 행정복지센터,종이팩,90",
    "B007,운정 Alpha Bin,PZ002,운정1동 행정복지센터,투명페트병,75",
    "0012,운정 실습 12호,PZ005,운정1동 행정복지센터,종이팩,85.5",
)


def write_csv(path: Path, header: str, *rows: str, bom: bool = False, newline: str = "\n") -> Path:
    text = newline.join([header, *rows]) + newline
    path.write_bytes((b"\xef\xbb\xbf" if bom else b"") + text.encode("utf-8"))
    return path


@dataclass(frozen=True)
class Run:
    code: int
    out: str
    err: str


def run_load(db: Session, kind: str, path: Path | str) -> Run:
    """콘솔 명령 `load-raw`를 테스트 트랜잭션 안에서 실행한다."""
    out, err = io.StringIO(), io.StringIO()
    console = Console(env={}, interactive=False, out=out, err=err)
    code = main(
        ["load-raw", "--kind", kind, str(path)],
        session_factory=lambda: nullcontext(db),
        console=console,
    )
    return Run(code, out.getvalue(), err.getvalue())


def load(db: Session, kind: RawKind, path: Path, now: datetime) -> LoadSummary:
    """적재 시각을 정해 적재한다."""
    return load_raw_file(db, kind, path, now)


def load_master(db: Session, tmp_path: Path, now: datetime, *rows: str) -> LoadSummary:
    path = write_csv(tmp_path / "master.csv", MASTER_HEADER, *(rows or MASTER_ROWS))
    return load(db, RawKind.MASTER, path, now)


def row_counts(db: Session) -> dict[str, int]:
    return {
        model.__tablename__: int(db.scalar(select(func.count()).select_from(model)) or 0)
        for model in (RawBin, RawBinMeasurement, RawBinCollection, RawLoadFile, RawLoadIssue)
    }


def issues(db: Session) -> list[tuple[int, str, str | None, Any]]:
    """문제 행(줄 번호순): (줄 번호, 종류, 열 이름, 원래 값)."""
    rows = db.execute(
        select(
            RawLoadIssue.source_row,
            RawLoadIssue.issue_type,
            RawLoadIssue.column_name,
            RawLoadIssue.raw_value,
        ).order_by(RawLoadIssue.source_row, RawLoadIssue.id)
    ).all()
    return [tuple(row) for row in rows]


def measurements(db: Session) -> dict[str, RawBinMeasurement]:
    query = select(RawBinMeasurement).execution_options(populate_existing=True)
    return {row.measurement_id: row for row in db.scalars(query)}
