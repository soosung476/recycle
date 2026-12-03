import os

import pytest

from app.core.db import UnsafeTestDatabaseError, ensure_test_database_url
from tests.conftest import prepare_test_environment


@pytest.mark.parametrize(
    "url",
    [
        "mariadb+pymysql://u:p@127.0.0.1:3306/recycle?charset=utf8mb4",
        "mariadb+pymysql://u:p@127.0.0.1:3306/recycle_test_backup",
        "mariadb+pymysql://u:p@127.0.0.1:3306/test_recycle",
        "mariadb+pymysql://u:p@127.0.0.1:3306/recycle_TEST",
        "mariadb+pymysql://u:p@127.0.0.1:3306/_test",
        "mariadb+pymysql://u:p@127.0.0.1:3306/",
        "mariadb+pymysql://u:p@127.0.0.1:3306",
        "not a url",
    ],
)
def test_rejects_database_not_ending_with_test(url: str) -> None:
    with pytest.raises(UnsafeTestDatabaseError):
        ensure_test_database_url(url)


def test_accepts_database_ending_with_test() -> None:
    url = ensure_test_database_url(
        "mariadb+pymysql://u:p@127.0.0.1:3306/recycle_test?charset=utf8mb4"
    )
    assert url.database == "recycle_test"


def test_rejection_message_does_not_leak_password() -> None:
    with pytest.raises(UnsafeTestDatabaseError) as excinfo:
        ensure_test_database_url("mariadb+pymysql://u:S3cretPassw0rd@127.0.0.1:3306/recycle")
    assert "S3cretPassw0rd" not in str(excinfo.value)


def test_session_preparation_refuses_non_test_database(monkeypatch: pytest.MonkeyPatch) -> None:
    before = os.environ["DATABASE_URL"]
    monkeypatch.setenv("TEST_DATABASE_URL", "mariadb+pymysql://u:p@127.0.0.1:3306/recycle")

    with pytest.raises(UnsafeTestDatabaseError):
        prepare_test_environment()

    # 거부되면 앱 DB 설정을 바꾸지 않고(마이그레이션도 하지 않고) 멈춘다.
    assert os.environ["DATABASE_URL"] == before
