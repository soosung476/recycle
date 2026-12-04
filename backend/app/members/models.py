"""역할·회원·회원 이력 테이블.

- `member.login_id`(소문자)와 `member.email_hash`(정규화 이메일의 HMAC-SHA256)에 DB 고유 제약을
  둔다. 소프트 삭제한 회원도 행이 남으므로 같은 아이디·이메일로 다시 가입할 수 없다.
- 이메일·휴대전화는 Fernet 암호문만 저장한다(`app.core.security`).
- 회원 이력에는 바뀐 항목의 *이름*만 남기고 이메일·휴대전화·비밀번호 값은 넣지 않는다.
"""

import uuid
from datetime import datetime

from sqlalchemy import CHAR, Boolean, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.kst import now_kst
from app.core.orm import (
    Base,
    KSTDateTimeColumn,
    SoftDeleteMixin,
    TimestampMixin,
    UUIDBinary,
    UUIDPrimaryKeyMixin,
)
from app.members.constants import RegistrationSource, RoleCode


class Role(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "role"

    code: Mapped[str] = mapped_column(String(20), nullable=False, unique=True)
    name: Mapped[str] = mapped_column(String(50), nullable=False)
    # 상하 비교용 등급(클수록 상위)
    level: Mapped[int] = mapped_column(Integer, nullable=False)

    @property
    def role_code(self) -> RoleCode:
        return RoleCode(self.code)


class Member(UUIDPrimaryKeyMixin, TimestampMixin, SoftDeleteMixin, Base):
    __tablename__ = "member"

    login_id: Mapped[str] = mapped_column(String(30), nullable=False, unique=True)
    display_name: Mapped[str] = mapped_column(String(50), nullable=False)
    email_encrypted: Mapped[str] = mapped_column(String(512), nullable=False)
    email_hash: Mapped[str] = mapped_column(CHAR(64), nullable=False, unique=True)
    phone_encrypted: Mapped[str | None] = mapped_column(String(255), nullable=True)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    role_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("role.id"), nullable=False, index=True
    )
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    registration_source: Mapped[str] = mapped_column(
        String(10), nullable=False, default=RegistrationSource.SELF.value
    )
    must_change_password: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    failed_login_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    locked_until: Mapped[datetime | None] = mapped_column(KSTDateTimeColumn(), nullable=True)

    # 매 요청 역할 코드가 필요하므로 회원과 함께 읽는다.
    role: Mapped[Role] = relationship(lazy="joined", innerjoin=True)


class MemberHistory(UUIDPrimaryKeyMixin, Base):
    """회원 변경 이력(E4). 값은 남기지 않고 바뀐 항목 이름만 쉼표로 이어 남긴다."""

    __tablename__ = "member_history"

    member_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("member.id"), nullable=False, index=True
    )
    # 작업자(본인·관리자). 콘솔 시드 명령처럼 작업자 계정이 없으면 NULL
    actor_member_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBinary(), ForeignKey("member.id"), nullable=True, index=True
    )
    action: Mapped[str] = mapped_column(String(40), nullable=False)
    # TEXT: 담당 구역 배정(스토리 ⑤)은 추가·해제한 zone_id 목록까지 남기므로 255자를 넘을 수 있다
    changed_fields: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        KSTDateTimeColumn(), nullable=False, default=now_kst, index=True
    )
