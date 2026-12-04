import base64
import stat
import sys
import tomllib
from pathlib import Path

import pytest
from dotenv import dotenv_values

from app.core.config import BACKEND_DIR
from scripts import init_env, setup_local_db
from scripts.setup_local_db import SetupError, build_sql, plan_from_urls, redact

DEV = "mariadb+pymysql://recycle_app:{pw}@127.0.0.1:3306/recycle?charset=utf8mb4"
TEST = "mariadb+pymysql://recycle_app:{pw}@127.0.0.1:3306/recycle_test?charset=utf8mb4"
PASSWORD = "Abcdefghijklmnop_1234-xyz"


# ---- init_env.py ----


def test_generated_secrets_have_expected_formats() -> None:
    values = init_env.generate_secrets()

    assert setup_local_db.PASSWORD.fullmatch(values["DB_PASSWORD"])
    assert len(base64.urlsafe_b64decode(values["PII_ENCRYPTION_KEY"])) == 32
    assert len(values["JWT_SECRET_KEY"]) >= 32 and len(values["EMAIL_HMAC_KEY"]) >= 32
    assert init_env.generate_secrets() != values  # 매번 새 무작위 값


def test_env_example_renders_to_complete_env(tmp_path: Path) -> None:
    env_file = tmp_path / ".env"
    template = init_env.EXAMPLE_FILE.read_text(encoding="utf-8")

    assert init_env.write_env(env_file, template) is True

    values = dotenv_values(env_file)
    assert all(value and "<" not in value for value in values.values())
    assert stat.S_IMODE(env_file.stat().st_mode) == 0o600
    for key in ("DATABASE_URL", "TEST_DATABASE_URL", "JWT_SECRET_KEY", "PII_ENCRYPTION_KEY"):
        assert values[key]
    for key in ("EMAIL_HMAC_KEY", "CORS_ALLOW_ORIGINS", "UPLOAD_RATE_LIMIT_ENABLED"):
        assert values[key]
    assert values["LOG_FILE"] and values["SCHEDULER_ENABLED"] == "true"
    # 두 URL은 같은 무작위 비밀번호를 쓴다.
    plan = plan_from_urls(values["DATABASE_URL"], values["TEST_DATABASE_URL"], None)
    assert plan.databases == ("recycle", "recycle_test")


def test_existing_env_is_not_overwritten_without_force(tmp_path: Path) -> None:
    env_file = tmp_path / ".env"
    env_file.write_text("KEEP=1\n", encoding="utf-8")

    assert init_env.write_env(env_file, "X=<DB_PASSWORD>\n") is False
    assert env_file.read_text(encoding="utf-8") == "KEEP=1\n"
    assert init_env.write_env(env_file, "X=<DB_PASSWORD>\n", force=True) is True
    assert env_file.read_text(encoding="utf-8").startswith("X=")


def test_unknown_placeholder_is_an_error() -> None:
    with pytest.raises(KeyError):
        init_env.render_env("X=<UNKNOWN>", {})


def test_env_example_contains_no_real_secret() -> None:
    values = dotenv_values(init_env.EXAMPLE_FILE)
    assert "<DB_PASSWORD>" in values["DATABASE_URL"]
    for key in ("JWT_SECRET_KEY", "PII_ENCRYPTION_KEY", "EMAIL_HMAC_KEY"):
        assert values[key] == f"<{key}>"


# ---- setup_local_db.py ----


def test_plan_and_sql_grant_only_two_schemas() -> None:
    plan = plan_from_urls(DEV.format(pw=PASSWORD), TEST.format(pw=PASSWORD), None)
    sql = build_sql(plan)

    assert plan.user == "recycle_app" and plan.password == PASSWORD
    assert "CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci" in sql
    grants = [line for line in sql.splitlines() if line.startswith("GRANT")]
    assert len(grants) == 4
    assert all(" ON `recycle`.* " in g or " ON `recycle_test`.* " in g for g in grants)
    assert "*.*" not in sql
    for host in ("localhost", "127.0.0.1"):
        assert f"REVOKE ALL PRIVILEGES, GRANT OPTION FROM 'recycle_app'@'{host}';" in sql
        assert f"CREATE USER IF NOT EXISTS 'recycle_app'@'{host}'" in sql


def test_password_override_and_redaction() -> None:
    other = "Zyxwvutsrqponmlk_9876"
    plan = plan_from_urls(DEV.format(pw=PASSWORD), TEST.format(pw=PASSWORD), other)
    sql = build_sql(plan)

    assert plan.password == other
    assert other not in redact(sql, other)
    assert redact("IDENTIFIED BY PASSWORD '*ABCDEF'", other) == "IDENTIFIED BY PASSWORD '****'"


@pytest.mark.parametrize(
    ("dev", "test", "password"),
    [
        (DEV.format(pw=PASSWORD), DEV.format(pw=PASSWORD), None),  # 테스트 DB명이 _test 아님
        (DEV.format(pw=PASSWORD), TEST.format(pw="Other_password_123"), None),  # 계정 불일치
        (DEV.format(pw="short"), TEST.format(pw="short"), None),  # 짧은 비밀번호
        (DEV.format(pw=PASSWORD), TEST.format(pw=PASSWORD), "bad'quote_password_1"),
        (
            DEV.format(pw=PASSWORD).replace("/recycle?", "/recycle;drop?"),
            TEST.format(pw=PASSWORD),
            None,
        ),
        (TEST.format(pw=PASSWORD), TEST.format(pw=PASSWORD), None),  # 같은 DB
    ],
)
def test_invalid_plans_are_rejected(dev: str, test: str, password: str | None) -> None:
    with pytest.raises(SetupError):
        plan_from_urls(dev, test, password)


def test_dry_run_prints_sql_without_password(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("DATABASE_URL", DEV.format(pw=PASSWORD))
    monkeypatch.setenv("TEST_DATABASE_URL", TEST.format(pw=PASSWORD))
    monkeypatch.delenv("RECYCLE_DB_PASSWORD", raising=False)

    assert setup_local_db.main(["--dry-run"]) == 0

    out = capsys.readouterr().out
    assert "CREATE DATABASE IF NOT EXISTS `recycle_test`" in out
    assert PASSWORD not in out and "'****'" in out


def test_missing_client_reports_error(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("DATABASE_URL", DEV.format(pw=PASSWORD))
    monkeypatch.setenv("TEST_DATABASE_URL", TEST.format(pw=PASSWORD))

    assert setup_local_db.main(["--mariadb", "/nonexistent/mariadb-client"]) == 1
    assert PASSWORD not in capsys.readouterr().err


def test_client_error_output_is_redacted(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # 회귀: mariadb 클라이언트가 실패하며 받은 SQL(비밀번호 포함)을 오류에 인용해도 가린다.
    monkeypatch.setenv("DATABASE_URL", DEV.format(pw=PASSWORD))
    monkeypatch.setenv("TEST_DATABASE_URL", TEST.format(pw=PASSWORD))
    monkeypatch.delenv("RECYCLE_DB_PASSWORD", raising=False)

    # 가짜 클라이언트(현재 Python): 표준 입력(SQL)을 그대로 stderr에 쓰고 실패한다.
    fake_client = "-c 'import sys; sys.stderr.write(sys.stdin.read()); sys.exit(1)'"
    code = setup_local_db.main(["--mariadb", sys.executable, "--admin-args", fake_client])

    err = capsys.readouterr().err
    assert code == 1
    assert "mariadb 클라이언트 실행 실패" in err and "IDENTIFIED BY '****'" in err
    assert PASSWORD not in err


def test_directly_imported_packages_are_declared() -> None:
    # 회귀: scripts·tests가 직접 import하는 python-dotenv가 전이 의존성으로만 설치되던 문제
    project = tomllib.loads((BACKEND_DIR / "pyproject.toml").read_text(encoding="utf-8"))
    declared = {
        dependency.split(">")[0].split("[")[0].split("=")[0].strip().lower()
        for dependency in project["project"]["dependencies"]
    }
    assert "python-dotenv" in declared
