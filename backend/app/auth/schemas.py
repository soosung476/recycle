"""인증 요청·응답 스키마. 요청의 알 수 없는 필드는 400으로 거부한다.

응답에는 토큰 값을 넣지 않는다(토큰은 HttpOnly 쿠키로만 준다). 이름은 프런트엔드 계약
(`frontend/src/api/types.ts`)과 같게 두어 `openapi.json`에서 같은 이름의 타입이 생기게 한다(F4).
"""

import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, ValidationInfo, field_validator

from app.auth.constants import LOGIN_HISTORY_LOGIN_ID_MAX
from app.core.kst import KSTDateTime
from app.members import validation
from app.members.models import Member
from app.members.schemas import ApiRole, api_role
from app.members.service import NewMember


class SignupRequest(BaseModel):
    """회원 가입 입력(명세 7.1 '회원 가입 입력 항목')."""

    model_config = ConfigDict(extra="forbid")

    login_id: str = Field(
        description="앞뒤 공백 제거·소문자로 바꾼 뒤 영문·숫자·`_`·`-` 4~20자(`.` 불가)"
    )
    display_name: str = Field(description="1~50자(앞뒤 공백 제거)")
    email: str = Field(description="이메일(최대 254자, 대소문자 구분 없음)")
    phone: str | None = Field(
        default=None, description="선택. 공백·하이픈 제거 후 숫자 10~11자리. 빈 값은 없음"
    )
    password: str = Field(description="12~128자. 공백을 지우지 않고 조합 규칙 없음")
    password_confirm: str = Field(description="비밀번호와 같아야 함")

    @field_validator("login_id")
    @classmethod
    def _login_id(cls, value: str) -> str:
        return validation.normalize_login_id(value)

    @field_validator("display_name")
    @classmethod
    def _display_name(cls, value: str) -> str:
        return validation.normalize_display_name(value)

    @field_validator("email")
    @classmethod
    def _email(cls, value: str) -> str:
        return validation.normalize_email(value)

    @field_validator("phone")
    @classmethod
    def _phone(cls, value: str | None) -> str | None:
        return validation.normalize_phone(value)

    @field_validator("password")
    @classmethod
    def _password(cls, value: str) -> str:
        return validation.check_password(value)

    @field_validator("password_confirm")
    @classmethod
    def _password_confirm(cls, value: str, info: ValidationInfo) -> str:
        password = info.data.get("password")
        if password is not None:  # 비밀번호 자체가 틀렸으면 그 오류가 먼저 나간다
            validation.check_password_confirm(password, value)
        return value

    def to_new_member(self) -> NewMember:
        return NewMember(
            login_id=self.login_id,
            display_name=self.display_name,
            email=self.email,
            phone=self.phone,
            password=self.password,
        )


class LoginRequest(BaseModel):
    """사용자 로그인과 관리자 로그인이 같은 본문을 쓴다.

    형식이 틀린 아이디도 401로 처리하도록 길이만 제한한다.
    """

    model_config = ConfigDict(extra="forbid")

    login_id: str = Field(min_length=1, max_length=LOGIN_HISTORY_LOGIN_ID_MAX)
    password: str = Field(min_length=1, max_length=validation.PASSWORD_MAX)


class AuthUser(BaseModel):
    """로그인한 회원 요약."""

    id: uuid.UUID
    login_id: str = Field(examples=["alice01"])
    display_name: str = Field(examples=["앨리스"])
    role: ApiRole = Field(description="역할: super_admin·mid_admin·admin·user")
    must_change_password: bool = Field(description="임시 비밀번호를 바꿔야 하는지")

    @classmethod
    def of(cls, member: Member) -> "AuthUser":
        return cls(
            id=member.id,
            login_id=member.login_id,
            display_name=member.display_name,
            role=api_role(member.role.role_code),
            must_change_password=member.must_change_password,
        )


class AuthSession(BaseModel):
    """로그인·관리자 로그인·로그인 상태 조회 응답."""

    user: AuthUser
    access_expires_at: KSTDateTime = Field(
        description="현재 액세스 토큰의 만료 시각(JWT `exp`와 같은 초, KST)"
    )

    @classmethod
    def of(cls, member: Member, access_expires_at: datetime) -> "AuthSession":
        return cls(user=AuthUser.of(member), access_expires_at=access_expires_at)


class RefreshResponse(BaseModel):
    """토큰 갱신 응답."""

    access_expires_at: KSTDateTime = Field(
        description="새 액세스 토큰의 만료 시각(JWT `exp`와 같은 초, KST)"
    )
