"""리프레시 토큰 묶음·리프레시 토큰·로그인 이력 테이블.

- 묶음(family) 하나가 로그인 한 번이다. 묶음 만료 = 로그인 시각 + 24시간이며, 회전으로 새로 만든
  리프레시 토큰도 같은 묶음 만료를 이어받는다.
- 리프레시 토큰 값은 저장하지 않고 SHA-256 16진 해시만 고유 제약 열에 저장한다.
- 로그인 이력(A19)은 성공·실패를 모두 남긴다(입력 아이디, 회원 ID, 시각, IP, 결과).
"""

import uuid
from datetime import datetime

from sqlalchemy import CHAR, ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.orm import Base, KSTDateTimeColumn, UUIDBinary, UUIDPrimaryKeyMixin


class RefreshTokenFamily(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "refresh_token_family"

    member_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("member.id"), nullable=False, index=True
    )
    logged_in_at: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False, index=True)
    revoked_at: Mapped[datetime | None] = mapped_column(
        KSTDateTimeColumn(), nullable=True, index=True
    )

    def is_usable(self, now: datetime) -> bool:
        return self.revoked_at is None and now < self.expires_at

    def remaining_seconds(self, now: datetime) -> int:
        return max(0, int((self.expires_at - now).total_seconds()))


class RefreshToken(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "refresh_token"

    family_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(),
        ForeignKey("refresh_token_family.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    token_hash: Mapped[str] = mapped_column(CHAR(64), nullable=False, unique=True)
    created_at: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False, index=True)
    used_at: Mapped[datetime | None] = mapped_column(KSTDateTimeColumn(), nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(KSTDateTimeColumn(), nullable=True)


class LoginHistory(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "login_history"

    # 정규화(앞뒤 공백 제거·소문자)한 입력 아이디(최대 100자로 자름)
    login_id: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    member_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBinary(), ForeignKey("member.id"), nullable=True, index=True
    )
    attempted_at: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False, index=True)
    ip_address: Mapped[str | None] = mapped_column(String(45), nullable=True)
    result: Mapped[str] = mapped_column(String(30), nullable=False)
