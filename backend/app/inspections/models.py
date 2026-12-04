"""점검 요청 테이블(명세 8절 '점검 요청과 관리자 처리', R6, B6·E1·E4).

- `inspection_requests`: 사용자의 수거 점검 요청 1건. `bin_id`는 `raw_bins.bin_id`(업무 키,
  외래 키), `zone_id`는 요청 당시 수거함의 구역이다. 상태(`received|reviewing|done|on_hold`)·결과
  (`collection_needed|site_check_needed|on_hold|NULL`)는 문자열 열이다. `version`은 1부터 시작하는
  정수로, 관리자 상태 변경(⑧-2)의 동시 수정 검사(B6)에 쓰고 변경마다 1 올린다.
- `open_bin_id`: 처리 중(received·reviewing)일 때만 `bin_id`, 아니면 NULL인 생성 열(STORED)이다. 이
  열의 고유 제약이 '수거함마다 처리 중 요청 1건'(R6)을 DB에서 막는다(NULL은 여러 개 허용). 앱 코드는
  이 열을 쓰지 않는다(INSERT·UPDATE에서 빠짐).
- `inspection_request_history`: 요청 이력(E4). 작업자, 작업 종류(사용자 등록 `CREATE`, 관리자
  상태 변경 `STATUS_CHANGE`), 이전·새 상태, 결과, 사유, 그 작업 뒤의 version, 시각.
"""

import uuid
from datetime import datetime

from sqlalchemy import Computed, ForeignKey, Index, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.orm import Base, KSTDateTimeColumn, UUIDBinary, UUIDPrimaryKeyMixin, table_args
from app.inspections.constants import (
    ACTION_MAX,
    OPEN_STATUSES,
    REASON_MAX,
    RESULT_MAX,
    STATUS_MAX,
)
from app.raw_data.constants import EXACT_COLLATION, ID_MAX

OPEN_BIN_EXPRESSION = (
    "CASE WHEN status IN ("
    + ", ".join(f"'{status.value}'" for status in OPEN_STATUSES)
    + ") THEN bin_id ELSE NULL END"
)


def _exact(length: int) -> String:
    return String(length, collation=EXACT_COLLATION)


class InspectionRequest(UUIDPrimaryKeyMixin, Base):
    """수거 점검 요청 1건."""

    __tablename__ = "inspection_requests"
    __table_args__ = table_args(
        # 수거함별 요청(외래 키 인덱스를 겸함)
        Index(None, "bin_id", "created_at"),
        # 요청자 본인의 수거함 요청(외래 키 인덱스를 겸함)
        Index(None, "requester_member_id", "bin_id", "created_at"),
        # 관리자 요청 목록(⑧-1)
        Index(None, "status", "created_at"),
    )

    bin_id: Mapped[str] = mapped_column(
        _exact(ID_MAX), ForeignKey("raw_bins.bin_id"), nullable=False
    )
    # 요청 당시 수거함의 구역(raw_bins.zone_id)
    zone_id: Mapped[str] = mapped_column(_exact(ID_MAX), nullable=False)
    requester_member_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("member.id"), nullable=False
    )
    reason: Mapped[str] = mapped_column(String(REASON_MAX), nullable=False)
    status: Mapped[str] = mapped_column(String(STATUS_MAX), nullable=False)
    result: Mapped[str | None] = mapped_column(String(RESULT_MAX), nullable=True)
    result_reason: Mapped[str | None] = mapped_column(String(REASON_MAX), nullable=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)
    processed_by_member_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBinary(), ForeignKey("member.id"), nullable=True, index=True
    )
    processed_at: Mapped[datetime | None] = mapped_column(KSTDateTimeColumn(), nullable=True)
    # 처리 중일 때만 bin_id(생성 열). 고유 제약으로 수거함마다 처리 중 요청 1건(R6)
    open_bin_id: Mapped[str | None] = mapped_column(
        _exact(ID_MAX), Computed(OPEN_BIN_EXPRESSION, persisted=True), unique=True
    )


class InspectionRequestHistory(UUIDPrimaryKeyMixin, Base):
    """점검 요청 이력(E4)."""

    __tablename__ = "inspection_request_history"

    request_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("inspection_requests.id"), nullable=False, index=True
    )
    actor_member_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("member.id"), nullable=False, index=True
    )
    action: Mapped[str] = mapped_column(String(ACTION_MAX), nullable=False)
    # 등록(CREATE)은 이전 상태가 없다(NULL)
    from_status: Mapped[str | None] = mapped_column(String(STATUS_MAX), nullable=True)
    to_status: Mapped[str] = mapped_column(String(STATUS_MAX), nullable=False)
    result: Mapped[str | None] = mapped_column(String(RESULT_MAX), nullable=True)
    # 등록은 요청 사유, 상태 변경(⑧-2)은 처리 사유(검토 중은 NULL)
    reason: Mapped[str | None] = mapped_column(String(REASON_MAX), nullable=True)
    # 이 작업 뒤의 요청 version
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False, index=True)
