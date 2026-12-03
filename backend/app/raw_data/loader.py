"""원본 CSV 적재(S6, 명세 2절·7.3절·7.5절). 콘솔 명령 `load-raw`가 부른다.

    uv run python -m app.cli load-raw --kind master <csv>
    uv run python -m app.cli load-raw --kind measurements <csv>   # 갱신 파일도 같은 종류로
    uv run python -m app.cli load-raw --kind collections <csv>

파일 수준 오류(`RawLoadError`, 아무것도 저장하지 않음)
- UTF-8로 읽을 수 없음(BOM은 허용), 헤더 행 없음, 헤더가 명세 2절 순서와 정확히 같지 않음,
  CSV 형식 오류, 이력 파일인데 기준(raw_bins)이 비어 있음(master를 먼저 적재).

행 규칙(입력 행마다 하나로 판정, 앞에서 걸린 것이 우선)
1. 값은 모두 문자열로 읽고 앞뒤 공백만 지운다(ID 앞자리 0은 그대로).
2. INVALID: 열 개수가 헤더와 다름, 필수값 공백, 길이 초과, `YYYY-MM-DD HH:mm:ss`가 아닌 시각(없는
   날짜 포함), 숫자가 아니거나 0~100 밖이거나 소수 셋째 자리 이하가 있는 fill_pct·threshold_pct.
   여러 열이 틀리면 첫 번째 열을 남긴다.
3. UNKNOWN_BIN: 이력 파일의 bin_id가 기준에 없음.
4. 같은 ID가 이미 있거나(DB) 같은 파일 앞에 나왔으면: 값이 같으면 DUPLICATE(한 번만 씀), 다르면
   CONFLICT(기존 행 유지). 수치는 값으로 비교한다(`80`과 `80.00`은 같음).
빈 줄은 행으로 세지 않는다. 문제 행은 `raw_load_issues`에 남기고 적재하지 않는다(원래 값이
`RAW_VALUE_MAX`자를 넘으면 잘라서 남긴다: 긴 값 하나 때문에 파일 전체가 실패하지 않게).

한 파일의 적재는 한 트랜잭션이다(파일 기록·원본 행·문제 행을 함께 커밋). 같은 종류·같은 내용
(SHA-256)의 파일을 이미 적재했으면 아무것도 쓰지 않고 건너뛴다(다시 적재해도 원본 행 수가 같음).
동시에 실행해 고유 제약 위반·잠금 충돌이 나면 롤백하고 처음부터 다시 한다(앞선 적재를 보고 판정).
50,000행도 1분 안에 끝나도록 원본 행과 문제 행을 묶어서(executemany) 넣는다.
"""

import csv
import hashlib
import io
import logging
import re
from collections.abc import Callable, Iterator
from dataclasses import dataclass, replace
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

from sqlalchemy import insert, select
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.orm import Session

from app.core.db import is_lock_conflict, retry_on_conflict
from app.core.ids import uuid7
from app.core.kst import format_kst_datetime, parse_kst_text
from app.raw_data.constants import (
    FILE_NAME_MAX,
    ID_MAX,
    NAME_MAX,
    PCT_MAX,
    PCT_MIN,
    PCT_SCALE,
    RAW_FILE_SPECS,
    TYPE_MAX,
    IssueType,
    LoadStatus,
    RawKind,
)
from app.raw_data.models import RAW_MODELS, RawBin, RawLoadFile, RawLoadIssue

logger = logging.getLogger(__name__)

INSERT_CHUNK_SIZE = 5_000
REASON_MAX = 255
# 문제 행에 남기는 원래 값의 최대 길이(넘으면 잘라 표시를 붙임). raw_load_issues.raw_value는 TEXT
# (65,535바이트)라 CSV 한 칸(최대 131,072자)을 그대로 넣으면 엄격 모드에서 파일 전체가 실패한다.
# utf8mb4는 글자당 최대 4바이트이므로 이 길이면 늘 들어간다.
RAW_VALUE_MAX = 2_000
RAW_VALUE_TRUNCATED = "…(잘림)"


class RawLoadError(Exception):
    """파일 전체를 적재하지 않는 오류. 아무것도 저장하지 않는다."""


# ---- 값 검사 ----


class InvalidValue(ValueError):
    """CSV 값 하나가 규칙에 맞지 않음(그 행은 INVALID)."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


# 부호와 소수점만 허용(지수 표기·천 단위 쉼표·단위 기호·NaN·Infinity는 숫자가 아님)
_NUMBER = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)")
_PCT_QUANTUM = Decimal(1).scaleb(-PCT_SCALE)


def _text(max_length: int) -> Callable[[str], str]:
    def parse(value: str) -> str:
        if len(value) > max_length:
            raise InvalidValue(f"{max_length}자 이하여야 합니다.")
        return value

    return parse


def parse_pct(value: str) -> Decimal:
    """0~100, 소수 둘째 자리까지의 숫자 문자열 -> `Decimal`. 아니면 `InvalidValue`."""
    if not _NUMBER.fullmatch(value):
        raise InvalidValue("숫자가 아닙니다.")
    number = Decimal(value)
    if not PCT_MIN <= number <= PCT_MAX:
        raise InvalidValue(f"{PCT_MIN}~{PCT_MAX} 범위를 벗어났습니다.")
    if number != number.quantize(_PCT_QUANTUM):
        raise InvalidValue(f"소수점 아래 {PCT_SCALE}자리까지만 쓸 수 있습니다.")
    return number


def parse_file_datetime(value: str) -> datetime:
    parsed = parse_kst_text(value)
    if parsed is None:
        raise InvalidValue("YYYY-MM-DD HH:mm:ss 형식의 시각이 아닙니다.")
    return parsed


_ID = _text(ID_MAX)
_COLUMN_PARSERS: dict[RawKind, tuple[Callable[[str], Any], ...]] = {
    RawKind.MASTER: (
        _ID,  # bin_id
        _text(NAME_MAX),  # bin_name
        _ID,  # zone_id
        _text(NAME_MAX),  # zone_name
        _text(TYPE_MAX),  # bin_type
        parse_pct,  # threshold_pct
    ),
    RawKind.MEASUREMENTS: (_ID, _ID, parse_file_datetime, parse_pct),
    RawKind.COLLECTIONS: (_ID, _ID, parse_file_datetime),
}
# 이력 파일에서 bin_id의 위치(헤더 기준). master는 기준 연결 검사를 하지 않는다.
_BIN_ID_INDEX = 1


def _display(value: Any) -> str:
    if isinstance(value, Decimal):
        return format(value.normalize(), "f")
    if isinstance(value, datetime):
        return format_kst_datetime(value)
    return str(value)


# ---- 파일 읽기 ----


@dataclass(frozen=True)
class _Record:
    line: int  # 헤더를 1행으로 센 CSV 줄 번호(이 행이 시작한 줄)
    values: list[str]


def _decode(content: bytes) -> str:
    try:
        return content.decode("utf-8-sig")  # 앞의 BOM은 지운다
    except UnicodeDecodeError:
        raise RawLoadError("UTF-8로 읽을 수 없는 파일입니다. UTF-8 CSV로 저장해 주세요.") from None


def _records(text: str, kind: RawKind) -> Iterator[_Record]:
    """헤더를 검사한 뒤 데이터 행을 돌려준다(빈 줄은 건너뜀)."""
    headers = RAW_FILE_SPECS[kind].headers
    reader = csv.reader(io.StringIO(text, newline=""))
    try:
        header = next(reader, None)
        if header is None:
            raise RawLoadError("헤더 행이 없습니다.")
        if tuple(header) != headers:
            raise RawLoadError(
                f"헤더가 명세와 다릅니다. 필요: {','.join(headers)} / 파일: {','.join(header)}"
            )
        line = reader.line_num
        for values in reader:
            start, line = line + 1, reader.line_num
            if values:
                yield _Record(start, values)
    except csv.Error as exc:
        raise RawLoadError(f"CSV 형식 오류({reader.line_num}행): {exc}") from None


# ---- 판정 ----


@dataclass(frozen=True)
class LoadIssue:
    source_row: int
    issue_type: IssueType
    column_name: str | None
    reason: str
    raw_value: str | None


@dataclass(frozen=True)
class _Seen:
    values: tuple[Any, ...]  # ID 다음 열들의 값
    line: int | None  # 같은 파일에서 처음 나온 줄(DB에 이미 있던 행은 None)


@dataclass
class _Plan:
    rows: list[tuple[int, list[Any]]]  # (줄 번호, 헤더 순서의 값)
    issues: list[LoadIssue]
    total: int = 0

    def count(self, issue_type: IssueType) -> int:
        return sum(1 for issue in self.issues if issue.issue_type is issue_type)


def _existing_rows(db: Session, kind: RawKind) -> dict[str, _Seen]:
    model = RAW_MODELS[kind]
    columns = [getattr(model, name) for name in RAW_FILE_SPECS[kind].headers]
    return {row[0]: _Seen(tuple(row[1:]), None) for row in db.execute(select(*columns))}


def _known_bin_ids(db: Session) -> set[str]:
    return set(db.scalars(select(RawBin.bin_id)))


def _parse_values(kind: RawKind, record: _Record) -> list[Any] | LoadIssue:
    headers = RAW_FILE_SPECS[kind].headers
    if len(record.values) != len(headers):
        reason = f"열 개수가 헤더와 다릅니다(헤더 {len(headers)}개, 이 행 {len(record.values)}개)."
        return LoadIssue(record.line, IssueType.INVALID, None, reason, ",".join(record.values))
    parsed: list[Any] = []
    for name, parse, raw in zip(headers, _COLUMN_PARSERS[kind], record.values, strict=True):
        value = raw.strip()
        try:
            if not value:
                raise InvalidValue("필수값이 비어 있습니다.")
            parsed.append(parse(value))
        except InvalidValue as exc:
            return LoadIssue(record.line, IssueType.INVALID, name, exc.reason, raw)
    return parsed


def _same_id_issue(
    kind: RawKind, record: _Record, key: str, values: tuple[Any, ...], previous: _Seen
) -> LoadIssue:
    headers = RAW_FILE_SPECS[kind].headers
    id_column = headers[0]
    where = "이미 적재된 행" if previous.line is None else f"이 파일 {previous.line}행"
    if values == previous.values:
        reason = f"같은 {id_column}·같은 값의 행이 있어 한 번만 씁니다({where})."
        return LoadIssue(record.line, IssueType.DUPLICATE, id_column, reason, key)
    pairs = zip(values, previous.values, strict=True)
    index = next(i for i, (new, old) in enumerate(pairs) if new != old)
    column = headers[index + 1]
    reason = (
        f"같은 {id_column}({key})의 {where}과 {column} 값이 다릅니다"
        f"(기존 값 {_display(previous.values[index])}). 기존 행을 유지합니다."
    )
    raw = record.values[index + 1]
    return LoadIssue(record.line, IssueType.CONFLICT, column, reason[:REASON_MAX], raw)


def _plan(db: Session, kind: RawKind, records: list[_Record]) -> _Plan:
    seen = _existing_rows(db, kind)
    known_bins = None if kind is RawKind.MASTER else _known_bin_ids(db)
    if known_bins is not None and not known_bins:
        raise RawLoadError("기준(master)이 비어 있습니다. master.csv를 먼저 적재하세요.")

    plan = _Plan(rows=[], issues=[])
    for record in records:
        plan.total += 1
        parsed = _parse_values(kind, record)
        if isinstance(parsed, LoadIssue):
            plan.issues.append(parsed)
            continue
        key, values = parsed[0], tuple(parsed[1:])
        if known_bins is not None and parsed[_BIN_ID_INDEX] not in known_bins:
            plan.issues.append(
                LoadIssue(
                    record.line,
                    IssueType.UNKNOWN_BIN,
                    "bin_id",
                    "기준(master)에 없는 수거함입니다.",
                    record.values[_BIN_ID_INDEX],
                )
            )
            continue
        previous = seen.get(key)
        if previous is not None:
            plan.issues.append(_same_id_issue(kind, record, key, values, previous))
            continue
        seen[key] = _Seen(values, record.line)
        plan.rows.append((record.line, parsed))
    return plan


# ---- 적재 ----


@dataclass(frozen=True)
class LoadSummary:
    kind: RawKind
    file_name: str
    loaded_at: datetime
    total_rows: int
    inserted: int
    duplicates: int
    conflicts: int
    errors: int  # INVALID + UNKNOWN_BIN
    # 같은 종류·같은 내용의 파일을 이미 적재해 건너뜀(아래 값은 그때의 기록)
    skipped: bool = False
    issues: tuple[LoadIssue, ...] = ()


def _summary_of(record: RawLoadFile, *, skipped: bool) -> LoadSummary:
    return LoadSummary(
        kind=RawKind(record.kind),
        file_name=record.file_name,
        loaded_at=record.loaded_at,
        total_rows=record.total_rows,
        inserted=record.inserted_rows,
        duplicates=record.duplicate_rows,
        conflicts=record.conflict_rows,
        errors=record.error_rows,
        skipped=skipped,
    )


def _find_same_content(db: Session, kind: RawKind, digest: str) -> RawLoadFile | None:
    query = (
        select(RawLoadFile)
        .where(RawLoadFile.kind == kind.value, RawLoadFile.content_sha256 == digest)
        .order_by(RawLoadFile.loaded_at, RawLoadFile.id)
        .limit(1)
    )
    return db.scalar(query)


def clip_raw_value(value: str | None) -> str | None:
    """문제 행의 원래 값을 `RAW_VALUE_MAX`자 이하로(넘으면 앞부분 + 잘림 표시)."""
    if value is None or len(value) <= RAW_VALUE_MAX:
        return value
    return value[: RAW_VALUE_MAX - len(RAW_VALUE_TRUNCATED)] + RAW_VALUE_TRUNCATED


def _insert_chunks(db: Session, table: Any, rows: list[dict[str, Any]]) -> None:
    for start in range(0, len(rows), INSERT_CHUNK_SIZE):
        db.execute(insert(table), rows[start : start + INSERT_CHUNK_SIZE])


def _write(
    db: Session, kind: RawKind, file_name: str, digest: str, plan: _Plan, now: datetime
) -> RawLoadFile:
    errors = plan.count(IssueType.INVALID) + plan.count(IssueType.UNKNOWN_BIN)
    record = RawLoadFile(
        id=uuid7(),
        kind=kind.value,
        file_name=file_name,
        content_sha256=digest,
        total_rows=plan.total,
        inserted_rows=len(plan.rows),
        duplicate_rows=plan.count(IssueType.DUPLICATE),
        conflict_rows=plan.count(IssueType.CONFLICT),
        error_rows=errors,
        loaded_at=now,
        status=(LoadStatus.COMPLETED_WITH_ISSUES if plan.issues else LoadStatus.COMPLETED).value,
    )
    db.add(record)
    db.flush()

    headers = RAW_FILE_SPECS[kind].headers
    rows = [
        {
            "id": uuid7(),
            "load_file_id": record.id,
            "source_row": line,
            "loaded_at": now,
            **dict(zip(headers, values, strict=True)),
        }
        for line, values in plan.rows
    ]
    _insert_chunks(db, RAW_MODELS[kind].__table__, rows)
    issues = [
        {
            "id": uuid7(),
            "load_file_id": record.id,
            "source_row": issue.source_row,
            "issue_type": issue.issue_type.value,
            "column_name": issue.column_name,
            "reason": issue.reason[:REASON_MAX],
            "raw_value": clip_raw_value(issue.raw_value),
        }
        for issue in plan.issues
    ]
    _insert_chunks(db, RawLoadIssue.__table__, issues)
    return record


def _is_load_conflict(exc: DBAPIError) -> bool:
    """겹친 적재가 같은 업무 키를 먼저 넣었거나(고유 제약 위반) 잠금 충돌이 난 경우."""
    return isinstance(exc, IntegrityError) or is_lock_conflict(exc)


def load_raw_content(
    db: Session, kind: RawKind, file_name: str, content: bytes, now: datetime
) -> LoadSummary:
    """CSV 내용을 한 트랜잭션으로 적재하고 커밋한다. 파일 수준 오류는 `RawLoadError`(롤백)."""
    if not file_name or len(file_name) > FILE_NAME_MAX:
        raise RawLoadError(f"파일 이름은 1~{FILE_NAME_MAX}자여야 합니다.")
    records = list(_records(_decode(content), kind))
    digest = hashlib.sha256(content).hexdigest()

    def run() -> LoadSummary:
        same = _find_same_content(db, kind, digest)
        if same is not None:
            db.rollback()  # 읽기만 했다
            return _summary_of(same, skipped=True)
        plan = _plan(db, kind, records)
        record = _write(db, kind, file_name, digest, plan, now)
        db.commit()
        return replace(_summary_of(record, skipped=False), issues=tuple(plan.issues))

    try:
        summary = retry_on_conflict(db, run, label="원본 적재", should_retry=_is_load_conflict)
    except RawLoadError:
        db.rollback()
        raise
    logger.info(
        "원본 적재: kind=%s file=%s skipped=%s total=%d inserted=%d duplicates=%d conflicts=%d "
        "errors=%d",
        kind.value,
        file_name,
        summary.skipped,
        summary.total_rows,
        summary.inserted,
        summary.duplicates,
        summary.conflicts,
        summary.errors,
    )
    return summary


def load_raw_file(db: Session, kind: RawKind, path: Path, now: datetime) -> LoadSummary:
    """파일을 읽어 적재한다. 저장하는 파일 이름은 경로의 마지막 이름(원래 파일명)이다."""
    try:
        content = path.read_bytes()
    except OSError as exc:
        raise RawLoadError(f"파일을 읽을 수 없습니다: {path} ({exc.strerror or exc})") from None
    return load_raw_content(db, kind, path.name, content, now)
