"""수거함 목록·상세 API 스키마(F4: 프런트엔드가 `openapi.json`에서 타입 생성).

사용자 경로(`/api/v1/bins/*`)와 관리자 경로(`/api/v1/admin/bins/*`)가 같은 모델을 쓴다. 수치는 JSON
수(DECIMAL도 문자열이 아님), 빈값은 null, 시각은 KST `YYYY-MM-DD HH:mm:ss`다.
"""

from enum import StrEnum
from typing import Annotated, Literal, Self

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    ValidationError,
    ValidatorFunctionWrapHandler,
    field_validator,
    model_validator,
)

from app.core.errors import BadRequestError, ErrorCode
from app.core.kst import KSTDateTime
from app.core.pagination import MAX_PAGE
from app.dashboard.schemas import (
    BinId,
    DashboardFile,
    DashboardFiltersResponse,
    DashboardHourlyPoint,
    DashboardSummaryRequest,
)
from app.inspections.schemas import InspectionRequestItem
from app.raw_data.constants import TYPE_MAX
from app.results.period import PeriodStartRequest

KEYWORD_MAX = 50
SORT_FIELD = "sort"

# ---- 필터 ----


class BinFiltersResponse(DashboardFiltersResponse):
    bin_types: list[str] = Field(
        description="범위 안 raw_bins의 수거함 유형(문자열 오름차순). 목록의 bin_type 조건은 이 "
        "값만 받는다"
    )


# ---- 목록 ----


class BinTab(StrEnum):
    """목록 탭(R1·R8)."""

    RECOMMENDED = "recommended"  # 수거 권장: is_over_threshold = 1
    ALL = "all"  # 전체: is_over_threshold 0·1(미확인 제외)
    UNKNOWN = "unknown"  # 미확인: is_over_threshold NULL


class BinStatusFilter(StrEnum):
    """전체 탭의 상태 조건."""

    OVER = "over"  # is_over_threshold = 1
    NORMAL = "normal"  # is_over_threshold = 0


class BinSortKey(StrEnum):
    BIN_ID = "bin_id"
    BIN_NAME = "bin_name"
    ZONE = "zone"  # zone_name -> zone_id
    FILL_PCT = "fill_pct"
    EXCESS_PCT = "excess_pct"
    MEASURED_AT = "measured_at"
    LAST_COLLECTED_AT = "last_collected_at"


# 미확인 탭은 값이 모두 null인 열(fill_pct·excess_pct·measured_at)로 정렬하지 않는다.
UNKNOWN_TAB_SORT_KEYS = frozenset(
    {BinSortKey.BIN_ID, BinSortKey.BIN_NAME, BinSortKey.ZONE, BinSortKey.LAST_COLLECTED_AT}
)


class SortDirection(StrEnum):
    ASC = "asc"
    DESC = "desc"


class BinSort(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: BinSortKey
    direction: SortDirection


Keyword = Annotated[str, StringConstraints(strip_whitespace=True, max_length=KEYWORD_MAX)]


class BinListRequest(DashboardSummaryRequest):
    """수거함 목록 조건. 알 수 없는 필드는 400."""

    bin_type: str | None = Field(
        default=None,
        max_length=TYPE_MAX,
        description="수거함 유형(정확히 일치, 앞뒤 공백 제거, null·빈 값은 조건 없음). filters의 "
        "bin_types에 없으면 400(field bin_type)",
    )
    tab: BinTab = Field(
        default=BinTab.RECOMMENDED,
        description="recommended = is_over_threshold 1(정렬 고정), all = 0·1, unknown = null",
    )
    status: BinStatusFilter | None = Field(
        default=None, description="all 탭에서만 쓴다(over = 1만, normal = 0만). 다른 탭은 무시"
    )
    keyword: Keyword | None = Field(
        default=None,
        description=f"bin_id·bin_name 부분 일치(대소문자 무시, %·_는 문자 그대로). 앞뒤 공백 제거 "
        f"후 빈 값이면 조건 없음, {KEYWORD_MAX}자 이하",
    )
    sort: BinSort | None = Field(
        default=None,
        description="null이면 bin_id asc. recommended 탭은 무시(excess_pct desc -> fill_pct desc "
        "-> bin_id asc 고정). unknown 탭은 bin_id·bin_name·zone·last_collected_at만(아니면 400 "
        "field sort). NULL 값은 방향과 무관하게 맨 뒤, 동점은 bin_id asc",
    )
    page: int = Field(
        default=1,
        ge=1,
        le=MAX_PAGE,
        description="1부터. 마지막 쪽보다 크면 마지막 쪽으로 보정(응답 page가 보정값)",
    )
    size: Literal[10, 20, 50] = Field(default=20, description="페이지당 건수(10·20·50)")

    @field_validator("bin_type")
    @classmethod
    def _strip_bin_type(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return value.strip() or None

    @field_validator("keyword")
    @classmethod
    def _empty_keyword(cls, value: str | None) -> str | None:
        return value or None

    @field_validator("sort", mode="wrap")
    @classmethod
    def _sort_field(cls, value: object, handler: ValidatorFunctionWrapHandler) -> BinSort | None:
        # 안쪽 항목(key·direction)의 오류도 화면의 정렬 입력란 하나(field sort)에 붙인다.
        try:
            return handler(value)
        except ValidationError:
            raise BadRequestError(
                "정렬 조건이 올바르지 않습니다.", code=ErrorCode.VALIDATION_ERROR, field=SORT_FIELD
            ) from None

    @model_validator(mode="after")
    def _check_sort(self) -> Self:
        if (
            self.tab is BinTab.UNKNOWN
            and self.sort is not None
            and self.sort.key not in UNKNOWN_TAB_SORT_KEYS
        ):
            raise BadRequestError(
                "미확인 탭은 bin_id·bin_name·zone·last_collected_at으로만 정렬할 수 있습니다.",
                code=ErrorCode.VALIDATION_ERROR,
                field=SORT_FIELD,
            )
        return self


class BinRow(BaseModel):
    """목록 1행 = 그 기간 현재 최신 상태(result_bin_latest) 행."""

    bin_id: str
    bin_name: str
    zone_id: str
    zone_name: str
    bin_type: str
    fill_pct: float | None = Field(description="최신 적재율(%). 미확인이면 null")
    threshold_pct: float = Field(description="경보 기준(%)")
    excess_pct: float | None = Field(description="fill_pct − threshold_pct. 미확인이면 null")
    is_over_threshold: Literal[0, 1] | None = Field(description="1 초과, 0 정상, null 미확인")
    measured_at: KSTDateTime | None
    last_collected_at: KSTDateTime | None
    has_open_request: bool = Field(description="누구의 것이든 처리 중 점검 요청이 있음")


class BinTabCounts(BaseModel):
    """탭별 건수(범위·zone_id·bin_type·keyword 조건, 탭·status·정렬·페이지는 무시)."""

    recommended: int
    all: int
    unknown: int


class BinListResult(BaseModel):
    files: list[DashboardFile] = Field(description="그 기간의 현재 파일(bin_latest, bin_hourly 순)")
    counts: BinTabCounts
    items: list[BinRow]
    total: int = Field(description="선택한 탭(과 status)의 전체 건수")
    page: int = Field(description="보정된 페이지(total 0이면 1)")
    size: int


class BinListResponse(BaseModel):
    period_start: KSTDateTime
    period_end: KSTDateTime = Field(description="period_start + 12시간")
    result: BinListResult | None = Field(
        description="범위(담당 구역)·zone_id·bin_type 조건의 최신 상태 행이 없으면(현재 결과가 "
        "없는 기간 포함) null"
    )


# ---- 상세 ----


class BinDetailRequest(PeriodStartRequest):
    bin_id: BinId = Field(
        description="수거함 ID(정확히 일치, 앞뒤 공백 제거). raw_bins에 없거나 담당 구역 밖이면 "
        "404 `BIN_NOT_FOUND`",
        examples=["B001"],
    )


class BinInfo(BaseModel):
    """수거함 기준 정보(raw_bins)."""

    bin_id: str
    bin_name: str
    zone_id: str
    zone_name: str
    bin_type: str
    threshold_pct: float = Field(description="경보 기준(%, master 값)")


class BinLatestState(BaseModel):
    """그 기간 현재 최신 상태 행의 값. 미확인 수거함은 fill_pct·excess_pct·is_over_threshold·
    measured_at이 null."""

    fill_pct: float | None
    excess_pct: float | None = Field(description="fill_pct − threshold_pct(최신 상태 행의 기준)")
    is_over_threshold: Literal[0, 1] | None
    measured_at: KSTDateTime | None
    last_collected_at: KSTDateTime | None


class BinInspection(BaseModel):
    has_open_request: bool = Field(
        description="누구의 것이든 처리 중(received·reviewing) 요청이 있음"
    )
    my_requests: list[InspectionRequestItem] = Field(
        description="요청자 본인의 이 수거함 요청(최신순). 관리자 경로는 항상 []"
    )


class BinDetailResponse(BaseModel):
    period_start: KSTDateTime
    period_end: KSTDateTime = Field(description="period_start + 12시간")
    bin: BinInfo
    latest: BinLatestState | None = Field(description="그 기간 현재 최신 상태 행이 없으면 null")
    files: list[DashboardFile] = Field(description="그 기간의 현재 파일(없으면 [])")
    points: list[DashboardHourlyPoint] = Field(
        description="그 기간 현재 시간대 집계 행(hour_start 순, 없으면 [])"
    )
    inspection: BinInspection
