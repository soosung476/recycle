"""점검 요청 API 스키마(F4). 시각은 KST `YYYY-MM-DD HH:mm:ss`, 빈값은 null이다."""

import uuid
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.core.kst import KSTDateTime
from app.inspections.constants import REASON_MAX, InspectionResult, InspectionStatus
from app.raw_data.constants import ID_MAX

Reason = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=REASON_MAX)
]


class InspectionRequestCreate(BaseModel):
    """점검 요청 등록 본문. 알 수 없는 필드는 400."""

    model_config = ConfigDict(extra="forbid")

    bin_id: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=ID_MAX)
    ] = Field(
        description="수거함 ID(정확히 일치, 앞뒤 공백 제거). raw_bins에 없거나 담당 구역 밖이면 "
        "400(field bin_id)",
        examples=["B001"],
    )
    reason: Reason = Field(
        description=f"요청 사유(앞뒤 공백 제거 후 1~{REASON_MAX}자, 아니면 400 field reason)",
        examples=["수거함이 가득 차 넘칠 것 같습니다."],
    )


class InspectionRequestItem(BaseModel):
    """점검 요청 1건."""

    request_id: uuid.UUID
    bin_id: str
    reason: str
    status: InspectionStatus = Field(description="처리 중 = received·reviewing")
    result: InspectionResult | None = Field(description="관리자 처리 결과(처리 전 null)")
    result_reason: str | None = Field(description="처리 결과 사유(처리 전 null)")
    created_at: KSTDateTime
    processed_at: KSTDateTime | None = Field(description="관리자 처리 시각(처리 전 null)")
