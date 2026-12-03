"""역할 시드·최초 최고관리자 생성 명령(AC-2). 스토리 ③에서 시드에 메뉴·기본 권한·기본 위임이
더해졌다(그 내용은 `tests/test_permission_seed.py`)."""

import io
import os
import subprocess
import sys
import threading
from collections.abc import Callable, Iterator
from contextlib import nullcontext
from typing import Any

import pytest
from sqlalchemy import Engine, func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import cli
from app.cli import SUPERADMIN_ENV, Console, main
from app.core.config import BACKEND_DIR
from app.core.db import get_sessionmaker
from app.core.security import decrypt_pii, verify_password
from app.members.constants import ROLE_SPECS, RoleCode
from app.members.models import Member, MemberHistory, Role
from app.models import Base
from tests.auth_support import make_member
from tests.concurrency_support import (
    delete_committed_members,
    delete_permission_data,
    wait_for_blocked_locking_read,
    wait_for_blocked_statement,
)

ROOT_PASSWORD = "Root super secret 123"
# 역할 다음 단계(메뉴·기본 권한·기본 위임)의 출력: 처음 실행과 데이터가 이미 있을 때
PERMISSION_SEED_FIRST = (
    "메뉴: 추가 19개, 갱신 0개, 전체 19개\n"
    "기본 권한: 접근권 추가 23개, 실행권 추가 45개\n"
    "기본 위임: 추가 31개, 전체 31개\n"
)
PERMISSION_SEED_AGAIN = (
    "메뉴: 추가 0개, 갱신 0개, 전체 19개\n"
    "기본 권한: 접근권 추가 0개, 실행권 추가 0개\n"
    "기본 위임: 추가 0개, 전체 31개\n"
)
ROOT_ENV = {
    SUPERADMIN_ENV["login_id"]: "  Root01 ",
    SUPERADMIN_ENV["display_name"]: "최고관리자",
    SUPERADMIN_ENV["email"]: "Root@Example.com",
    SUPERADMIN_ENV["password"]: ROOT_PASSWORD,
}


class Run:
    def __init__(self, code: int, out: str, err: str) -> None:
        self.code, self.out, self.err = code, out, err


def _run(
    db: Session | None,
    command: str,
    *,
    env: dict[str, str] | None = None,
    interactive: bool = False,
    answers: list[str] | None = None,
    secrets: list[str] | None = None,
    prompt: Callable[[str], str] | None = None,
) -> Run:
    """`db`를 주면 테스트 트랜잭션 안에서, None이면 실제 세션으로(테스트 스키마에 커밋) 실행한다."""
    out, err = io.StringIO(), io.StringIO()
    answer_iter, secret_iter = iter(answers or []), iter(secrets or [])
    console = Console(
        env=env or {},
        interactive=interactive,
        prompt=prompt or (lambda _label: next(answer_iter)),
        prompt_secret=lambda _label: next(secret_iter),
        out=out,
        err=err,
    )
    factory = get_sessionmaker() if db is None else (lambda: nullcontext(db))
    code = main([command], session_factory=factory, console=console)
    return Run(code, out.getvalue(), err.getvalue())


def _super_admins(db: Session) -> list[Member]:
    query = (
        select(Member)
        .join(Member.role)
        .where(Role.code == "SUPER_ADMIN")
        .execution_options(populate_existing=True)
    )
    return list(db.scalars(query))


def _member_count(db: Session) -> int:
    return int(db.scalar(select(func.count()).select_from(Member)) or 0)


def _all_rows_text(db: Session) -> str:
    """앱의 모든 테이블 행을 문자열로 모은다(평문 비밀번호가 어디에도 없는지 확인용)."""
    chunks: list[str] = []
    for table in Base.metadata.sorted_tables:
        for row in db.execute(select(table)):
            chunks.append(" ".join(repr(value) for value in row))
    return "\n".join(chunks)


# ---- 역할 시드 ----


def test_seed_twice_keeps_exactly_four_roles(db_session: Session) -> None:
    first = _run(db_session, "seed")
    second = _run(db_session, "seed")

    assert first.code == second.code == 0
    assert first.out == "역할: 추가 4개, 갱신 0개, 전체 4개\n" + PERMISSION_SEED_FIRST
    assert second.out == "역할: 추가 0개, 갱신 0개, 전체 4개\n" + PERMISSION_SEED_AGAIN
    roles = db_session.scalars(select(Role).order_by(Role.level.desc())).all()
    assert [(r.code, r.name, r.level) for r in roles] == [
        (spec.code.value, spec.name, spec.level) for spec in ROLE_SPECS
    ]
    levels = {r.code: r.level for r in roles}
    assert levels["SUPER_ADMIN"] > levels["MIDDLE_ADMIN"] > levels["ADMIN"] > levels["USER"]


def test_seed_restores_changed_role_name(db_session: Session) -> None:
    _run(db_session, "seed")
    db_session.execute(text("UPDATE role SET name = 'x', level = 1 WHERE code = 'ADMIN'"))

    result = _run(db_session, "seed")

    assert result.out == "역할: 추가 0개, 갱신 1개, 전체 4개\n" + PERMISSION_SEED_AGAIN
    role = db_session.scalar(
        select(Role).where(Role.code == "ADMIN").execution_options(populate_existing=True)
    )
    assert role is not None and (role.name, role.level) == ("일반 관리자", 200)


# ---- 최고관리자 생성 ----


def test_create_superadmin_from_env_is_idempotent_and_never_overwrites(
    db_session: Session,
) -> None:
    created = _run(db_session, "create-superadmin", env=ROOT_ENV)

    assert created.code == 0, created.err
    assert created.out == "최고관리자를 만들었습니다(아이디: root01).\n"
    [admin] = _super_admins(db_session)
    assert admin.login_id == "root01" and admin.display_name == "최고관리자"
    assert decrypt_pii(admin.email_encrypted) == "root@example.com"
    assert admin.registration_source == "ADMIN" and admin.is_active
    assert admin.must_change_password is False
    assert admin.password_hash.startswith("$argon2id$")
    assert verify_password(ROOT_PASSWORD, admin.password_hash)[0]
    history = db_session.scalars(
        select(MemberHistory).where(MemberHistory.member_id == admin.id)
    ).all()
    assert [(h.action, h.actor_member_id) for h in history] == [("CREATE_SUPER_ADMIN", None)]
    count, password_hash = _member_count(db_session), admin.password_hash

    again = _run(db_session, "create-superadmin", env=ROOT_ENV)
    other_env = {
        SUPERADMIN_ENV["login_id"]: "root02",
        SUPERADMIN_ENV["display_name"]: "두 번째",
        SUPERADMIN_ENV["email"]: "root02@example.com",
        SUPERADMIN_ENV["password"]: "Another secret 456",
    }
    other = _run(db_session, "create-superadmin", env=other_env)

    for result in (again, other):
        assert result.code == 0
        assert result.out == (
            "최고관리자가 이미 있습니다(아이디: root01). "
            "새로 만들거나 비밀번호를 바꾸지 않습니다.\n"
        )
    assert _member_count(db_session) == count
    [admin] = _super_admins(db_session)
    assert admin.login_id == "root01" and admin.password_hash == password_hash

    outputs = "".join(r.out + r.err for r in (created, again, other))
    assert ROOT_PASSWORD not in outputs and "Another secret 456" not in outputs
    rows = _all_rows_text(db_session)
    assert ROOT_PASSWORD not in rows and "Another secret 456" not in rows
    assert "root@example.com" not in rows.lower()


def test_create_superadmin_prompts_on_console(db_session: Session) -> None:
    result = _run(
        db_session,
        "create-superadmin",
        interactive=True,
        answers=["boss01", "대표", "boss@example.com"],
        secrets=[ROOT_PASSWORD, ROOT_PASSWORD],
    )

    assert result.code == 0, result.err
    [admin] = _super_admins(db_session)
    assert admin.login_id == "boss01"
    assert ROOT_PASSWORD not in result.out + result.err


def test_create_superadmin_confirm_mismatch_creates_nothing(db_session: Session) -> None:
    result = _run(
        db_session,
        "create-superadmin",
        interactive=True,
        answers=["boss01", "대표", "boss@example.com"],
        secrets=[ROOT_PASSWORD, ROOT_PASSWORD + "x"],
    )

    assert result.code == 1
    assert result.err == "오류: 비밀번호: 비밀번호 확인이 일치하지 않습니다.\n"
    assert _super_admins(db_session) == []


@pytest.mark.parametrize(
    ("override", "message"),
    [
        ({SUPERADMIN_ENV["login_id"]: "ro.ot01"}, "오류: 아이디: "),
        ({SUPERADMIN_ENV["login_id"]: "r" * 21}, "오류: 아이디: "),
        ({SUPERADMIN_ENV["display_name"]: "  "}, "오류: 표시 이름: "),
        ({SUPERADMIN_ENV["email"]: "nope"}, "오류: 이메일: "),
        ({SUPERADMIN_ENV["password"]: "short pass!"}, "오류: 비밀번호: "),
    ],
)
def test_create_superadmin_validates_like_signup(
    db_session: Session, override: dict[str, str], message: str
) -> None:
    result = _run(db_session, "create-superadmin", env={**ROOT_ENV, **override})

    assert result.code == 1
    assert result.err.startswith(message)
    assert _super_admins(db_session) == []
    assert "short pass!" not in result.err


def test_create_superadmin_without_console_needs_env(db_session: Session) -> None:
    env = dict(ROOT_ENV)
    del env[SUPERADMIN_ENV["password"]]

    result = _run(db_session, "create-superadmin", env=env, interactive=False)

    assert result.code == 2
    assert "SUPERADMIN_PASSWORD" in result.err
    assert _super_admins(db_session) == []


def test_create_superadmin_rejects_existing_login_id_or_email(
    db_session: Session, roles: None
) -> None:
    make_member(db_session, "root01", email="someone@example.com")

    by_id = _run(db_session, "create-superadmin", env=ROOT_ENV)
    by_email = _run(
        db_session,
        "create-superadmin",
        env={
            **ROOT_ENV,
            SUPERADMIN_ENV["login_id"]: "root09",
            SUPERADMIN_ENV["email"]: "someone@example.com",
        },
    )

    assert (by_id.code, by_id.err) == (1, "오류: 이미 사용 중인 아이디입니다.\n")
    assert (by_email.code, by_email.err) == (1, "오류: 이미 사용 중인 이메일입니다.\n")
    assert _super_admins(db_session) == []


# ---- 실제 콘솔 명령(python -m app.cli)으로 테스트 스키마에 실행 ----


@pytest.fixture
def committed_cleanup(engine: Engine) -> Iterator[None]:
    """하위 프로세스는 테스트 트랜잭션 밖에서 커밋하므로 끝나면 직접 지운다."""

    def cleanup() -> None:
        with engine.begin() as connection:
            connection.execute(
                text(
                    "DELETE h FROM member_history h JOIN member m ON h.member_id = m.id"
                    " WHERE m.login_id IN ('cliroot01', 'cliroot02')"
                )
            )
            connection.execute(
                text("DELETE FROM member WHERE login_id IN ('cliroot01', 'cliroot02')")
            )
            if not connection.execute(text("SELECT COUNT(*) FROM member")).scalar():
                delete_permission_data(connection)
                connection.execute(text("DELETE FROM role"))

    cleanup()
    yield
    cleanup()


def _cli(*args: str, extra_env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
    env = {k: v for k, v in os.environ.items() if not k.startswith("SUPERADMIN_")}
    env.update(extra_env or {})
    return subprocess.run(
        [sys.executable, "-m", "app.cli", *args],
        cwd=BACKEND_DIR,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )


def test_console_commands_against_test_schema(committed_cleanup: None, engine: Engine) -> None:
    assert engine.url.database is not None and engine.url.database.endswith("_test")
    first, second = _cli("seed"), _cli("seed")
    assert first.returncode == second.returncode == 0, first.stderr
    assert second.stdout == "역할: 추가 0개, 갱신 0개, 전체 4개\n" + PERMISSION_SEED_AGAIN

    root_env = {
        "SUPERADMIN_LOGIN_ID": "cliroot01",
        "SUPERADMIN_DISPLAY_NAME": "콘솔 관리자",
        "SUPERADMIN_EMAIL": "cliroot01@example.com",
        "SUPERADMIN_PASSWORD": ROOT_PASSWORD,
    }
    created = _cli("create-superadmin", extra_env=root_env)
    repeated = _cli(
        "create-superadmin",
        extra_env={**root_env, "SUPERADMIN_LOGIN_ID": "cliroot02", "SUPERADMIN_PASSWORD": "x" * 20},
    )

    assert created.returncode == 0, created.stderr
    assert repeated.returncode == 0, repeated.stderr
    assert "이미 있습니다" in repeated.stdout
    for result in (first, second, created, repeated):
        assert ROOT_PASSWORD not in result.stdout + result.stderr
    with engine.connect() as connection:
        assert connection.execute(text("SELECT COUNT(*) FROM role")).scalar() == 4
        admins = connection.execute(
            text(
                "SELECT m.login_id, m.password_hash FROM member m JOIN role r ON m.role_id = r.id"
                " WHERE r.code = :code"
            ),
            {"code": RoleCode.SUPER_ADMIN.value},
        ).all()
    assert [login_id for login_id, _ in admins] == ["cliroot01"]
    assert admins[0][1].startswith("$argon2id$") and ROOT_PASSWORD not in admins[0][1]


# ---- 두 실행이 겹칠 때도 최고관리자는 1명(K7). 실제 세션으로 테스트 스키마에 커밋한다 ----

RACE_LOGIN_IDS = ("racea01", "raceb01")
EXISTING_RACEA = (
    "최고관리자가 이미 있습니다(아이디: racea01). 새로 만들거나 비밀번호를 바꾸지 않습니다.\n"
)


def _race_env(login_id: str) -> dict[str, str]:
    return {
        SUPERADMIN_ENV["login_id"]: login_id,
        SUPERADMIN_ENV["display_name"]: "경합 관리자",
        SUPERADMIN_ENV["email"]: f"{login_id}@example.com",
        SUPERADMIN_ENV["password"]: ROOT_PASSWORD,
    }


@pytest.fixture
def race_cleanup(engine: Engine) -> Iterator[None]:
    delete_committed_members(engine, RACE_LOGIN_IDS)
    yield
    delete_committed_members(engine, RACE_LOGIN_IDS)


def _committed_super_admins(engine: Engine) -> list[str]:
    with engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT m.login_id FROM member m JOIN role r ON m.role_id = r.id"
                " WHERE r.code = :code ORDER BY m.login_id"
            ),
            {"code": RoleCode.SUPER_ADMIN.value},
        )
        return list(rows.scalars())


def test_superadmin_created_elsewhere_during_console_input_is_not_duplicated(
    race_cleanup: None, engine: Engine
) -> None:
    """B가 콘솔 입력을 기다리는 동안 A가 처음부터 끝까지 실행해 커밋한 경우."""
    first: list[Run] = []
    answers = iter(["raceb01", "두 번째", "raceb01@example.com"])

    def prompt(_label: str) -> str:
        if not first:
            first.append(_run(None, "create-superadmin", env=_race_env("racea01")))
        return next(answers)

    second = _run(
        None,
        "create-superadmin",
        interactive=True,
        prompt=prompt,
        secrets=[ROOT_PASSWORD, ROOT_PASSWORD],
    )

    assert (first[0].code, first[0].out) == (0, "최고관리자를 만들었습니다(아이디: racea01).\n")
    assert (second.code, second.out, second.err) == (0, EXISTING_RACEA, "")
    assert _committed_super_admins(engine) == ["racea01"]


def test_superadmin_run_waits_for_other_run_holding_role_lock(
    race_cleanup: None, engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A가 역할 행을 잠근 채 생성 직전에 멈춘 사이 B가 같은 잠금을 기다리는 경우."""
    holding = threading.Event()
    saw_waiter: list[bool] = []
    create_member = cli.create_member

    def create_member_after_waiter(*args: Any, **kwargs: Any) -> Any:
        if not holding.is_set():
            holding.set()
            saw_waiter.append(wait_for_blocked_locking_read(engine))
        return create_member(*args, **kwargs)

    monkeypatch.setattr(cli, "create_member", create_member_after_waiter)
    results: dict[str, Run] = {}

    def run_first() -> None:
        results["first"] = _run(None, "create-superadmin", env=_race_env("racea01"))

    first = threading.Thread(target=run_first)
    first.start()
    assert holding.wait(timeout=30)
    results["second"] = _run(None, "create-superadmin", env=_race_env("raceb01"))
    first.join(timeout=60)

    assert saw_waiter == [True]  # B가 실제로 역할 행 잠금을 기다렸다
    assert (results["first"].code, results["first"].out) == (
        0,
        "최고관리자를 만들었습니다(아이디: racea01).\n",
    )
    assert (results["second"].code, results["second"].out) == (0, EXISTING_RACEA)
    assert _committed_super_admins(engine) == ["racea01"]


# ---- 역할이 없을 때 처음 실행이 겹쳐도 둘 다 성공(늦은 쪽은 롤백 후 다시) ----


def _committed_role_count(engine: Engine) -> int:
    with engine.connect() as connection:
        return int(connection.execute(text("SELECT COUNT(*) FROM role")).scalar() or 0)


def test_overlapping_first_seed_runs_both_succeed(
    race_cleanup: None, engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A가 역할 4개를 넣고 커밋하기 전에 멈춘 사이 B가 같은 역할을 넣으려고 기다리는 경우. B는 A가
    커밋한 뒤 고유 제약 위반을 받는데, 롤백하고 다시 해 A가 넣은 역할을 그대로 둔다
    (예전: 종료 코드 1)."""
    assert _committed_role_count(engine) == 0
    holding = threading.Event()
    saw_waiter: list[bool] = []

    def hold_until_other_run_inserts(_db: Session) -> str:
        if not holding.is_set():
            holding.set()
            saw_waiter.append(wait_for_blocked_statement(engine, "INSERT INTO role%"))
        return "대기 단계"

    steps = [*cli.SEED_STEPS, cli.SeedStep("hold", hold_until_other_run_inserts)]
    monkeypatch.setattr(cli, "SEED_STEPS", steps)
    results: dict[str, Run] = {}
    first = threading.Thread(target=lambda: results.setdefault("first", _run(None, "seed")))
    first.start()
    assert holding.wait(timeout=30)
    results["second"] = _run(None, "seed")
    first.join(timeout=60)

    assert saw_waiter == [True]  # B가 실제로 A의 역할 INSERT를 기다렸다
    assert (results["first"].code, results["first"].out) == (
        0,
        "역할: 추가 4개, 갱신 0개, 전체 4개\n" + PERMISSION_SEED_FIRST + "대기 단계\n",
    )
    second = results["second"]
    assert second.code == 0, second.err
    assert second.out == (
        "역할: 추가 0개, 갱신 0개, 전체 4개\n" + PERMISSION_SEED_AGAIN + "대기 단계\n"
    )
    assert "오류" not in second.err
    assert _committed_role_count(engine) == 4


def test_create_superadmin_retries_role_seed_conflict(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    seed_roles = cli.seed_roles
    calls: list[int] = []

    def conflicting_once(db: Session) -> Any:
        calls.append(1)
        if len(calls) == 1:  # 다른 실행이 같은 역할을 먼저 커밋한 경우
            raise IntegrityError("INSERT INTO role", {}, Exception(1062, "Duplicate entry"))
        return seed_roles(db)

    monkeypatch.setattr(cli, "seed_roles", conflicting_once)

    result = _run(db_session, "create-superadmin", env=ROOT_ENV)

    assert (result.code, result.out) == (0, "최고관리자를 만들었습니다(아이디: root01).\n")
    assert len(calls) == 2
    assert [admin.login_id for admin in _super_admins(db_session)] == ["root01"]
