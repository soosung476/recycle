"""내 정보 스키마(명세 7.1 '내 회원 상세에서 수정할 수 있는 항목').

수정 요청은 표시 이름·이메일·휴대전화만 받고, 그 밖의 필드(아이디·역할·상태 등)가 오면 400으로
거부한다(`extra="forbid"`). 보내지 않은 필드는 바꾸지 않는다.
"""

import uuid

from pydantic import BaseModel, ConfigDict, Field, ValidationInfo, field_validator

from app.core.kst import KSTDateTime
from app.core.security import decrypt_pii
from app.members import validation
from app.members.models import Member
from app.members.schemas import RoleSummary


class ProfileResponse(BaseModel):
    id: uuid.UUID
    login_id: str = Field(description="로그인 아이디(조회 전용)")
    display_name: str
    email: str = Field(description="이메일 전체 값(본인 상세)")
    phone: str | None = Field(description="휴대전화 번호 전체 값(숫자만), 없으면 null")
    role: RoleSummary = Field(description="역할(조회 전용)")
    is_active: bool = Field(description="계정 상태: 활성 여부(조회 전용)")
    created_at: KSTDateTime = Field(description="가입일(조회 전용)")
    registration_source: str = Field(
        examples=["SELF"], description="등록 경로: SELF 직접 가입, ADMIN 관리자 등록(조회 전용)"
    )

    @classmethod
    def of(cls, member: Member) -> "ProfileResponse":
        return cls(
            id=member.id,
            login_id=member.login_id,
            display_name=member.display_name,
            email=decrypt_pii(member.email_encrypted),
            phone=decrypt_pii(member.phone_encrypted) if member.phone_encrypted else None,
            role=RoleSummary(code=member.role.code, name=member.role.name),
            is_active=member.is_active,
            created_at=member.created_at,
            registration_source=member.registration_source,
        )


class ProfileUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    display_name: str | None = Field(default=None, description="1~50자(앞뒤 공백 제거)")
    email: str | None = Field(default=None, description="이메일(본인 기존 주소는 중복 아님)")
    phone: str | None = Field(
        default=None, description="숫자 10~11자리(공백·하이픈 제거). null 또는 빈 값이면 삭제"
    )

    @field_validator("display_name")
    @classmethod
    def _display_name(cls, value: str | None) -> str:
        if value is None:
            raise ValueError("표시 이름을 입력하세요.")
        return validation.normalize_display_name(value)

    @field_validator("email")
    @classmethod
    def _email(cls, value: str | None) -> str:
        if value is None:
            raise ValueError("이메일을 입력하세요.")
        return validation.normalize_email(value)

    @field_validator("phone")
    @classmethod
    def _phone(cls, value: str | None) -> str | None:
        return validation.normalize_phone(value)


class PasswordChangeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    current_password: str = Field(min_length=1, max_length=validation.PASSWORD_MAX)
    new_password: str = Field(description="12~128자")
    new_password_confirm: str

    @field_validator("new_password")
    @classmethod
    def _new_password(cls, value: str) -> str:
        return validation.check_password(value)

    @field_validator("new_password_confirm")
    @classmethod
    def _new_password_confirm(cls, value: str, info: ValidationInfo) -> str:
        password = info.data.get("new_password")
        if password is not None:
            validation.check_password_confirm(password, value)
        return value
