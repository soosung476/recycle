"""KST 날짜·시간 공통 계약(명세 6절).

- 저장·입력·표시는 모두 KST이며, 값은 시간대 정보가 없는(naive) 초 단위 `datetime`으로 다룬다.
- API 입출력은 정확히 `YYYY-MM-DD HH:mm:ss` 문자열이다. 날짜만 있는 값, `T` 구분자,
  타임존 접미사, 소수 초, 존재하지 않는 날짜는 400 `INVALID_DATETIME`과 `field`로 거부한다.
- 범위 조건은 항상 `시작 <= 값 < 종료`이고, 시작 >= 종료면 400 `INVALID_RANGE`다.

사용 예:
    class PeriodRequest(BaseModel):
        period_start: KSTDateTime
        period_end: KSTDateTime
        memo_at: KSTDateTime | None = None   # 응답에서 빈값은 null

        @model_validator(mode="after")
        def _check(self) -> Self:
            check_range(self.period_start, self.period_end, field="period_end")
            return self

    # 쿼리·경로 매개변수(조회 조건은 POST 본문이 원칙이지만 쓸 때): 어느 표기든 같은 검사를 한다.
    def find(at: Annotated[KSTDateTime, Query()]): ...
    def find(at: KSTDateTime = Query()): ...

`KSTDateTime`은 `Annotated` 별칭이 아니라 검증·직렬화·스키마를 스스로 가진 타입이다.
FastAPI는 `x: T = Query()` 표기에서 `Annotated` 메타데이터를 버리므로, 별칭으로 두면 이 표기에서
형식 검사가 빠진다. 검증 결과 값은 일반 `datetime`(KST naive, 초 단위)이다.
"""

import re
from datetime import datetime, timedelta, timezone
from typing import Any

from pydantic import GetCoreSchemaHandler, GetJsonSchemaHandler
from pydantic.json_schema import JsonSchemaValue
from pydantic_core import PydanticCustomError, core_schema

from app.core.errors import BadRequestError, ErrorCode

KST = timezone(timedelta(hours=9), "KST")
DATETIME_FORMAT = "%Y-%m-%d %H:%M:%S"
INVALID_DATETIME_MESSAGE = "YYYY-MM-DD HH:mm:ss 형식으로 입력하세요."
INVALID_RANGE_MESSAGE = "시작 시각은 종료 시각보다 앞서야 합니다."
# ASCII 숫자만(\d는 전각·아랍 숫자도 받으므로 쓰지 않는다)
_DATETIME_PATTERN = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}")


def now_kst() -> datetime:
    """현재 KST 시각(naive, 초 단위). DB `DATETIME` 저장과 비교에 쓴다."""
    return datetime.now(KST).replace(tzinfo=None, microsecond=0)


def to_kst_naive(value: datetime) -> datetime:
    """시간대가 있으면 KST로 바꾸고, 시간대 정보와 소수 초를 버린다."""
    if value.tzinfo is not None:
        value = value.astimezone(KST).replace(tzinfo=None)
    return value.replace(microsecond=0)


def parse_kst_text(value: str) -> datetime | None:
    """정확히 `YYYY-MM-DD HH:mm:ss`인 문자열 -> `datetime`. 형식이 다르거나 없는 날짜면 None.

    파일 값 검사(원본 CSV 적재 등)처럼 예외 대신 결과로 판단할 때 쓴다.
    """
    if not _DATETIME_PATTERN.fullmatch(value):
        return None
    try:
        return datetime.strptime(value, DATETIME_FORMAT)
    except ValueError:
        return None  # 2026-02-30 같은 존재하지 않는 날짜


def parse_kst_datetime(value: Any) -> datetime:
    """API 입력 검증기. `YYYY-MM-DD HH:mm:ss` 문자열만 받는다.

    JSON 본문에서는 문자열만 들어온다. 서버 코드가 응답 모델을 만들 때 넘기는 `datetime` 객체는
    KST naive 초 단위로 맞춰 그대로 받는다.
    """
    if isinstance(value, datetime):
        return to_kst_naive(value)
    if isinstance(value, str):
        parsed = parse_kst_text(value)
        if parsed is not None:
            return parsed
    raise PydanticCustomError(ErrorCode.INVALID_DATETIME.lower(), INVALID_DATETIME_MESSAGE)


def format_kst_datetime(value: datetime) -> str:
    return to_kst_naive(value).strftime(DATETIME_FORMAT)


KST_DATETIME_JSON_SCHEMA: dict[str, Any] = {
    "type": "string",
    "pattern": r"^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}$",
    "examples": ["2026-11-28 00:00:00"],
    "description": "KST 날짜·시간(YYYY-MM-DD HH:mm:ss)",
}


class KSTDateTime(datetime):
    """KST 날짜·시간 Pydantic 타입. 선택 필드는 `KSTDateTime | None`으로 쓰면 빈값이 null로 나간다.

    타입 표기 전용이다. 검증한 값은 이 클래스의 인스턴스가 아니라 일반 `datetime`이다.
    """

    @classmethod
    def __get_pydantic_core_schema__(
        cls, source: Any, handler: GetCoreSchemaHandler
    ) -> core_schema.CoreSchema:
        return core_schema.no_info_plain_validator_function(
            parse_kst_datetime,
            serialization=core_schema.plain_serializer_function_ser_schema(
                format_kst_datetime, return_schema=core_schema.str_schema(), when_used="json"
            ),
        )

    @classmethod
    def __get_pydantic_json_schema__(
        cls, schema: core_schema.CoreSchema, handler: GetJsonSchemaHandler
    ) -> JsonSchemaValue:
        return dict(KST_DATETIME_JSON_SCHEMA)


def check_range(start: datetime, end: datetime, *, field: str) -> None:
    """시작 >= 종료면 400 `INVALID_RANGE`(field 포함). 모델 검증기와 서비스 어디서나 쓴다.

    Pydantic 오류가 아니라 앱 예외(`BadRequestError`)를 던지므로 응답의 `field`는 넘긴 값
    그대로다. 목록 안 중첩 모델에서 검사할 때는 전체 경로를 직접 넘기거나(예:
    `field=f"periods.{i}.end"`), 바깥 모델의 검증기에서 항목마다 검사한다.
    """
    if start >= end:
        raise BadRequestError(INVALID_RANGE_MESSAGE, code=ErrorCode.INVALID_RANGE, field=field)


def in_range(value: datetime, start: datetime, end: datetime) -> bool:
    """범위 조건 `시작 <= 값 < 종료`."""
    return start <= value < end
