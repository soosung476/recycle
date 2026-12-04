"""관리자 조치 요청 관리 API 스키마(F4, 스토리 ⑧-1). 시각은 KST `YYYY-MM-DD HH:mm:ss`, 빈값은 null,
수치는 JSON 수다."""

import uuid

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.bins.schemas import KEYWORD_MAX, BinInfo, BinLatestState, Keyword
from app.core.kst import KSTDateTime
from app.core.pagination import PageRequest
from app.inspections.constants import InspectionAction, InspectionResult, InspectionStatus

# ---- 목록 ----


class AdminInspectionRequestListRequest(PageRequest):
    """조치 요청 목록 조건. 알 수 없는 필드는 400."""

    model_config = ConfigDict(extra="forbid")

    status: InspectionStatus | None = Field(
        default=None, description="요청 상태(null이면 전체). 허용 밖 값은 400(field status)"
    )
    keyword: Keyword | None = Field(
        default=None,
        description=f"요청 대상 수거함의 bin_id·bin_name 부분 일치(대소문자 무시, %·_는 문자 "
        f"그대로). 앞뒤 공백 제거 후 빈 값이면 조건 없음, {KEYWORD_MAX}자 이하",
    )

    @field_validator("keyword")
    @classmethod
    def _empty_keyword(cls, value: str | None) -> str | None:
        return value or None


class MemberRef(BaseModel):
    """회원 표시 정보(소프트 삭제된 회원도 값을 그대로 준다)."""

    member_id: uuid.UUID
    login_id: str
    display_name: str


class AdminInspectionRequestItem(BaseModel):
    """조치 요청 1건(목록 행)."""

    request_id: uuid.UUID
    bin_id: str
    bin_name: str = Field(description="수거함 이름(raw_bins)")
    zone_id: str = Field(description="요청 당시 수거함의 구역")
    zone_name: str = Field(description="구역 이름(raw_bins)")
    reason: str = Field(description="요청 사유")
    status: InspectionStatus = Field(description="처리 중 = received·reviewing")
    result: InspectionResult | None = Field(description="관리자 처리 결과(처리 전 null)")
    result_reason: str | None = Field(description="처리 결과 사유(처리 전 null)")
    requester: MemberRef = Field(description="요청자")
    created_at: KSTDateTime
    updated_at: KSTDateTime
    processed_by: MemberRef | None = Field(description="처리한 관리자(처리 전 null)")
    processed_at: KSTDateTime | None = Field(description="관리자 처리 시각(처리 전 null)")
    version: int = Field(description="동시 수정 검사용 버전(1부터). 상태 변경 때 보낸다")


# ---- 상세 ----


class AdminInspectionLatest(BinLatestState):
    """가장 최근에 반영한 기간의 현재 결과에서 그 수거함 최신 상태 행. 미확인 수거함은
    fill_pct·excess_pct·is_over_threshold·measured_at이 null."""

    period_start: KSTDateTime
    period_end: KSTDateTime


class AdminInspectionHistoryItem(BaseModel):
    """요청 이력 1건(E4)."""

    action: InspectionAction = Field(description="CREATE = 사용자 등록")
    from_status: InspectionStatus | None = Field(description="이전 상태(등록은 null)")
    to_status: InspectionStatus
    result: InspectionResult | None
    reason: str | None = Field(description="등록은 요청 사유, 상태 변경은 처리 사유")
    version: int = Field(description="이 작업 뒤의 요청 version")
    actor: MemberRef = Field(description="작업자")
    created_at: KSTDateTime


class AdminInspectionRequestDetail(AdminInspectionRequestItem):
    """조치 요청 상세 = 목록 행 + 수거함 기준 정보·최신 상태·처리 이력."""

    bin: BinInfo = Field(description="수거함 기준 정보(현재 raw_bins)")
    latest: AdminInspectionLatest | None = Field(
        description="가장 최근에 반영한 기간(대시보드 filters의 default_period_start)의 현재 "
        "결과에서 이 수거함 최신 상태 행. 현재 결과가 없거나 그 기간 결과에 수거함 행이 없으면 null"
    )
    history: list[AdminInspectionHistoryItem] = Field(
        description="요청 이력(오래된 것부터: created_at asc -> id asc)"
    )
