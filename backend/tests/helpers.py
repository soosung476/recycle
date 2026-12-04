from typing import Any

from app.core.config import Settings

DUMMY_KEY = "test-dummy-key-0123456789abcdefghijklmnop"
# PII_ENCRYPTION_KEY는 Fernet 키 형식이어야 한다(32바이트 URL-safe base64, 더미 값).
DUMMY_FERNET_KEY = "dGVzdC1kdW1teS1waWkta2V5LTAxMjM0NTY3ODlhYmM="


def make_settings(**overrides: Any) -> Settings:
    """`.env` 없이 필수값을 더미로 채운 설정(환경 변수는 여전히 읽힘)."""
    values: dict[str, Any] = {
        "database_url": "mariadb+pymysql://u:p@127.0.0.1:3306/x",
        "test_database_url": "mariadb+pymysql://u:p@127.0.0.1:3306/x_test",
        "jwt_secret_key": DUMMY_KEY,
        "pii_encryption_key": DUMMY_FERNET_KEY,
        "email_hmac_key": DUMMY_KEY,
    }
    values.update(overrides)
    return Settings(_env_file=None, **values)
