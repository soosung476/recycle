"""결과 행 검사·정규화·지문(명세 2절 자료형·결과 키, 3절, 7.3절, 8절 '결과 검증').

기준 기간(7.3절 '업로드 한 건에 기준 기간 하나'): 모든 데이터 행의 `period_start`·`period_end`를
읽는다. 값이 비었거나 형식이 틀리거나, 행마다 한 쌍이 다르거나, 시작이 정시가 아니거나 길이가
12시간이 아니면 400 `INVALID_PERIOD`와 처음 문제 행의 `row`·`field`다(아무것도 저장하지 않음).
첫 데이터 행의 기간 자체(정시·12시간)는 다른 행과의 비교보다 먼저 검사한다(그 행이 문제 행).
파일명·업로드 순서·현재 시각으로 기간을 추정하지 않는다.

행 검사(전체 행, 오류가 있어도 업로드는 저장하고 `valid: false`). 오류 하나는
{row, field, reason, value}이고 한 행의 여러 열 오류는 각각 센다(행 안에서는 헤더 열 순서).
- 모든 칸은 앞뒤 공백을 지우고, 빈 셀·빈 문자열은 빈값이다.
- 문자열 열(zone_id·zone_name·bin_id·bin_name·bin_type)은 필수이고 문자열 셀만 받는다. XLSX에서
  숫자 셀이면 'CSV를 텍스트로 다시 가져오세요'를 안내한다(앞자리 0 손실 방지). 길이는 원본 기준
  (raw_bins)과 같은 한도(ID·분류 50자, 이름 100자)다.
- bin_id는 raw_bins에 있어야 하고, zone_id는 그 수거함의 raw_bins zone_id와 같아야 한다.
- 시각은 `YYYY-MM-DD HH:mm:ss` 문자열 또는 XLSX 날짜·시간 셀만 받는다(`T`·날짜만·소수 초 문자열
  거부, 실제 달력 검사). 날짜·시간 셀은 가장 가까운 초로 반올림한 KST 값이다.
- 수치는 십진수 문자열 또는 XLSX 숫자 셀만 받고(불리언 셀·천 단위 쉼표·단위 기호·지수 표기 거부)
  소수 넷째 자리까지 허용한다.
- bin_latest: bin_type·threshold_pct(0~100) 필수, fill_pct는 빈값 또는 0~100, is_over_threshold는
  빈값 또는 0·1, measured_at·last_collected_at은 빈값 또는 period_end보다 앞선 시각.
  fill_pct·is_over_threshold·measured_at은 모두 비었거나(미확인, 0으로 바꾸지 않음) 모두 있어야
  하고, 있으면 is_over_threshold는 fill_pct > threshold_pct일 때만 1이다. measured_at과
  last_collected_at이 모두 있으면 measured_at이 더 늦어야 한다. 결과 키(기간 + bin_id) 중복은 뒤에
  나온 행의 bin_id 오류다.
- bin_hourly: hour_start 필수·정시·`period_start <= hour_start < period_end`, measurement_count·
  over_count는 0 이상 정수(값이 정수인 수: XLSX 3.0 허용, 3.5·'3.5' 거부), over_count <=
  measurement_count, avg_fill_pct 필수 0~100. 결과 키(기간 + bin_id + hour_start) 중복은 뒤에 나온
  행의 hour_start 오류다.

정규화 내용 지문(R-6): 행을 결과 키로 정렬하고, 시각은 KST 문자열, 수치는 같은 값이면 같은
문자열(`80` = `80.0` = XLSX 80), 빈값은 null로 직렬화한 SHA-256이다. 파일명·행 순서·형식은 넣지
않는다. 유효한 업로드에만 계산한다.
"""

import hashlib
import json
import math
import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any

from app.core.errors import BadRequestError, ErrorCode
from app.core.kst import KST, format_kst_datetime, in_range, parse_kst_text
from app.raw_data.constants import ID_MAX, NAME_MAX, TYPE_MAX
from app.results.constants import (
    NUMBER_SCALE,
    PERIOD_LENGTH,
    PREVIEW_ROWS,
    RESULT_HEADERS,
    VALUE_MAX,
    VALUE_TRUNCATED,
    ResultType,
)
from app.results.reader import DataRow, is_blank

PCT_MIN = Decimal(0)
PCT_MAX = Decimal(100)

REQUIRED = "필수값이 비어 있습니다."
TEXT_CELL = "문자열이 아닌 셀입니다. CSV를 텍스트로 다시 가져오세요."
ID_CELL = (
    "ID가 숫자 등 문자열이 아닌 셀입니다(앞자리 0이 사라질 수 있음). "
    "CSV를 텍스트로 다시 가져오세요(ID 열을 텍스트 형식으로 지정)."
)
DATETIME_FORMAT = "YYYY-MM-DD HH:mm:ss 문자열 또는 날짜·시간 셀이어야 합니다."
NOT_A_NUMBER = "숫자가 아닙니다(천 단위 쉼표·단위 기호·지수 표기는 쓸 수 없음)."
BOOLEAN_CELL = "불리언(TRUE/FALSE) 셀은 숫자로 쓸 수 없습니다."
TOO_MANY_DECIMALS = f"소수점 아래 {NUMBER_SCALE}자리까지만 쓸 수 있습니다."
UNCONFIRMED_GROUP = (
    "fill_pct·is_over_threshold·measured_at은 모두 비우거나(미확인) 모두 채워야 합니다."
)

# 부호와 소수점만 허용(지수 표기·천 단위 쉼표·단위 기호·NaN·Infinity는 숫자가 아님). ASCII 숫자만.
_DECIMAL = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)")


class CellInvalid(ValueError):
    """셀 값 하나가 규칙에 맞지 않음."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


# ---- 셀 값 ----


def clip(text: str | None) -> str | None:
    """값을 `VALUE_MAX`자 이하로(넘으면 앞부분 + 잘림 표시)."""
    if text is None or len(text) <= VALUE_MAX:
        return text
    return text[: VALUE_MAX - len(VALUE_TRUNCATED)] + VALUE_TRUNCATED


def raw_text(cell: Any) -> str | None:
    """오류에 남길 원래 값(빈 셀은 None, 문자열은 그대로)."""
    if cell is None:
        return None
    if isinstance(cell, str):
        return cell
    if isinstance(cell, bool):
        return "TRUE" if cell else "FALSE"
    if isinstance(cell, float):
        return repr(cell)
    if isinstance(cell, datetime):
        return cell.isoformat(sep=" ")
    return str(cell)


def round_to_second(value: datetime) -> datetime:
    """시간대가 있으면 KST로 바꾸고, 가장 가까운 초로 반올림한다(0.5초는 올림)."""
    if value.tzinfo is not None:
        value = value.astimezone(KST).replace(tzinfo=None)
    rounded = value.replace(microsecond=0)
    if value.microsecond >= 500_000:
        rounded += timedelta(seconds=1)
    return rounded


def parse_datetime_cell(cell: Any) -> datetime:
    """`YYYY-MM-DD HH:mm:ss` 문자열 또는 XLSX 날짜·시간 셀 -> KST 초 단위 `datetime`."""
    if isinstance(cell, datetime):
        return round_to_second(cell)
    if isinstance(cell, str):
        parsed = parse_kst_text(cell.strip())
        if parsed is not None:
            return parsed
    raise CellInvalid(DATETIME_FORMAT)


def _decimal_places(value: Decimal) -> int:
    """소수점 아래 유효 자릿수(끝의 0은 세지 않음: `80.00`은 0, `0.50`은 1)."""
    if value.is_zero():
        return 0
    _, digits, exponent = value.as_tuple()
    assert isinstance(exponent, int)  # 유한한 수만 들어온다
    places, index = -exponent, len(digits) - 1
    while places > 0 and digits[index] == 0:
        places, index = places - 1, index - 1
    return max(0, places)


def parse_number_cell(cell: Any) -> Decimal:
    """십진수 문자열 또는 XLSX 숫자 셀 -> `Decimal`(소수 넷째 자리까지). 아니면 `CellInvalid`."""
    if isinstance(cell, bool):
        raise CellInvalid(BOOLEAN_CELL)
    if isinstance(cell, int):
        value = Decimal(cell)
    elif isinstance(cell, float):
        if not math.isfinite(cell):
            raise CellInvalid(NOT_A_NUMBER)
        value = Decimal(repr(cell))  # 셀에 보이는 가장 짧은 십진 표기(55.17 -> 55.17)
    elif isinstance(cell, str) and _DECIMAL.fullmatch(cell.strip()):
        value = Decimal(cell.strip())
    else:
        raise CellInvalid(NOT_A_NUMBER)
    if _decimal_places(value) > NUMBER_SCALE:
        raise CellInvalid(TOO_MANY_DECIMALS)
    return value


def canonical_number(value: Decimal) -> str:
    """같은 값이면 같은 문자열(`80` = `80.0` = `80.00`, `-0` = `0`). 자릿수를 반올림하지 않는다."""
    if value.is_zero():
        return "0"
    sign, digits, exponent = value.as_tuple()
    assert isinstance(exponent, int)
    kept = list(digits)
    while exponent < 0 and len(kept) > 1 and kept[-1] == 0:
        kept.pop()
        exponent += 1
    return format(Decimal((sign, tuple(kept), exponent)), "f")


def is_integral(value: Decimal) -> bool:
    return _decimal_places(value) == 0


# ---- 기준 기간 ----


@dataclass(frozen=True)
class Period:
    start: datetime
    end: datetime
    row: int  # 첫 데이터 행 번호


def _invalid_period(row: int, field: str, message: str) -> BadRequestError:
    return BadRequestError(message, code=ErrorCode.INVALID_PERIOD, field=field, row=row)


def _period_cell(row: DataRow, index: int, field: str) -> datetime:
    cell = row.cells[index]
    if is_blank(cell):
        raise _invalid_period(row.line, field, f"{field} 값이 비어 있습니다.")
    try:
        return parse_datetime_cell(cell)
    except CellInvalid:
        raise _invalid_period(row.line, field, f"{field}는 {DATETIME_FORMAT}") from None


def _check_period_shape(period: Period) -> None:
    """정시 시작(아니면 field period_start)·12시간(아니면 field period_end). 행은 그 기간의 행."""
    if period.start.minute or period.start.second:
        raise _invalid_period(
            period.row, "period_start", "period_start는 정시(분·초 0)여야 합니다."
        )
    if period.end - period.start != PERIOD_LENGTH:
        raise _invalid_period(
            period.row, "period_end", "period_end는 period_start + 12시간이어야 합니다."
        )


def read_period(rows: Sequence[DataRow]) -> Period:
    """모든 데이터 행의 기간이 한 쌍이고 정시 시작·12시간인지 확인해 기준 기간을 정한다.

    첫 데이터 행의 기간 자체(정시·12시간)를 먼저 검사하므로, 그 기간이 틀리면 다른 행과 달라도
    오류 행은 첫 데이터 행이다.
    """
    first: Period | None = None
    for row in rows:
        start = _period_cell(row, 0, "period_start")
        end = _period_cell(row, 1, "period_end")
        if first is None:
            first = Period(start, end, row.line)
            _check_period_shape(first)
            continue
        for field, value, expected in (
            ("period_start", start, first.start),
            ("period_end", end, first.end),
        ):
            if value != expected:
                raise _invalid_period(
                    row.line,
                    field,
                    f"{field}가 {first.row}행({format_kst_datetime(expected)})과 다릅니다. "
                    "한 파일에는 기준 기간 하나만 둘 수 있습니다.",
                )
    assert first is not None  # 데이터 행이 없으면 파일을 읽을 때 EMPTY_FILE
    return first


# ---- 행 검사 ----


@dataclass(frozen=True)
class RowError:
    row: int
    field: str | None  # 열 개수 오류는 None
    reason: str
    value: str | None  # 원래 값(2,000자에서 자름), 빈 칸은 None


class _RowCheck:
    """한 행의 칸을 검사하면서 정규화 값(미리보기·지문)과 오류를 모은다."""

    def __init__(self, row: DataRow, headers: Sequence[str], period: Period) -> None:
        self.row = row
        self.period = period
        self.cells = dict(zip(headers, row.cells, strict=True))
        # 정규화 문자열(검사에 실패한 칸은 공백만 지운 원래 값, 빈값은 None)
        self.values: dict[str, str | None] = {}
        self.errors: list[RowError] = []

    def fail(self, name: str | None, reason: str, value: str | None = None) -> None:
        if name is not None and value is None:
            value = raw_text(self.cells[name])
        self.errors.append(RowError(self.row.line, name, reason, clip(value)))

    def blank(self, name: str) -> bool:
        return is_blank(self.cells[name])

    def show_raw(self, name: str) -> None:
        cell = self.cells[name]
        shown = (
            None if is_blank(cell) else cell.strip() if isinstance(cell, str) else raw_text(cell)
        )
        self.values[name] = clip(shown)

    def _parse[T](
        self, name: str, parse: Callable[[Any], T], show: Callable[[T], str], *, required: bool
    ) -> T | None:
        if self.blank(name):
            self.values[name] = None
            if required:
                self.fail(name, REQUIRED)
            return None
        try:
            value = parse(self.cells[name])
        except CellInvalid as exc:
            self.show_raw(name)
            self.fail(name, exc.reason)
            return None
        self.values[name] = clip(show(value))
        return value

    def text(self, name: str, max_length: int, *, id_column: bool = False) -> str | None:
        def parse(cell: Any) -> str:
            if not isinstance(cell, str):
                raise CellInvalid(ID_CELL if id_column else TEXT_CELL)
            value = cell.strip()
            if len(value) > max_length:
                raise CellInvalid(f"{max_length}자 이하여야 합니다.")
            return value

        return self._parse(name, parse, str, required=True)

    def when(self, name: str, *, required: bool) -> datetime | None:
        return self._parse(name, parse_datetime_cell, format_kst_datetime, required=required)

    def pct(self, name: str, *, required: bool) -> Decimal | None:
        def parse(cell: Any) -> Decimal:
            value = parse_number_cell(cell)
            if not PCT_MIN <= value <= PCT_MAX:
                raise CellInvalid("0~100 범위를 벗어났습니다.")
            return value

        return self._parse(name, parse, canonical_number, required=required)

    def count(self, name: str) -> Decimal | None:
        def parse(cell: Any) -> Decimal:
            value = parse_number_cell(cell)
            if value < 0 or not is_integral(value):
                raise CellInvalid("0 이상 정수여야 합니다.")
            return value

        return self._parse(name, parse, canonical_number, required=True)

    def flag(self, name: str) -> Decimal | None:
        def parse(cell: Any) -> Decimal:
            value = parse_number_cell(cell)
            if value not in (0, 1):
                raise CellInvalid("0 또는 1이어야 합니다.")
            return value

        return self._parse(name, parse, canonical_number, required=False)


Key = tuple[Any, ...]
# 행 검사 함수: 결과 키(검사를 통과한 키 열만으로 만들 수 있으면)를 돌려준다
RowChecker = Callable[[_RowCheck, Mapping[str, str]], Key | None]


def _common(c: _RowCheck, bins: Mapping[str, str]) -> str | None:
    """기간·구역·수거함 열. 수거함 ID(검사를 통과했으면)를 돌려준다."""
    c.when("period_start", required=True)  # 기간은 이미 확인했다(정규화 값만 남김)
    c.when("period_end", required=True)
    zone_id = c.text("zone_id", ID_MAX, id_column=True)
    c.text("zone_name", NAME_MAX)
    bin_id = c.text("bin_id", ID_MAX, id_column=True)
    c.text("bin_name", NAME_MAX)
    if bin_id is not None:
        if bin_id not in bins:
            c.fail("bin_id", "기준(master)에 없는 수거함입니다.")
        elif zone_id is not None and bins[bin_id] != zone_id:
            c.fail("zone_id", f"수거함 {bin_id}의 기준 구역({bins[bin_id]})과 다릅니다.")
    return bin_id


def _check_latest(c: _RowCheck, bins: Mapping[str, str]) -> Key | None:
    bin_id = _common(c, bins)
    c.text("bin_type", TYPE_MAX)
    measured_at = c.when("measured_at", required=False)
    collected_at = c.when("last_collected_at", required=False)
    fill = c.pct("fill_pct", required=False)
    threshold = c.pct("threshold_pct", required=True)
    is_over = c.flag("is_over_threshold")

    for name, value in (("measured_at", measured_at), ("last_collected_at", collected_at)):
        if value is not None and value >= c.period.end:
            c.fail(name, "period_end보다 앞선 시각이어야 합니다.")
    group = ("fill_pct", "is_over_threshold", "measured_at")
    if any(not c.blank(name) for name in group):
        for name in group:
            if c.blank(name):
                c.fail(name, UNCONFIRMED_GROUP)
    if fill is not None and threshold is not None and is_over is not None:
        expected = 1 if fill > threshold else 0
        if is_over != expected:
            c.fail(
                "is_over_threshold",
                f"fill_pct > threshold_pct이면 1, 아니면 0이어야 합니다(기대 값 {expected}).",
            )
    if measured_at is not None and collected_at is not None and measured_at <= collected_at:
        c.fail("measured_at", "last_collected_at보다 늦은 시각이어야 합니다.")
    return None if bin_id is None else (bin_id,)


def _check_hourly(c: _RowCheck, bins: Mapping[str, str]) -> Key | None:
    bin_id = _common(c, bins)
    hour_start = c.when("hour_start", required=True)
    measured = c.count("measurement_count")
    over = c.count("over_count")
    c.pct("avg_fill_pct", required=True)

    if hour_start is not None:
        if hour_start.minute or hour_start.second:
            c.fail("hour_start", "정시(분·초 0)여야 합니다.")
            hour_start = None
        elif not in_range(hour_start, c.period.start, c.period.end):
            c.fail("hour_start", "period_start 이상 period_end 미만이어야 합니다.")
            hour_start = None
    if measured is not None and over is not None and over > measured:
        c.fail("over_count", "measurement_count 이하여야 합니다.")
    if bin_id is None or hour_start is None:
        return None
    return (bin_id, hour_start)


@dataclass(frozen=True)
class _ResultRules:
    check: RowChecker
    key_columns: tuple[str, ...]  # 결과 키(기간 열 다음), 중복 오류는 마지막 열에
    duplicate_field: str


_RULES: dict[ResultType, _ResultRules] = {
    ResultType.BIN_LATEST: _ResultRules(_check_latest, ("bin_id",), "bin_id"),
    ResultType.BIN_HOURLY: _ResultRules(_check_hourly, ("bin_id", "hour_start"), "hour_start"),
}


@dataclass(frozen=True)
class ValidationResult:
    period: Period
    row_count: int
    errors: list[RowError]  # 파일 행 순서(행 안에서는 헤더 열 순서)
    preview: list[dict[str, str | None]]  # 데이터 앞 10행의 정규화 값
    fingerprint: str | None  # 유효할 때만
    # 모든 행의 정규화 값(파일 행 순서). 유효하면 반영할 때 집계 행으로 바꾼다.
    rows: list[dict[str, str | None]]


def _fingerprint(
    result_type: ResultType, rows: list[dict[str, str | None]], key_columns: Sequence[str]
) -> str:
    headers = RESULT_HEADERS[result_type]
    order = ("period_start", "period_end", *key_columns)
    ordered = sorted(rows, key=lambda values: tuple(values[name] or "" for name in order))
    payload = {
        "result_type": result_type.value,
        "headers": list(headers),
        "rows": [[values[name] for name in headers] for values in ordered],
    }
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def validate_result(
    result_type: ResultType, rows: Sequence[DataRow], bins: Mapping[str, str]
) -> ValidationResult:
    """기준 기간을 정하고(문제가 있으면 400 `INVALID_PERIOD`) 모든 행을 검사한다.

    `bins`는 raw_bins의 {bin_id: zone_id}다.
    """
    period = read_period(rows)
    headers = RESULT_HEADERS[result_type]
    rules = _RULES[result_type]
    column_order = {name: index for index, name in enumerate(headers)}

    errors: list[RowError] = []
    normalized: list[dict[str, str | None]] = []
    first_rows: dict[Key, int] = {}
    for row in rows:
        check = _RowCheck(row, headers, period)
        if row.width is not None:
            for name in headers:
                check.show_raw(name)
            check.fail(
                None,
                f"열 개수가 헤더와 다릅니다(헤더 {len(headers)}개, 이 행 {row.width}개).",
                ",".join(raw_text(cell) or "" for cell in row.cells),
            )
        else:
            key = rules.check(check, bins)
            if key is not None:
                if key in first_rows:
                    check.fail(
                        rules.duplicate_field,
                        f"결과 키(기간·{'·'.join(rules.key_columns)})가 {first_rows[key]}행과 "
                        "중복됩니다.",
                    )
                else:
                    first_rows[key] = row.line
        check.errors.sort(key=lambda error: column_order.get(error.field or "", -1))
        errors.extend(check.errors)
        normalized.append(check.values)

    fingerprint = None if errors else _fingerprint(result_type, normalized, rules.key_columns)
    preview = [{name: values.get(name) for name in headers} for values in normalized[:PREVIEW_ROWS]]
    return ValidationResult(
        period=period,
        row_count=len(rows),
        errors=errors,
        preview=preview,
        fingerprint=fingerprint,
        rows=normalized,
    )
