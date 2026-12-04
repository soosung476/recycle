"""회원 담당 구역(K6): 회원-구역 테이블.

- 한 회원에 구역 여러 개. (회원, zone_id)는 한 행만 둔다(고유). 해제는 `deleted_at` 표시(소프트
  삭제)이고, 다시 배정하면 같은 행을 되살린다(배정자·배정 시각을 새로 씀).
- `zone_id`는 `raw_bins.zone_id`(업무 키, 고유 아님)와 같은 값이다. 배정 API가 raw_bins에 있는
  구역만 받는다. 원본과 같은 이진 콜레이션으로 정확히 비교한다.
- 변경 내역은 회원 이력(`member_history`, 작업 `ASSIGN_ZONES`)에 남긴다.
"""

import uuid
from datetime import datetime

from sqlalchemy import ForeignKey, Index, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.orm import (
    Base,
    KSTDateTimeColumn,
    SoftDeleteMixin,
    UUIDBinary,
    UUIDPrimaryKeyMixin,
    table_args,
)
from app.raw_data.constants import EXACT_COLLATION, ID_MAX


class MemberZone(UUIDPrimaryKeyMixin, SoftDeleteMixin, Base):
    __tablename__ = "member_zone"
    __table_args__ = table_args(
        UniqueConstraint("member_id", "zone_id"),
        Index(None, "zone_id"),
    )

    member_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("member.id"), nullable=False
    )
    zone_id: Mapped[str] = mapped_column(String(ID_MAX, collation=EXACT_COLLATION), nullable=False)
    # 배정한 관리자(마지막으로 배정·다시 배정한 사람)
    assigned_by_member_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBinary(), ForeignKey("member.id"), nullable=True, index=True
    )
    assigned_at: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)
