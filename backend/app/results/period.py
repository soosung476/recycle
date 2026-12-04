"""반영된 결과 조회의 기준 기간(명세 7.3절 '조회 화면에서 기준 시작 시각 사용').

조회 화면(대시보드·수거함 목록·상세)은 KST 시작 시각 `period_start` 하나를 받고, 종료는
`period_start + 12시간`으로 계산한다. 시작은 정시여야 한다(R2). 형식 위반은 400 `INVALID_DATETIME`,
정시가 아니거나 종료를 날짜로 나타낼 수 없으면(`9999-12-31 12:00:00` 이후) 400
`VALIDATION_ERROR`이고 모두 field period_start다. 검증을 통과한 요청의 `period_end`는 언제나
계산된다.

    class BinListRequest(PeriodStartRequest):
        zone_id: str | None = None

    request.period_end  # period_start + 12시간
"""

from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.core.errors import BadRequestError, ErrorCode
from app.core.kst import KSTDateTime
from app.results.constants import PERIOD_LENGTH

PERIOD_START_FIELD = "period_start"


def period_end_of(period_start: datetime) -> datetime:
    return period_start + PERIOD_LENGTH


class PeriodStartRequest(BaseModel):
    """기준 기간 하나를 받는 조회 본문. 알 수 없는 필드는 400."""

    model_config = ConfigDict(extra="forbid")

    period_start: KSTDateTime = Field(
        description="기준 기간 시작(KST, 정시, 9999-12-31 11:00:00까지). 기간은 시작 이상 "
        "시작 + 12시간 미만",
        examples=["2026-11-28 00:00:00"],
    )

    @field_validator("period_start")
    @classmethod
    def _check_period_start(cls, value: datetime) -> datetime:
        if value.minute or value.second:
            raise BadRequestError(
                "period_start는 정시(분·초 0)여야 합니다.",
                code=ErrorCode.VALIDATION_ERROR,
                field=PERIOD_START_FIELD,
            )
        try:
            period_end_of(value)
        except OverflowError:
            # 9999-12-31 12:00:00 이후는 종료(시작 + 12시간)가 날짜 범위를 넘는다. 응답을 만들 때
            # 500이 되지 않게 입력 단계에서 거부한다.
            raise BadRequestError(
                "period_start + 12시간이 날짜 범위(9999-12-31 23:59:59)를 넘습니다.",
                code=ErrorCode.VALIDATION_ERROR,
                field=PERIOD_START_FIELD,
            ) from None
        return value

    @property
    def period_end(self) -> datetime:
        return period_end_of(self.period_start)
