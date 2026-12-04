"""오류 계약(명세 8절): 오류 코드표, 앱 공통 예외, 오류 응답 스키마, 예외 처리기.

- 오류 응답은 `{code, message}`이고, 고칠 수 있는 오류에는 `field` 또는 `row`를 붙인다.
- 입력 검증 실패(`RequestValidationError`)는 422 대신 400이며, 입력 원문·비밀번호를 담지 않는다.
- 처리되지 않은 예외는 500 `{code: "INTERNAL_ERROR", message, trace_id}`만 준다
  (`app.core.middleware.RequestContextMiddleware`가 처리하고 로그에만 상세를 남긴다).
- DB 잠금 충돌(교착·잠금 대기 초과·스냅숏 뒤에 바뀐 행, `app.core.db.is_lock_conflict`)은 다시
  시도하면 되므로 500 대신 409 `CONCURRENT_UPDATE`로 답한다(트랜잭션은 롤백되어 바뀐 것이 없다).

`ERROR_CATALOG`가 API 명세서의 오류 코드표다. 이후 스토리는 코드를 여기에 추가하고
`BadRequestError`·`ConflictError` 등에 `code=`로 넘긴다. HTTP 상태는 항상 코드표에서 정한다.
"""

import logging
import re
from dataclasses import dataclass
from enum import StrEnum
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy.exc import OperationalError
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.db import db_error_code, is_lock_conflict

logger = logging.getLogger(__name__)


class ErrorCode(StrEnum):
    VALIDATION_ERROR = "VALIDATION_ERROR"
    INVALID_DATETIME = "INVALID_DATETIME"
    INVALID_RANGE = "INVALID_RANGE"
    BAD_REQUEST = "BAD_REQUEST"
    UNAUTHORIZED = "UNAUTHORIZED"
    FORBIDDEN = "FORBIDDEN"
    NOT_FOUND = "NOT_FOUND"
    METHOD_NOT_ALLOWED = "METHOD_NOT_ALLOWED"
    CONFLICT = "CONFLICT"
    CONCURRENT_UPDATE = "CONCURRENT_UPDATE"
    INTERNAL_ERROR = "INTERNAL_ERROR"
    DB_UNAVAILABLE = "DB_UNAVAILABLE"
    # 인증·내 정보(스토리 ②)
    CURRENT_PASSWORD_MISMATCH = "CURRENT_PASSWORD_MISMATCH"
    INVALID_CREDENTIALS = "INVALID_CREDENTIALS"
    PASSWORD_CHANGE_REQUIRED = "PASSWORD_CHANGE_REQUIRED"
    PASSWORD_CHANGE_NOT_REQUIRED = "PASSWORD_CHANGE_NOT_REQUIRED"
    ORIGIN_NOT_ALLOWED = "ORIGIN_NOT_ALLOWED"
    DUPLICATE_LOGIN_ID = "DUPLICATE_LOGIN_ID"
    DUPLICATE_EMAIL = "DUPLICATE_EMAIL"
    # 권한·메뉴(스토리 ③)
    MENU_FIXED = "MENU_FIXED"
    MENU_AREA_MISMATCH = "MENU_AREA_MISMATCH"
    PARENT_MENU_NOT_ASSIGNABLE = "PARENT_MENU_NOT_ASSIGNABLE"
    ACTION_NOT_AVAILABLE = "ACTION_NOT_AVAILABLE"
    INVALID_DELEGATION = "INVALID_DELEGATION"
    DUPLICATE_DELEGATION = "DUPLICATE_DELEGATION"
    # 관리자 회원 관리(스토리 ④)
    LAST_SUPER_ADMIN = "LAST_SUPER_ADMIN"
    ROLE_NOT_ASSIGNABLE = "ROLE_NOT_ASSIGNABLE"
    # 원본 데이터·담당 구역(스토리 ⑤)
    INVALID_NUMBER_RANGE = "INVALID_NUMBER_RANGE"
    ZONE_ASSIGNMENT_NOT_ALLOWED = "ZONE_ASSIGNMENT_NOT_ALLOWED"
    # 결과 파일 업로드·대기 묶음(스토리 ⑥-1)
    UNSUPPORTED_FILE_TYPE = "UNSUPPORTED_FILE_TYPE"
    FILE_READ_ERROR = "FILE_READ_ERROR"
    RESULT_SHEET_MISSING = "RESULT_SHEET_MISSING"
    INVALID_HEADER = "INVALID_HEADER"
    EMPTY_FILE = "EMPTY_FILE"
    INVALID_PERIOD = "INVALID_PERIOD"
    PERIOD_MISMATCH = "PERIOD_MISMATCH"
    BATCH_NOT_FOUND = "BATCH_NOT_FOUND"
    RATE_LIMITED = "RATE_LIMITED"
    # 결과 묶음 반영(스토리 ⑥-2)
    BATCH_NOT_READY = "BATCH_NOT_READY"
    FILE_TOO_LARGE = "FILE_TOO_LARGE"
    # 수거함 목록·상세·점검 요청(스토리 ⑦-2)
    BIN_NOT_FOUND = "BIN_NOT_FOUND"
    INSPECTION_REQUEST_OPEN = "INSPECTION_REQUEST_OPEN"
    # 관리자 조치 요청 관리(스토리 ⑧)
    INSPECTION_REQUEST_NOT_FOUND = "INSPECTION_REQUEST_NOT_FOUND"
    INSPECTION_VERSION_CONFLICT = "INSPECTION_VERSION_CONFLICT"
    INSPECTION_INVALID_TRANSITION = "INSPECTION_INVALID_TRANSITION"


@dataclass(frozen=True)
class ErrorSpec:
    status: int
    message: str


ERROR_CATALOG: dict[ErrorCode, ErrorSpec] = {
    ErrorCode.VALIDATION_ERROR: ErrorSpec(400, "입력값이 올바르지 않습니다."),
    ErrorCode.INVALID_DATETIME: ErrorSpec(400, "YYYY-MM-DD HH:mm:ss 형식으로 입력하세요."),
    ErrorCode.INVALID_RANGE: ErrorSpec(400, "시작 시각은 종료 시각보다 앞서야 합니다."),
    ErrorCode.BAD_REQUEST: ErrorSpec(400, "잘못된 요청입니다."),
    ErrorCode.UNAUTHORIZED: ErrorSpec(401, "로그인이 필요합니다."),
    ErrorCode.FORBIDDEN: ErrorSpec(403, "권한이 없습니다."),
    ErrorCode.NOT_FOUND: ErrorSpec(404, "대상을 찾을 수 없습니다."),
    ErrorCode.METHOD_NOT_ALLOWED: ErrorSpec(405, "허용되지 않는 요청 방식입니다."),
    ErrorCode.CONFLICT: ErrorSpec(409, "다른 데이터와 충돌합니다."),
    # DB 잠금 충돌(같은 행을 동시에 바꾸는 요청). 바뀐 것이 없으므로 같은 요청을 다시 보내면 된다.
    ErrorCode.CONCURRENT_UPDATE: ErrorSpec(
        409, "다른 요청이 같은 정보를 동시에 바꾸고 있어 처리하지 못했습니다. 다시 시도하세요."
    ),
    ErrorCode.INTERNAL_ERROR: ErrorSpec(
        500, "서버에서 오류가 발생했습니다. 잠시 후 다시 시도하고, 계속되면 추적 ID를 알려 주세요."
    ),
    ErrorCode.DB_UNAVAILABLE: ErrorSpec(503, "DB에 연결할 수 없습니다. 잠시 후 다시 시도하세요."),
    ErrorCode.CURRENT_PASSWORD_MISMATCH: ErrorSpec(400, "현재 비밀번호가 올바르지 않습니다."),
    # 없는 아이디·틀린 비밀번호·잠김·비활성·삭제 계정과 다른 로그인 영역의 계정(비밀번호가 맞아도)
    # 모두 같은 코드·문구다(계정 존재·상태·역할을 드러내지 않음).
    ErrorCode.INVALID_CREDENTIALS: ErrorSpec(401, "아이디 또는 비밀번호가 올바르지 않습니다."),
    ErrorCode.PASSWORD_CHANGE_REQUIRED: ErrorSpec(
        403, "임시 비밀번호를 새 비밀번호로 변경한 뒤 이용할 수 있습니다."
    ),
    ErrorCode.PASSWORD_CHANGE_NOT_REQUIRED: ErrorSpec(
        403, "임시 비밀번호 변경 대상이 아닙니다. 내 정보에서 비밀번호를 변경하세요."
    ),
    ErrorCode.ORIGIN_NOT_ALLOWED: ErrorSpec(403, "허용되지 않은 출처의 요청입니다."),
    ErrorCode.DUPLICATE_LOGIN_ID: ErrorSpec(409, "이미 사용 중인 아이디입니다."),
    ErrorCode.DUPLICATE_EMAIL: ErrorSpec(409, "이미 사용 중인 이메일입니다."),
    # 두 '내 계정' 메뉴와 그 하위 메뉴(이름·순서 변경은 가능)
    ErrorCode.MENU_FIXED: ErrorSpec(400, "고정 메뉴는 권한을 바꾸거나 비활성화할 수 없습니다."),
    ErrorCode.MENU_AREA_MISMATCH: ErrorSpec(
        400, "관리자 메뉴는 관리자 역할에만, 사용자 메뉴는 사용자 역할에만 줄 수 있습니다."
    ),
    ErrorCode.PARENT_MENU_NOT_ASSIGNABLE: ErrorSpec(
        400, "상위 메뉴에는 권한을 줄 수 없습니다. 하위 메뉴를 선택하세요."
    ),
    ErrorCode.ACTION_NOT_AVAILABLE: ErrorSpec(400, "이 메뉴에서 쓰지 않는 기능입니다."),
    # 위임받는 역할이 사용자이거나, 대상 역할이 위임받는 역할보다 낮지 않은 위임
    ErrorCode.INVALID_DELEGATION: ErrorSpec(
        400, "위임은 사용자가 아닌 역할에, 그 역할보다 낮은 역할을 대상으로만 줄 수 있습니다."
    ),
    ErrorCode.DUPLICATE_DELEGATION: ErrorSpec(409, "같은 위임이 이미 있습니다."),
    # 마지막 활성 최고관리자의 비활성화·삭제·역할 변경(명세 7.1 '최초 최고관리자', K7)
    ErrorCode.LAST_SUPER_ADMIN: ErrorSpec(
        409, "마지막 활성 최고관리자는 비활성화·삭제하거나 역할을 바꿀 수 없습니다."
    ),
    # 최고관리자 역할은 누구에게도 부여하지 않는다(K7)
    ErrorCode.ROLE_NOT_ASSIGNABLE: ErrorSpec(400, "최고관리자 역할은 부여할 수 없습니다."),
    # 수치 조건의 최솟값이 최댓값보다 큼(최소·최대는 둘 다 포함하는 범위, 같으면 허용)
    ErrorCode.INVALID_NUMBER_RANGE: ErrorSpec(400, "최솟값은 최댓값보다 클 수 없습니다."),
    # 담당 구역(K6)은 사용자 역할에만 둔다(관리자 역할은 늘 전체 구역)
    ErrorCode.ZONE_ASSIGNMENT_NOT_ALLOWED: ErrorSpec(
        400, "담당 구역은 사용자 역할 회원에게만 배정할 수 있습니다."
    ),
    # 결과 파일 업로드(명세 8절 '파일 읽기'·'결과 검증'): 파일 유형 오류와 읽기 오류를 나눈다.
    # 파일 수준 오류는 `field: file`, 기간 오류는 `row`와 `field`(period_start·period_end)를 붙인다.
    ErrorCode.UNSUPPORTED_FILE_TYPE: ErrorSpec(400, ".xlsx 또는 .csv 파일만 올릴 수 있습니다."),
    ErrorCode.FILE_READ_ERROR: ErrorSpec(
        400, "파일을 읽을 수 없습니다. 손상되지 않은 XLSX 또는 UTF-8 CSV를 다시 선택하세요."
    ),
    ErrorCode.RESULT_SHEET_MISSING: ErrorSpec(400, "XLSX에 result 시트가 없습니다."),
    ErrorCode.INVALID_HEADER: ErrorSpec(400, "첫 행 헤더가 결과 종류의 헤더와 다릅니다."),
    ErrorCode.EMPTY_FILE: ErrorSpec(400, "헤더 아래에 데이터 행이 없습니다."),
    ErrorCode.INVALID_PERIOD: ErrorSpec(
        400, "기준 기간(period_start·period_end)이 비었거나 올바르지 않습니다."
    ),
    ErrorCode.PERIOD_MISMATCH: ErrorSpec(400, "파일의 기준 기간이 묶음의 기간과 다릅니다."),
    # 없거나, 다른 관리자의 묶음이거나, 취소·만료된 묶음(존재를 드러내지 않고 모두 같은 응답)
    ErrorCode.BATCH_NOT_FOUND: ErrorSpec(404, "업로드 묶음을 찾을 수 없습니다."),
    # 같은 IP에서 새 묶음을 만드는 업로드는 60초에 1번(B7·T4). `Retry-After` 헤더를 붙인다.
    ErrorCode.RATE_LIMITED: ErrorSpec(429, "업로드 요청이 너무 잦습니다. 잠시 후 다시 시도하세요."),
    # 반영 요청 때 두 칸이 모두 차 있고 유효하지 않거나, 서버가 저장된 두 파일을 다시 검사해
    # 오류가 생김(예: 그사이 master가 바뀜). 메시지에 빈 칸·오류가 있는 결과 종류를 쓴다.
    # 아무것도 바꾸지 않는다.
    ErrorCode.BATCH_NOT_READY: ErrorSpec(
        400, "묶음을 반영할 수 없습니다. 두 결과 파일을 모두 올리고 오류를 고친 뒤 다시 반영하세요."
    ),
    # 파일 크기 상한은 없지만(L1) DB `max_allowed_packet`보다 큰 저장 문장은 보낼 수 없다
    # (`field: file`, 아무것도 저장하지 않음).
    ErrorCode.FILE_TOO_LARGE: ErrorSpec(
        400,
        "파일이 너무 커서 DB에 저장할 수 없습니다. 관리자에게 MariaDB max_allowed_packet을 "
        "늘리도록 요청하세요.",
    ),
    # 수거함 상세: raw_bins에 없거나 사용자의 담당 구역 밖(존재를 드러내지 않고 같은 응답, K6)
    ErrorCode.BIN_NOT_FOUND: ErrorSpec(404, "수거함을 찾을 수 없습니다."),
    # 같은 수거함에 처리 중(received·reviewing) 점검 요청이 이미 있음(수거함당 1건, R6)
    ErrorCode.INSPECTION_REQUEST_OPEN: ErrorSpec(
        409, "이 수거함에는 처리 중인 점검 요청이 있습니다."
    ),
    # 관리자 조치 요청 상세: 없는 요청 ID
    ErrorCode.INSPECTION_REQUEST_NOT_FOUND: ErrorSpec(404, "점검 요청을 찾을 수 없습니다."),
    # 관리자 상태 변경: 조회한 version이 DB와 다름(다른 관리자가 먼저 바꿈, B6). 본문에 `current`
    ErrorCode.INSPECTION_VERSION_CONFLICT: ErrorSpec(
        409, "다른 관리자가 먼저 요청을 처리했습니다. 현재 상태를 확인한 뒤 다시 시도하세요."
    ),
    # 관리자 상태 변경: 허용되지 않는 전환(received -> reviewing -> done|on_hold만), `current`
    ErrorCode.INSPECTION_INVALID_TRANSITION: ErrorSpec(
        409, "현재 상태에서 바꿀 수 없는 상태입니다."
    ),
}


class ErrorResponse(BaseModel):
    """모든 오류 응답의 본문. 값이 없는 선택 항목은 응답에서 뺀다."""

    code: str = Field(examples=["VALIDATION_ERROR"])
    message: str = Field(examples=["입력값이 올바르지 않습니다."])
    field: str | None = Field(default=None, description="고칠 입력란(점으로 이은 경로)")
    row: int | None = Field(default=None, description="고칠 파일 행 번호")
    trace_id: str | None = Field(default=None, description="서버 내부 오류의 추적 ID")


def error_body(
    code: ErrorCode,
    message: str | None = None,
    *,
    field: str | None = None,
    row: int | None = None,
    trace_id: str | None = None,
) -> dict[str, Any]:
    body = ErrorResponse(
        code=code,
        message=message or ERROR_CATALOG[code].message,
        field=field,
        row=row,
        trace_id=trace_id,
    )
    return body.model_dump(exclude_none=True)


def error_response(
    code: ErrorCode,
    message: str | None = None,
    *,
    field: str | None = None,
    row: int | None = None,
    trace_id: str | None = None,
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    return JSONResponse(
        status_code=ERROR_CATALOG[code].status,
        content=error_body(code, message, field=field, row=row, trace_id=trace_id),
        headers=headers,
    )


class AppError(Exception):
    """앱 공통 예외. 상태 코드는 `code`의 코드표 값을 따른다.

    `ValueError`를 상속하지 않으므로 Pydantic 검증기 안에서 던져도 그대로 전파되어
    이 처리기가 400과 `field`로 응답한다.
    """

    default_code: ErrorCode = ErrorCode.BAD_REQUEST

    def __init__(
        self,
        message: str | None = None,
        *,
        code: ErrorCode | None = None,
        field: str | None = None,
        row: int | None = None,
        headers: dict[str, str] | None = None,
        extra: dict[str, Any] | None = None,
    ) -> None:
        self.code = code or self.default_code
        expected = ERROR_CATALOG[self.default_code].status
        if type(self) is not AppError and ERROR_CATALOG[self.code].status != expected:
            raise ValueError(
                f"{type(self).__name__}에는 HTTP {expected} 오류 코드만 쓸 수 있습니다."
            )
        self.message = message or ERROR_CATALOG[self.code].message
        self.field = field
        self.row = row
        self.headers = headers
        # 오류 본문에 더할 항목(예: 점검 요청 상태 변경 409의 `current`). 그 API가 OpenAPI에
        # 전용 응답 스키마로 문서화한다. 대부분의 오류는 None이고 본문은 `ErrorResponse` 그대로다.
        self.extra = extra
        super().__init__(self.message)

    @property
    def status_code(self) -> int:
        return ERROR_CATALOG[self.code].status


class BadRequestError(AppError):
    default_code = ErrorCode.BAD_REQUEST


class UnauthorizedError(AppError):
    default_code = ErrorCode.UNAUTHORIZED


class ForbiddenError(AppError):
    default_code = ErrorCode.FORBIDDEN


class NotFoundError(AppError):
    default_code = ErrorCode.NOT_FOUND


class ConflictError(AppError):
    default_code = ErrorCode.CONFLICT


class ServiceUnavailableError(AppError):
    default_code = ErrorCode.DB_UNAVAILABLE


class TooManyRequestsError(AppError):
    default_code = ErrorCode.RATE_LIMITED


# Pydantic 오류 유형 -> 화면에 보일 안내. 입력 원문은 쓰지 않는다.
_VALIDATION_MESSAGES: dict[str, str] = {
    "missing": "필수 입력값입니다.",
    "json_invalid": "요청 본문이 올바른 JSON이 아닙니다.",
    "model_attributes_type": "요청 본문 형식이 올바르지 않습니다.",
    "dict_type": "요청 본문 형식이 올바르지 않습니다.",
    "extra_forbidden": "허용되지 않는 항목입니다.",
    "string_type": "문자열을 입력하세요.",
    "string_too_short": "{min_length}자 이상 입력하세요.",
    "string_too_long": "{max_length}자 이하로 입력하세요.",
    "string_pattern_mismatch": "형식이 올바르지 않습니다.",
    "int_type": "정수를 입력하세요.",
    "int_parsing": "정수를 입력하세요.",
    "int_from_float": "정수를 입력하세요.",
    "float_type": "숫자를 입력하세요.",
    "float_parsing": "숫자를 입력하세요.",
    "bool_type": "true 또는 false를 입력하세요.",
    "bool_parsing": "true 또는 false를 입력하세요.",
    "greater_than": "{gt}보다 커야 합니다.",
    "greater_than_equal": "{ge} 이상이어야 합니다.",
    "less_than": "{lt}보다 작아야 합니다.",
    "less_than_equal": "{le} 이하여야 합니다.",
    "literal_error": "허용되지 않는 값입니다.",
    "enum": "허용되지 않는 값입니다.",
    "list_type": "목록 형식으로 입력하세요.",
    "too_short": "항목이 너무 적습니다.",
    "too_long": "항목이 너무 많습니다.",
}
_LOCATION_PREFIXES = {"body", "query", "path", "header", "cookie"}
# `field` 경로에 넣는 조각: 필드명·별칭(헤더의 `-` 포함)과 목록 인덱스만.
_FIELD_SEGMENT = re.compile(r"[A-Za-z_][A-Za-z0-9_-]{0,63}")


def field_path(loc: Any) -> str | None:
    """검증 오류 위치를 `items.0.qty` 같은 경로로 바꾼다(맨 앞 `body`·`query` 등은 뺌).

    사전(dict) 필드의 키는 사용자 입력이므로, 이름 형식이 아닌 조각을 만나면 그 앞에서 자른다.
    이름 형식의 키(예: `memo`)는 걸러 낼 수 없으므로 요청 모델에는 자유 키 사전 필드를 두지 않는다.
    """
    parts = list(loc or ())
    if parts and parts[0] in _LOCATION_PREFIXES:
        parts = parts[1:]
    path: list[str] = []
    for part in parts:
        if isinstance(part, int) or (isinstance(part, str) and _FIELD_SEGMENT.fullmatch(part)):
            path.append(str(part))
        else:
            break
    return ".".join(path) or None


def validation_error_body(errors: list[dict[str, Any]]) -> dict[str, Any]:
    """첫 번째 검증 오류를 `{code, message, field}`로 바꾼다(입력 원문 `input`은 버림)."""
    if not errors:
        return error_body(ErrorCode.VALIDATION_ERROR)
    error = errors[0]
    error_type = str(error.get("type", ""))
    field = field_path(error.get("loc")) if error_type != "json_invalid" else None

    code_name = error_type.upper()
    if code_name in ErrorCode.__members__:
        # 앱이 PydanticCustomError(<코드 소문자>, <안내>)로 낸 오류(예: invalid_datetime)
        return error_body(ErrorCode(code_name), str(error.get("msg")), field=field)

    ctx = error.get("ctx") or {}
    if error_type in {"value_error", "assertion_error"} and "error" in ctx:
        # 개발자가 검증기에서 쓴 안내 문구(입력값을 넣지 말 것)
        message = str(ctx["error"])
    else:
        template = _VALIDATION_MESSAGES.get(
            error_type, ERROR_CATALOG[ErrorCode.VALIDATION_ERROR].message
        )
        try:
            message = template.format(**ctx)
        except (KeyError, IndexError):
            message = ERROR_CATALOG[ErrorCode.VALIDATION_ERROR].message
    return error_body(ErrorCode.VALIDATION_ERROR, message, field=field)


async def _request_validation_handler(_: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, RequestValidationError)
    body = validation_error_body(list(exc.errors()))
    return JSONResponse(status_code=400, content=body)


async def _app_error_handler(_: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, AppError)
    if exc.extra:
        content = error_body(exc.code, exc.message, field=exc.field, row=exc.row)
        return JSONResponse(
            status_code=exc.status_code, content={**content, **exc.extra}, headers=exc.headers
        )
    return error_response(exc.code, exc.message, field=exc.field, row=exc.row, headers=exc.headers)


# 코드표에 없는 상태(예: 413·415)를 Starlette가 낼 때 쓰는 코드. 상태는 원래 값을 그대로 둔다.
HTTP_ERROR_CODE = "HTTP_ERROR"
HTTP_ERROR_MESSAGE = "요청을 처리할 수 없습니다."

_HTTP_STATUS_CODES = {
    400: ErrorCode.BAD_REQUEST,
    401: ErrorCode.UNAUTHORIZED,
    403: ErrorCode.FORBIDDEN,
    404: ErrorCode.NOT_FOUND,
    405: ErrorCode.METHOD_NOT_ALLOWED,
    409: ErrorCode.CONFLICT,
}


async def _http_exception_handler(_: Request, exc: Exception) -> JSONResponse:
    """Starlette·FastAPI `HTTPException`(없는 경로 404, 405 등)도 같은 오류 형식으로 바꾼다."""
    assert isinstance(exc, StarletteHTTPException)
    code = _HTTP_STATUS_CODES.get(exc.status_code)
    if code is None:
        content = {"code": HTTP_ERROR_CODE, "message": HTTP_ERROR_MESSAGE}
        return JSONResponse(status_code=exc.status_code, content=content, headers=exc.headers)
    return JSONResponse(status_code=exc.status_code, content=error_body(code), headers=exc.headers)


async def _db_operational_error_handler(request: Request, exc: Exception) -> JSONResponse:
    """잠금 충돌은 409 `CONCURRENT_UPDATE`. 그 밖의 DB 오류(연결 끊김 등)는 다시 던져
    `UnhandledErrorMiddleware`가 500으로 바꾸고 상세를 로그에 남긴다."""
    assert isinstance(exc, OperationalError)
    if not is_lock_conflict(exc):
        raise exc
    logger.warning(
        "DB 잠금 충돌로 처리하지 못함(%s): %s %s",
        db_error_code(exc),
        request.method,
        request.url.path,
    )
    return error_response(ErrorCode.CONCURRENT_UPDATE)


def install_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(RequestValidationError, _request_validation_handler)
    app.add_exception_handler(AppError, _app_error_handler)
    app.add_exception_handler(StarletteHTTPException, _http_exception_handler)
    app.add_exception_handler(OperationalError, _db_operational_error_handler)


def error_responses(*statuses: int) -> dict[int | str, dict[str, Any]]:
    """라우트 `responses=`에 쓰는 OpenAPI 오류 응답 정의.

    예: `responses=error_responses(401, 403)`
    """
    descriptions = {
        400: "입력 검증 실패",
        401: "미인증·로그인 만료",
        403: "권한 없음",
        404: "대상 없음",
        409: "충돌",
        429: "요청 횟수 초과(`Retry-After` 헤더: 다시 시도할 때까지 남은 초)",
        500: "서버 내부 오류(추적 ID 포함)",
        503: "DB 연결 불가",
    }
    return {
        status: {"model": ErrorResponse, "description": descriptions.get(status, "오류")}
        for status in statuses
    }
