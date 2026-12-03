"""결과 파일 읽기(명세 8절 '파일 읽기', 2절 결과 헤더, 3절 'Excel로 변환할 때 ID와 날짜 보존').

파일 수준 오류는 모두 400이고 `field: file`이다(아무것도 저장하지 않는다).
- 확장자가 `.xlsx`·`.csv`가 아님: `UNSUPPORTED_FILE_TYPE`
- 깨진 XLSX, UTF-8(BOM 허용)이 아닌 CSV, CSV 형식 오류: `FILE_READ_ERROR`
- XLSX에 `result` 시트가 없음: `RESULT_SHEET_MISSING`
- 첫 행 헤더가 결과 종류의 헤더(명세 2절 순서)와 같지 않음: `INVALID_HEADER`(메시지에 기대 헤더).
  헤더 칸은 앞뒤 공백만 지우고 비교하며, XLSX 오른쪽 끝의 빈 열은 무시한다.
- 헤더 아래 데이터 행이 없음: `EMPTY_FILE`

셀 값은 바꾸지 않고 돌려준다(검사·정규화는 `app.results.validation`). CSV 값은 모두 문자열이고,
XLSX 값은 openpyxl이 읽은 저장 값(문자열·숫자·불리언·날짜·시간·None)이다(수식은 저장된 계산값).
- 행 번호는 헤더를 1행으로 센 시트·CSV 행 번호다(CSV에서 따옴표 안 줄바꿈이 있으면 그 행이 시작한
  줄).
- 모든 칸이 비었거나 공백뿐인 행(완전히 빈 행)은 데이터 행으로 세지 않는다.
- 데이터 행의 칸은 헤더 개수에 맞춘다. CSV 행의 열 개수가 헤더와 다르거나 XLSX 행의 헤더 오른쪽
  칸에 값이 있으면 `width`에 실제 열 개수를 남긴다(행 오류로 보고).
- XLSX 내보내기 시각은 문서 속성(`docProps/core.xml`)의 수정 시각(없으면 작성 시각)을 KST로 바꾼
  값이다. 확인할 수 없으면 None이다.
"""

import csv
import io
import logging
import zipfile
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import PurePosixPath
from typing import Any
from xml.etree.ElementTree import ParseError

from openpyxl import load_workbook
from openpyxl.worksheet._read_only import ReadOnlyWorksheet
from openpyxl.xml.functions import fromstring

from app.core.errors import BadRequestError, ErrorCode
from app.core.kst import KST
from app.results.constants import RESULT_HEADERS, RESULT_SHEET, FileFormat, ResultType

logger = logging.getLogger(__name__)

FILE_FIELD = "file"
_EXTENSIONS = {".xlsx": FileFormat.XLSX, ".csv": FileFormat.CSV}
_CORE_PROPERTIES = "docProps/core.xml"
_CORE_PROPERTIES_MAX = 1_000_000  # 문서 속성 XML이 이보다 크면 읽지 않는다
_DCTERMS = "{http://purl.org/dc/terms/}"


@dataclass(frozen=True)
class DataRow:
    line: int  # 헤더를 1행으로 센 행 번호
    cells: tuple[Any, ...]  # 헤더 개수에 맞춘 원래 값(모자란 칸은 None)
    width: int | None = None  # 열 개수가 헤더와 다르면 그 행의 실제 열 개수


@dataclass(frozen=True)
class ResultSheet:
    file_format: FileFormat
    rows: list[DataRow]  # 데이터 행(완전히 빈 행 제외), 파일 순서
    exported_at: datetime | None


def _file_error(code: ErrorCode, message: str | None = None) -> BadRequestError:
    return BadRequestError(message, code=code, field=FILE_FIELD)


def base_name(file_name: str) -> str:
    """브라우저·도구가 경로를 붙여 보내도 마지막 이름(원래 파일명)만 쓴다."""
    return PurePosixPath(file_name.replace("\\", "/")).name


def file_format_of(file_name: str) -> FileFormat:
    """확장자(대소문자 무시)로 형식을 정한다. 다른 확장자는 400 `UNSUPPORTED_FILE_TYPE`."""
    file_format = _EXTENSIONS.get(PurePosixPath(file_name).suffix.lower())
    if file_format is None:
        raise _file_error(ErrorCode.UNSUPPORTED_FILE_TYPE)
    return file_format


def is_blank(cell: Any) -> bool:
    """빈 셀(None)과 빈 문자열·공백뿐인 문자열은 빈값이다."""
    return cell is None or (isinstance(cell, str) and not cell.strip())


def _header_names(cells: Iterable[Any]) -> list[str | None]:
    return [cell.strip() if isinstance(cell, str) else None for cell in cells]


def _check_header(found: Sequence[str | None], result_type: ResultType) -> int:
    expected = RESULT_HEADERS[result_type]
    if tuple(found) != expected:
        raise _file_error(
            ErrorCode.INVALID_HEADER,
            f"첫 행 헤더가 {result_type.value} 결과 헤더와 다릅니다. "
            f"필요한 헤더(이 순서): {','.join(expected)}",
        )
    return len(expected)


# ---- CSV ----


def _read_csv(content: bytes, result_type: ResultType) -> list[DataRow]:
    try:
        text = content.decode("utf-8-sig")  # 앞의 BOM은 지운다
    except UnicodeDecodeError:
        raise _file_error(
            ErrorCode.FILE_READ_ERROR,
            "UTF-8로 읽을 수 없는 CSV입니다. UTF-8(BOM 허용) CSV로 저장해 다시 선택하세요.",
        ) from None
    reader = csv.reader(io.StringIO(text, newline=""))
    rows: list[DataRow] = []
    try:
        header = next(reader, None)
        width = _check_header(_header_names(header or ()), result_type)
        line = reader.line_num
        for values in reader:
            start, line = line + 1, reader.line_num
            if all(is_blank(value) for value in values):
                continue
            cells = tuple(values[:width]) + (None,) * (width - len(values))
            rows.append(DataRow(start, cells, None if len(values) == width else len(values)))
    except csv.Error:
        raise _file_error(
            ErrorCode.FILE_READ_ERROR, f"CSV 형식이 올바르지 않습니다({reader.line_num}행)."
        ) from None
    return rows


# ---- XLSX ----


def _trim_right(cells: Sequence[Any]) -> list[Any]:
    """오른쪽 끝의 빈 칸을 뺀다."""
    end = len(cells)
    while end and is_blank(cells[end - 1]):
        end -= 1
    return list(cells[:end])


def _read_error() -> BadRequestError:
    return _file_error(
        ErrorCode.FILE_READ_ERROR,
        "XLSX 파일을 읽을 수 없습니다(손상되었거나 XLSX 형식이 아님). "
        "파일을 다시 저장해 선택하세요.",
    )


def _xlsx_rows(content: bytes) -> list[tuple[Any, ...]]:
    """`result` 시트의 모든 행(1행부터, 빠진 행은 빈 튜플). 값만 읽는다."""
    try:
        workbook = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
    except Exception:  # 손상된 압축·XML 등 openpyxl이 내는 여러 종류의 예외를 모두 읽기 오류로
        logger.info("XLSX 열기 실패", exc_info=True)
        raise _read_error() from None
    try:
        if RESULT_SHEET not in workbook.sheetnames:
            raise _file_error(ErrorCode.RESULT_SHEET_MISSING)
        sheet = workbook[RESULT_SHEET]
        if not isinstance(sheet, ReadOnlyWorksheet):  # 같은 이름의 차트 시트
            raise _file_error(ErrorCode.RESULT_SHEET_MISSING)
        # 시트의 크기 기록(dimension)이 틀려도 모든 행을 읽도록 기록을 쓰지 않는다.
        sheet.reset_dimensions()
        return [tuple(row) for row in sheet.iter_rows(values_only=True)]
    except BadRequestError:
        raise
    except Exception:  # 시트 XML을 읽는 중의 오류(지연 읽기)
        logger.info("XLSX 시트 읽기 실패", exc_info=True)
        raise _read_error() from None
    finally:
        workbook.close()


def _read_xlsx(content: bytes, result_type: ResultType) -> list[DataRow]:
    sheet_rows = _xlsx_rows(content)
    header = _trim_right(sheet_rows[0]) if sheet_rows else []
    width = _check_header(_header_names(header), result_type)
    rows: list[DataRow] = []
    for line, cells in enumerate(sheet_rows[1:], start=2):
        if all(is_blank(cell) for cell in cells):
            continue
        used = len(_trim_right(cells))
        padded = tuple(cells[:width]) + (None,) * (width - len(cells))
        rows.append(DataRow(line, padded, used if used > width else None))
    return rows


def _parse_w3cdtf(text: str) -> datetime | None:
    try:
        value = datetime.fromisoformat(text.strip())
    except ValueError:
        return None
    if value.tzinfo is None:  # 문서 속성 시각은 UTC로 쓴다(W3CDTF)
        value = value.replace(tzinfo=UTC)
    return value.astimezone(KST).replace(tzinfo=None, microsecond=0)


def xlsx_exported_at(content: bytes) -> datetime | None:
    """XLSX 문서 속성의 수정 시각(없으면 작성 시각)을 KST로. 확인할 수 없으면 None."""
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            info = archive.getinfo(_CORE_PROPERTIES)
            if info.file_size > _CORE_PROPERTIES_MAX:
                return None
            root = fromstring(archive.read(info))
    except (KeyError, OSError, ValueError, zipfile.BadZipFile, ParseError):
        return None
    for name in ("modified", "created"):
        element = root.find(_DCTERMS + name)
        if element is not None and element.text:
            parsed = _parse_w3cdtf(element.text)
            if parsed is not None:
                return parsed
    return None


def read_result_file(
    content: bytes, file_format: FileFormat, result_type: ResultType
) -> ResultSheet:
    """파일을 읽어 헤더를 검사하고 데이터 행을 돌려준다. 파일 수준 오류는 400(`field: file`)."""
    if file_format is FileFormat.XLSX:
        rows = _read_xlsx(content, result_type)
        exported_at = xlsx_exported_at(content)
    else:
        rows = _read_csv(content, result_type)
        exported_at = None
    if not rows:
        raise _file_error(ErrorCode.EMPTY_FILE)
    return ResultSheet(file_format=file_format, rows=rows, exported_at=exported_at)
