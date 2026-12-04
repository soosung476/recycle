"""로컬 MariaDB에 개발·테스트 스키마와 앱 계정을 만든다(여러 번 실행해도 안전).

- 개발 DB(`DATABASE_URL`)와 테스트 DB(`TEST_DATABASE_URL`, 이름이 `_test`로 끝나야 함)를
  utf8mb4 + 대소문자 무시 콜레이션(utf8mb4_unicode_ci)으로 만들거나 맞춘다.
- 앱 계정 하나(E9)를 `localhost`·`127.0.0.1` 두 호스트로 만들고, 비밀번호를 다시 맞춘 뒤
  기존 권한을 모두 회수하고 두 스키마에만 권한을 준다.
- 계정·DB명·비밀번호는 URL에서 읽는다. 비밀번호는 `--password` 인자나 `RECYCLE_DB_PASSWORD`
  환경 변수로 덮어쓸 수 있다. SQL은 표준 입력으로 넘기므로 비밀번호가 프로세스 인자에 남지 않는다.
- 관리자 접속은 mariadb 클라이언트로 한다. 기본값은 OS 계정 unix socket 접속(`-u $(whoami)`)이다.
- SQL·쉘 대신 Python으로 둔 이유: Windows(쉘 없음)에서도 같은 명령으로 돌리고, `.env`의 URL을
  검사해 SQL을 만들어 비밀번호를 저장소 파일·명령줄에 두지 않기 위해서다. 화면 출력과 오류
  메시지에서는 비밀번호를 가린다. 실행할 SQL은 `--dry-run`으로 확인한다.

사용(backend/에서, .env를 먼저 만든 뒤):
    uv run python scripts/setup_local_db.py \\
        --mariadb /opt/homebrew/opt/mariadb@12.3/bin/mariadb
    # 다른 관리자 계정: --admin-args "-u root -p"   / SQL만 확인: --dry-run
"""

import argparse
import getpass
import os
import re
import shlex
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

from dotenv import dotenv_values
from sqlalchemy.engine import make_url

BACKEND_DIR = Path(__file__).resolve().parents[1]
ENV_FILE = BACKEND_DIR / ".env"

CHARSET = "utf8mb4"
COLLATION = "utf8mb4_unicode_ci"
APP_HOSTS = ("localhost", "127.0.0.1")
IDENTIFIER = re.compile(r"^[A-Za-z0-9_]{1,64}$")
# SQL 문자열과 URL에 따옴표 처리 없이 넣을 수 있는 문자만 허용한다.
PASSWORD = re.compile(r"^[A-Za-z0-9_-]{16,128}$")


class SetupError(Exception):
    pass


@dataclass(frozen=True)
class DbPlan:
    databases: tuple[str, ...]
    user: str
    password: str


def plan_from_urls(database_url: str, test_database_url: str, password: str | None) -> DbPlan:
    dev, test = make_url(database_url), make_url(test_database_url)
    if not dev.database or not test.database:
        raise SetupError("DATABASE_URL·TEST_DATABASE_URL에 DB명이 있어야 합니다.")
    if not test.database.endswith("_test"):
        raise SetupError("테스트 DB명은 _test로 끝나야 합니다.")
    if dev.database == test.database:
        raise SetupError("개발 DB와 테스트 DB는 서로 달라야 합니다.")
    if dev.username != test.username or dev.password != test.password:
        raise SetupError("두 URL은 같은 앱 계정과 비밀번호를 써야 합니다(E9).")
    user, secret = dev.username or "", password or dev.password or ""
    for name in (dev.database, test.database, user):
        if not IDENTIFIER.fullmatch(name):
            raise SetupError("DB명·계정명은 영문·숫자·밑줄(64자 이하)만 쓸 수 있습니다.")
    if not PASSWORD.fullmatch(secret):
        raise SetupError("비밀번호는 영문·숫자·_·- 16~128자여야 합니다.")
    return DbPlan(databases=(dev.database, test.database), user=user, password=secret)


def build_sql(plan: DbPlan) -> str:
    lines: list[str] = []
    for db in plan.databases:
        lines.append(
            f"CREATE DATABASE IF NOT EXISTS `{db}` CHARACTER SET {CHARSET} COLLATE {COLLATION};"
        )
        lines.append(f"ALTER DATABASE `{db}` CHARACTER SET {CHARSET} COLLATE {COLLATION};")
    for host in APP_HOSTS:
        account = f"'{plan.user}'@'{host}'"
        lines.append(f"CREATE USER IF NOT EXISTS {account} IDENTIFIED BY '{plan.password}';")
        lines.append(f"ALTER USER {account} IDENTIFIED BY '{plan.password}';")
        lines.append(f"REVOKE ALL PRIVILEGES, GRANT OPTION FROM {account};")
        for db in plan.databases:
            lines.append(f"GRANT ALL PRIVILEGES ON `{db}`.* TO {account};")
    return "\n".join(lines) + "\n"


def build_check_sql(plan: DbPlan) -> str:
    names = ", ".join(f"'{db}'" for db in plan.databases)
    lines = [
        "SELECT SCHEMA_NAME, DEFAULT_CHARACTER_SET_NAME, DEFAULT_COLLATION_NAME"
        f" FROM information_schema.SCHEMATA WHERE SCHEMA_NAME IN ({names}) ORDER BY SCHEMA_NAME;"
    ]
    lines += [f"SHOW GRANTS FOR '{plan.user}'@'{host}';" for host in APP_HOSTS]
    return "\n".join(lines) + "\n"


def redact(text: str, password: str) -> str:
    text = text.replace(password, "****")
    return re.sub(r"PASSWORD '[^']*'", "PASSWORD '****'", text)


def run_sql(command: list[str], sql: str) -> str:
    try:
        result = subprocess.run(command, input=sql, text=True, capture_output=True, check=False)
    except OSError as exc:
        raise SetupError(f"mariadb 클라이언트를 실행할 수 없습니다({command[0]}): {exc}") from exc
    if result.returncode != 0:
        raise SetupError(f"mariadb 클라이언트 실행 실패: {result.stderr.strip()}")
    return result.stdout


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="로컬 MariaDB 개발·테스트 스키마와 앱 계정 준비")
    parser.add_argument("--mariadb", default=os.environ.get("MARIADB_BIN", "mariadb"))
    parser.add_argument(
        "--admin-args",
        default=f"-u {getpass.getuser()}",
        help='관리자 접속 인자(기본: "-u <OS 계정>" unix socket)',
    )
    parser.add_argument("--password", help="앱 계정 비밀번호(기본: RECYCLE_DB_PASSWORD 또는 URL)")
    parser.add_argument("--dry-run", action="store_true", help="실행할 SQL만 출력(비밀번호 가림)")
    args = parser.parse_args(argv)

    values = {**dotenv_values(ENV_FILE), **os.environ}
    plan: DbPlan | None = None
    try:
        database_url = values.get("DATABASE_URL")
        test_database_url = values.get("TEST_DATABASE_URL")
        if not database_url or not test_database_url:
            raise SetupError("DATABASE_URL·TEST_DATABASE_URL이 없습니다. scripts/init_env.py 먼저")
        password = args.password or os.environ.get("RECYCLE_DB_PASSWORD")
        plan = plan_from_urls(database_url, test_database_url, password)
        sql = build_sql(plan)
        if args.dry_run:
            print(redact(sql, plan.password), end="")
            return 0
        command = [args.mariadb, *shlex.split(args.admin_args)]
        run_sql(command, sql)
        report = run_sql([*command, "--table"], build_check_sql(plan))
    except SetupError as exc:
        # mariadb 클라이언트 오류 메시지가 실행한 SQL 일부(비밀번호 포함)를 인용할 수 있다.
        message = redact(str(exc), plan.password) if plan else str(exc)
        print(f"오류: {message}", file=sys.stderr)
        return 1
    print(redact(report, plan.password), end="")
    print(f"완료: {', '.join(plan.databases)} / 앱 계정 {plan.user}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
