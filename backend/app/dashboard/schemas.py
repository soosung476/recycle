"""대시보드 API 스키마(F4: 프런트엔드가 `openapi.json`에서 타입 생성).

사용자 경로(`/api/v1/dashboard/*`)와 관리자 경로(`/api/v1/admin/dashboard/*`)가 같은 모델을 쓴다.
수치는 JSON 수이고(DECIMAL도 문자열이 아님), 빈값은 null, 시각은 KST `YYYY-MM-DD HH:mm:ss`다.
"""

from enum import StrEnum
from typing import Annotated

from pydantic import BaseModel, Field, StringConstraints, field_validator

from app.core.kst import KSTDateTime
from app.raw_data.constants import ID_MAX
from app.results.constants import ResultType
from app.results.period import PeriodStartRequest

# ---- 필터 ----


class DashboardScope(StrEnum):
    """데이터 범위: 관리자는 전체, 사용자는 배정된 담당 구역(K6)."""

    ALL = "all"
    ASSIGNED = "assigned"


class DashboardZone(BaseModel):
    zone_id: str = Field(examples=["PZ001"])
    zone_name: str = Field(examples=["금촌2동 행정복지센터"])


class DashboardPeriod(BaseModel):
    period_start: KSTDateTime
    period_end: KSTDateTime
    uploaded_at: KSTDateTime = Field(description="그 기간 현재 두 파일의 업로드 시각 중 늦은 값")


class DashboardFiltersResponse(BaseModel):
    scope: DashboardScope
    zones: list[DashboardZone] = Field(
        description="고를 수 있는 구역(zone_id 순). 관리자는 raw_bins의 전체 구역, 사용자는 담당 "
        "구역(이름은 raw_bins). 담당 구역이 없는 사용자는 빈 목록"
    )
    periods: list[DashboardPeriod] = Field(
        description="현재 결과가 있는 기간(period_start 내림차순)"
    )
    default_period_start: KSTDateTime | None = Field(
        description="가장 최근에 반영한 기간(반영 시각이 가장 늦은, 같으면 period_start가 늦은 "
        "기간, R3). 현재 결과가 없으면 null"
    )


# ---- 요약(KPI·구역별 상세·구역별 초과 건수 차트) ----

_ZONE_ID_DESCRIPTION = (
    "구역 하나로 좁힘(정확히 일치, 앞뒤 공백 제거, null·빈 값은 범위 전체). raw_bins에 없거나 "
    "사용자의 담당 구역이 아니면 400(field zone_id)"
)


class DashboardSummaryRequest(PeriodStartRequest):
    zone_id: str | None = Field(default=None, max_length=ID_MAX, description=_ZONE_ID_DESCRIPTION)

    @field_validator("zone_id")
    @classmethod
    def _strip(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return value.strip() or None


class DashboardFile(BaseModel):
    """그 기간의 현재 파일."""

    result_type: ResultType
    file_name: str = Field(description="원래 파일명")
    uploaded_at: KSTDateTime = Field(description="서버가 파일을 받은 시각")


_BIN_COUNT = "최신 상태(bin_latest) 행 수"
_OVER_BIN_COUNT = "현재 경보 기준을 넘은 수거함 수(is_over_threshold = 1, KPI 1)"
_UNKNOWN_BIN_COUNT = "미확인 수거함 수(is_over_threshold가 비어 있음, 0이나 정상으로 세지 않음)"
_MEASUREMENT_COUNT = "유효 관측 건수(bin_hourly measurement_count 합)"
_OVER_COUNT = "기간 내 초과 관측 건수(bin_hourly over_count 합, KPI 2)"
_OVER_RATE = "초과 관측률 over_count / measurement_count × 100(반올림 없음). 관측이 없으면 null"


class DashboardZoneSummary(BaseModel):
    """구역 하나의 값(전체 값과 같은 정의)."""

    zone_id: str
    zone_name: str
    bin_count: int = Field(description=_BIN_COUNT)
    over_bin_count: int = Field(description=_OVER_BIN_COUNT)
    unknown_bin_count: int = Field(description=_UNKNOWN_BIN_COUNT)
    measurement_count: int = Field(description=_MEASUREMENT_COUNT)
    over_count: int = Field(description=_OVER_COUNT)
    over_rate_pct: float | None = Field(description=_OVER_RATE)


class DashboardBin(BaseModel):
    """차트에서 고를 수거함(그 기간 최신 상태 행의 값)."""

    bin_id: str
    bin_name: str
    zone_id: str
    zone_name: str
    threshold_pct: float = Field(description="경보 기준(%)")


class DashboardSummaryResult(BaseModel):
    files: list[DashboardFile] = Field(description="그 기간의 현재 파일(bin_latest, bin_hourly 순)")
    bin_count: int = Field(description=_BIN_COUNT)
    over_bin_count: int = Field(description=_OVER_BIN_COUNT)
    unknown_bin_count: int = Field(description=_UNKNOWN_BIN_COUNT)
    measurement_count: int = Field(description=_MEASUREMENT_COUNT)
    over_count: int = Field(description=_OVER_COUNT)
    over_rate_pct: float | None = Field(description=_OVER_RATE)
    zones: list[DashboardZoneSummary] = Field(
        description="범위 안 결과 행이 있는 구역별 값(zone_id 순). 구역 합계가 전체 값과 같다"
    )
    bins: list[DashboardBin] = Field(description="범위 안 최신 상태 행(zone_id -> bin_id 순)")


class DashboardSummaryResponse(BaseModel):
    period_start: KSTDateTime
    period_end: KSTDateTime = Field(description="period_start + 12시간")
    result: DashboardSummaryResult | None = Field(
        description="범위(담당 구역과 zone_id 조건)의 최신 상태 행이 없으면(현재 결과가 없는 기간 "
        "포함) null"
    )


# ---- 선택 수거함의 시간대별 평균 적재율 ----

BinId = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=ID_MAX)]


class DashboardBinHourlyRequest(PeriodStartRequest):
    bin_id: BinId = Field(
        description="수거함 ID(정확히 일치, 앞뒤 공백 제거). raw_bins에 없거나 사용자의 담당 구역 "
        "밖이면 400(field bin_id)",
        examples=["B004"],
    )


class DashboardBinInfo(BaseModel):
    """수거함 기준 정보(raw_bins)."""

    bin_id: str
    bin_name: str
    zone_id: str
    zone_name: str
    threshold_pct: float = Field(description="경보 기준(%, master 값)")


class DashboardHourlyPoint(BaseModel):
    hour_start: KSTDateTime
    measurement_count: int = Field(description="그 시간대 관측 건수")
    over_count: int = Field(description="그 시간대 초과 관측 건수")
    avg_fill_pct: float = Field(description="그 시간대 평균 적재율(%)")


class DashboardBinHourlyResponse(BaseModel):
    period_start: KSTDateTime
    period_end: KSTDateTime = Field(description="period_start + 12시간")
    bin: DashboardBinInfo
    points: list[DashboardHourlyPoint] = Field(
        description="그 기간 현재 시간대 집계 행(hour_start 순). 관측이 없는 시간대는 행이 없고, "
        "현재 결과가 없으면 빈 목록"
    )
