from pathlib import Path

import pytest
from pydantic import ValidationError

from app.core.config import BACKEND_DIR, DEFAULT_CORS_ORIGIN
from tests.helpers import make_settings


def test_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in (
        "CORS_ALLOW_ORIGINS",
        "UPLOAD_RATE_LIMIT_ENABLED",
        "SCHEDULER_ENABLED",
        "LOG_FILE",
    ):
        monkeypatch.delenv(name, raising=False)
    settings = make_settings()

    assert settings.cors_allow_origins == [DEFAULT_CORS_ORIGIN] == ["http://localhost:5173"]
    assert settings.upload_rate_limit_enabled is True
    assert settings.scheduler_enabled is True
    assert settings.log_file == BACKEND_DIR / "logs" / "app.log"


def test_reads_environment_variables(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CORS_ALLOW_ORIGINS", "http://localhost:5173, http://127.0.0.1:5173")
    monkeypatch.setenv("UPLOAD_RATE_LIMIT_ENABLED", "false")
    monkeypatch.setenv("SCHEDULER_ENABLED", "false")
    monkeypatch.setenv("LOG_FILE", "/tmp/recycle/app.log")
    settings = make_settings()

    assert settings.cors_allow_origins == ["http://localhost:5173", "http://127.0.0.1:5173"]
    assert settings.upload_rate_limit_enabled is False
    assert settings.scheduler_enabled is False
    assert settings.log_file == Path("/tmp/recycle/app.log")


def test_wildcard_cors_origin_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CORS_ALLOW_ORIGINS", "*")
    with pytest.raises(ValidationError):
        make_settings()


@pytest.mark.parametrize("field", ["jwt_secret_key", "pii_encryption_key", "email_hmac_key"])
def test_placeholder_or_short_secret_is_rejected(field: str) -> None:
    with pytest.raises(ValidationError):
        make_settings(**{field: "<JWT_SECRET_KEY_PLACEHOLDER_VALUE_XXXXXXXX>"})
    with pytest.raises(ValidationError):
        make_settings(**{field: "short"})


def test_secrets_are_hidden_in_repr() -> None:
    settings = make_settings(database_url="mariadb+pymysql://u:VeryS3cret@127.0.0.1/x")
    assert "VeryS3cret" not in repr(settings)
