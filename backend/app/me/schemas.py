"""내 정보 스키마(명세 7.1 '내 회원 상세에서 수정할 수 있는 항목').

수정 요청은 표시 이름·이메일·휴대전화만 받고, 그 밖의 필드(아이디·역할·상태 등)가 오면 400으로
거부한다(`extra="forbid"`). 보내지 않은 필드는 바꾸지 않는다. 이름은 프런트엔드 계약
(`frontend/src/api/types.ts`)과 같게 둔다(F4).
"""

from pydantic import BaseModel, ConfigDict, Field, ValidationInfo, field_validator

from app.core.kst import KSTDateTime
from app.core.security import decrypt_pii
from app.members import validation
from app.members.models import Member
from app.members.schemas import (
    AccountStatus,
    ApiRole,
    RegisteredVia,
    account_status,
    api_role,
    registered_via,
)


class MyProfile(BaseModel):
    """내 정보(`GET`·`PATCH /api/v1/me` 응답)."""

    login_id: str = Field(description="로그인 아이디(조회 전용)")
    display_name: str
    email: str = Field(description="이메일 전체 값(본인 상세)")
    phone: str | None = Field(description="휴대전화 번호 전체 값(숫자만), 없으면 null")
    role: ApiRole = Field(description="역할(조회 전용): super_admin·mid_admin·admin·user")
    status: AccountStatus = Field(description="계정 상태(조회 전용): active·inactive")
    created_at: KSTDateTime = Field(description="가입일(조회 전용)")
    registered_via: RegisteredVia = Field(
        description="등록 경로(조회 전용): self 직접 가입, admin 관리자 등록"
    )

    @classmethod
    def of(cls, member: Member) -> "MyProfile":
        return cls(
            login_id=member.login_id,
            display_name=member.display_name,
            email=decrypt_pii(member.email_encrypted),
            phone=decrypt_pii(member.phone_encrypted) if member.phone_encrypted else None,
            role=api_role(member.role.role_code),
            status=account_status(member),
            created_at=member.created_at,
            registered_via=registered_via(member),
        )


class UpdateMyProfileRequest(BaseModel):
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


class ChangePasswordRequest(BaseModel):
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


class ChangeTemporaryPasswordRequest(BaseModel):
    """임시 비밀번호 변경 입력(변경 필요 표시가 있는 회원만)."""

    model_config = ConfigDict(extra="forbid")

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
