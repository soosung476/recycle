"""인증 요청 스키마. 알 수 없는 필드는 400으로 거부한다."""

from pydantic import BaseModel, ConfigDict, Field, ValidationInfo, field_validator

from app.auth.constants import LOGIN_HISTORY_LOGIN_ID_MAX
from app.members import validation
from app.members.service import NewMember


class SignupRequest(BaseModel):
    """회원 가입 입력(명세 7.1 '회원 가입 입력 항목')."""

    model_config = ConfigDict(extra="forbid")

    login_id: str = Field(description="영문 소문자·숫자·.·_·- 4~30자(대문자는 소문자로 저장)")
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
    """로그인 입력. 형식이 틀린 아이디도 401로 처리하도록 길이만 제한한다."""

    model_config = ConfigDict(extra="forbid")

    login_id: str = Field(min_length=1, max_length=LOGIN_HISTORY_LOGIN_ID_MAX)
    password: str = Field(min_length=1, max_length=validation.PASSWORD_MAX)


class TemporaryPasswordChangeRequest(BaseModel):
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
