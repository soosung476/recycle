"""앱 설정. 환경 변수와 `backend/.env`를 pydantic-settings로 읽는다.

환경 변수가 `.env`보다 우선한다. 변수명은 필드명을 대문자로 쓴 것이다(예: `DATABASE_URL`).
비밀값(DB URL·키)은 `SecretStr`로 감싸 repr·로그에 그대로 찍히지 않게 한다.
"""

from functools import lru_cache
from pathlib import Path
from typing import Annotated

from cryptography.fernet import Fernet
from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[2]
ENV_FILE = BACKEND_DIR / ".env"
DEFAULT_CORS_ORIGIN = "http://localhost:5173"


class LogSettings(BaseSettings):
    """로그 설정만 읽는다(`LOG_FILE`·`LOG_LEVEL`).

    gunicorn 마스터(`gunicorn.conf.py`)는 비밀값 없이 이것만 읽어 로그 파일을 정한다.
    그래서 `.env`의 비밀값이 잘못돼 워커가 뜨지 못해도 그 원인은 같은 로그 파일에 남는다.
    """

    model_config = SettingsConfigDict(
        env_file=ENV_FILE,
        env_file_encoding="utf-8",
        extra="ignore",
        # 설정 오류 메시지(기동 실패 로그)에 입력값(비밀 키·DB URL)을 싣지 않는다.
        hide_input_in_errors=True,
    )

    # 상대 경로는 backend/ 기준
    log_file: Path = Path("logs/app.log")
    log_level: str = "INFO"

    @field_validator("log_file")
    @classmethod
    def _resolve_log_file(cls, value: Path) -> Path:
        return value if value.is_absolute() else BACKEND_DIR / value


class Settings(LogSettings):
    # DB: mariadb+pymysql://<계정>:<비밀번호>@127.0.0.1:3306/<DB명>?charset=utf8mb4
    database_url: SecretStr
    test_database_url: SecretStr

    # 비밀 키: JWT 서명(HS256), 개인정보 암호화(Fernet 키 형식), 이메일 중복 검사 HMAC
    jwt_secret_key: SecretStr = Field(min_length=32)
    pii_encryption_key: SecretStr = Field(min_length=32)
    email_hmac_key: SecretStr = Field(min_length=32)

    # 쉼표로 구분한 허용 출처 목록
    cors_allow_origins: Annotated[list[str], NoDecode] = [DEFAULT_CORS_ORIGIN]

    upload_rate_limit_enabled: bool = True
    scheduler_enabled: bool = True

    @field_validator("cors_allow_origins", mode="before")
    @classmethod
    def _split_origins(cls, value: object) -> object:
        if isinstance(value, str):
            return [origin.strip() for origin in value.split(",") if origin.strip()]
        return value

    @field_validator("cors_allow_origins")
    @classmethod
    def _reject_wildcard_origin(cls, value: list[str]) -> list[str]:
        # 쿠키 인증(allow_credentials=True)을 쓰므로 와일드카드 출처는 허용하지 않는다.
        if any("*" in origin for origin in value):
            raise ValueError("CORS 허용 출처에 와일드카드(*)를 쓸 수 없습니다.")
        return value

    @field_validator("jwt_secret_key", "pii_encryption_key", "email_hmac_key")
    @classmethod
    def _reject_placeholder(cls, value: SecretStr) -> SecretStr:
        if value.get_secret_value().startswith("<"):
            raise ValueError(".env.example의 자리표시자를 실제 값으로 바꾸세요.")
        return value

    @field_validator("pii_encryption_key")
    @classmethod
    def _require_fernet_key(cls, value: SecretStr) -> SecretStr:
        # 잘못된 키로 기동한 뒤 첫 가입에서 500이 나지 않도록 기동 때 확인한다(값은 싣지 않음).
        try:
            Fernet(value.get_secret_value())
        except (ValueError, TypeError):
            raise ValueError(
                "PII_ENCRYPTION_KEY는 Fernet 키(32바이트를 URL-safe base64로 인코딩한 값)여야 "
                "합니다. scripts/init_env.py가 만든 값을 쓰세요."
            ) from None
        return value


@lru_cache
def get_settings() -> Settings:
    return Settings()
