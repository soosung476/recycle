"""서버 콘솔 명령(E7·명세 7.1 '최초 최고관리자'). `backend/`에서 실행한다.

    uv run python -m app.cli seed               # 초기 데이터 시드(역할·메뉴·기본 권한·기본 위임)
    uv run python -m app.cli create-superadmin  # 최초 최고관리자 1명 생성(K7)
    uv run python -m app.cli load-raw --kind master <csv>  # 원본 CSV 적재(S6)

`load-raw`의 `--kind`는 master|measurements|collections이고 갱신 파일은 같은 종류로 적재한다.
master를 먼저 적재해야 이력 파일을 적재할 수 있다. 끝나면 건수 요약(적재·중복·충돌·오류)과 문제 행
앞부분을 출력하고 0으로 끝난다. 헤더가 명세와 다르거나 읽을 수 없는 파일은 아무것도 적재하지 않고
종료 코드 1로 끝난다.

`create-superadmin` 입력은 환경 변수에서 읽고, 없는 값은 콘솔에서 묻는다(비밀번호는 `getpass`로
두 번 입력해 확인). 콘솔이 아닌 곳(파이프·CI)에서 값이 빠지면 묻지 않고 종료 코드 2로 끝낸다.

    SUPERADMIN_LOGIN_ID, SUPERADMIN_DISPLAY_NAME, SUPERADMIN_EMAIL, SUPERADMIN_PASSWORD

- 가입과 같은 규칙으로 검증한다(아이디 형식·표시 이름·이메일·비밀번호 12~128자).
- 평문 비밀번호는 저장·출력하지 않는다(Argon2id 해시만 저장). 기본 비밀번호도 없다.
- 최고관리자가 이미 있으면(삭제 표시 포함) 새로 만들거나 비밀번호를 덮어쓰지 않고 알린 뒤 0으로
  끝낸다. 입력을 받은 뒤 새 트랜잭션에서 `SUPER_ADMIN` 역할 행을 먼저 잠그고(SELECT … FOR UPDATE)
  최신 커밋을 다시 확인하므로, 두 실행이 겹쳐도(한쪽이 입력을 기다리는 동안 다른 쪽이 끝나도) 1명만
  생긴다(`tests/test_cli.py`의 동시 실행 테스트).

시드 단계(`SEED_STEPS`, 등록 순서대로 한 트랜잭션에서 실행): 역할 4개 -> 메뉴(2단계) -> 기본 권한
(역할별 메뉴 접근권·기능 실행권) -> 기본 위임. 메뉴·권한·위임은 없는 행만 넣으므로 관리자가 바꾼
메뉴 이름·순서·활성 여부, 회수한 권한, 끈 위임을 덮어쓰지 않는다(메뉴의 구조 값인 경로·상위·영역·
사용 가능한 기능·고정 여부만 코드에 맞춘다). 이후 스토리는 `SEED_STEPS`에 `SeedStep`을 덧붙인다.

시드 단계는 이미 있는 행을 찾아 그대로 두므로, 데이터가 없을 때 처음 실행(`seed`·
`create-superadmin`)이 겹치면 늦은 쪽이 같은 행을 넣다가 고유 제약 위반·잠금 충돌을 받는다. 그때는
롤백하고 처음부터 다시 해(앞선 실행이 커밋한 행을 보게 됨) 둘 다 성공한다.
"""

import argparse
import getpass
import os
import sys
from collections.abc import Callable, Mapping
from contextlib import AbstractContextManager
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import TextIO

from sqlalchemy.exc import DBAPIError, IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.db import get_sessionmaker, is_lock_conflict, retry_on_conflict
from app.core.errors import ConflictError
from app.core.kst import format_kst_datetime, now_kst
from app.members import repository as members_repository
from app.members import validation
from app.members.constants import MemberAction, RegistrationSource, RoleCode
from app.members.service import NewMember, create_member, seed_roles
from app.permissions import service as permissions_service
from app.raw_data.constants import RawKind
from app.raw_data.loader import LoadSummary, RawLoadError, load_raw_file


@dataclass(frozen=True)
class SeedStep:
    name: str
    # 시드를 적용하고 결과 요약 한 줄을 돌려준다(커밋하지 않음).
    run: Callable[[Session], str]


def _seed_roles_step(db: Session) -> str:
    result = seed_roles(db)
    return f"역할: 추가 {result.added}개, 갱신 {result.updated}개, 전체 {result.total}개"


def _seed_menus_step(db: Session) -> str:
    result = permissions_service.seed_menus(db)
    return f"메뉴: 추가 {result.added}개, 갱신 {result.updated}개, 전체 {result.total}개"


def _seed_permissions_step(db: Session) -> str:
    result = permissions_service.seed_default_permissions(db, now_kst())
    return f"기본 권한: 접근권 추가 {result.access_added}개, 실행권 추가 {result.actions_added}개"


def _seed_delegations_step(db: Session) -> str:
    result = permissions_service.seed_default_delegations(db, now_kst())
    return f"기본 위임: 추가 {result.added}개, 전체 {result.total}개"


SEED_STEPS: list[SeedStep] = [
    SeedStep("roles", _seed_roles_step),
    SeedStep("menus", _seed_menus_step),
    SeedStep("permissions", _seed_permissions_step),
    SeedStep("delegations", _seed_delegations_step),
]


def _is_seed_conflict(exc: DBAPIError) -> bool:
    """다른 실행이 같은 시드 행을 먼저 넣었거나(고유 제약 위반) 잠금 충돌이 난 경우."""
    return isinstance(exc, IntegrityError) or is_lock_conflict(exc)


def _apply_seed[T](db: Session, apply: Callable[[Session], T]) -> T:
    """시드를 한 트랜잭션으로 적용하고 커밋한다. 겹친 실행과 충돌하면 롤백하고 다시 한다."""

    def run() -> T:
        result = apply(db)
        db.commit()
        return result

    return retry_on_conflict(db, run, label="시드", should_retry=_is_seed_conflict)


def run_seed(db: Session) -> list[str]:
    return _apply_seed(db, lambda session: [step.run(session) for step in SEED_STEPS])


SUPERADMIN_ENV = {
    "login_id": "SUPERADMIN_LOGIN_ID",
    "display_name": "SUPERADMIN_DISPLAY_NAME",
    "email": "SUPERADMIN_EMAIL",
    "password": "SUPERADMIN_PASSWORD",
}
_LABELS = {"login_id": "아이디", "display_name": "표시 이름", "email": "이메일"}
_NORMALIZERS: dict[str, Callable[[str], str]] = {
    "login_id": validation.normalize_login_id,
    "display_name": validation.normalize_display_name,
    "email": validation.normalize_email,
}


class CliError(Exception):
    def __init__(self, message: str, exit_code: int = 1) -> None:
        super().__init__(message)
        self.exit_code = exit_code


@dataclass
class Console:
    """입출력(테스트에서 바꿔 끼운다)."""

    env: Mapping[str, str] = field(default_factory=lambda: os.environ)
    interactive: bool = field(default_factory=lambda: sys.stdin.isatty())
    prompt: Callable[[str], str] = input
    prompt_secret: Callable[[str], str] = getpass.getpass
    out: TextIO = field(default_factory=lambda: sys.stdout)
    err: TextIO = field(default_factory=lambda: sys.stderr)


def _ask(console: Console, key: str, label: str, *, secret: bool = False) -> str:
    value = console.env.get(SUPERADMIN_ENV[key])
    if value is not None:
        return value
    if not console.interactive:
        raise CliError(
            f"환경 변수 {SUPERADMIN_ENV[key]}가 없습니다(콘솔에서 실행하면 묻습니다).", exit_code=2
        )
    return console.prompt_secret(f"{label}: ") if secret else console.prompt(f"{label}: ")


def read_superadmin_input(console: Console) -> NewMember:
    values: dict[str, str] = {}
    for key, label in _LABELS.items():
        try:
            values[key] = _NORMALIZERS[key](_ask(console, key, label))
        except ValueError as exc:
            raise CliError(f"{label}: {exc}") from None

    from_env = console.env.get(SUPERADMIN_ENV["password"]) is not None
    password = _ask(console, "password", "비밀번호(12~128자)", secret=True)
    try:
        validation.check_password(password)
        if not from_env:
            confirm = console.prompt_secret("비밀번호 확인: ")
            validation.check_password_confirm(password, confirm)
    except ValueError as exc:
        raise CliError(f"비밀번호: {exc}") from None
    return NewMember(phone=None, password=password, **values)


def _existing_superadmin_message(db: Session) -> str | None:
    existing = members_repository.find_members_with_role(db, RoleCode.SUPER_ADMIN)
    if not existing:
        return None
    return (
        f"최고관리자가 이미 있습니다(아이디: {existing[0].login_id}). "
        "새로 만들거나 비밀번호를 바꾸지 않습니다."
    )


def create_superadmin(db: Session, console: Console) -> int:
    _apply_seed(db, seed_roles)  # SUPER_ADMIN 역할이 없으면 먼저 만든다(멱등)
    message = _existing_superadmin_message(db)
    # 읽기만 한 트랜잭션을 끝낸다. REPEATABLE READ에서는 이 조회가 만든 스냅숏이 트랜잭션 끝까지
    # 남으므로, 그대로 두면 아래 재확인이 입력 동안 다른 실행이 커밋한 최고관리자를 보지 못한다.
    db.rollback()
    if message is not None:
        print(message, file=console.out)
        return 0

    new = read_superadmin_input(console)

    # 새 트랜잭션의 첫 문장으로 역할 행을 잠근 뒤 다시 확인한다. 잠금 읽기는 스냅숏을 만들지
    # 않으므로 재확인(잠금을 얻은 뒤의 첫 일반 SELECT)이 그때까지 커밋된 최고관리자를 본다.
    # 다른 실행이 역할 행을 쥐고 있으면 그 실행이 커밋할 때까지 여기서 기다린다.
    members_repository.get_role(db, RoleCode.SUPER_ADMIN, for_update=True)
    message = _existing_superadmin_message(db)
    if message is not None:
        db.rollback()
        print(message, file=console.out)
        return 0
    try:
        member = create_member(
            db,
            new,
            role_code=RoleCode.SUPER_ADMIN,
            source=RegistrationSource.ADMIN,
            action=MemberAction.CREATE_SUPER_ADMIN,
            self_actor=False,
        )
    except ConflictError as exc:
        db.rollback()
        raise CliError(str(exc)) from None
    db.commit()
    print(f"최고관리자를 만들었습니다(아이디: {member.login_id}).", file=console.out)
    return 0


# 적재 결과에 함께 보여 줄 문제 행 수(전체는 `raw_load_issues` 테이블)
ISSUE_PREVIEW = 10


def _print_load_summary(summary: LoadSummary, console: Console) -> None:
    label = f"{summary.file_name}({summary.kind.value})"
    if summary.skipped:
        print(
            f"{label}: 같은 내용의 파일을 이미 적재했습니다"
            f"({format_kst_datetime(summary.loaded_at)} 적재). 아무것도 바꾸지 않았습니다.",
            file=console.out,
        )
        return
    print(
        f"{label} 적재 완료: 전체 {summary.total_rows:,}행, 적재 {summary.inserted:,}, "
        f"중복 {summary.duplicates:,}, 충돌 {summary.conflicts:,}, 오류 {summary.errors:,}",
        file=console.out,
    )
    if summary.issues:
        shown = summary.issues[:ISSUE_PREVIEW]
        print(
            f"문제 행 {len(summary.issues):,}건(처음 {len(shown)}건, 전체는 raw_load_issues):",
            file=console.out,
        )
        for issue in shown:
            column = f" {issue.column_name}" if issue.column_name else ""
            print(
                f"  {issue.source_row}행 {issue.issue_type.value}{column}: {issue.reason}",
                file=console.out,
            )


def load_raw(
    db: Session, kind: RawKind, path: Path, console: Console, now: datetime | None = None
) -> int:
    try:
        summary = load_raw_file(db, kind, path, now or now_kst())
    except RawLoadError as exc:
        raise CliError(f"{path.name}: {exc} 아무것도 적재하지 않았습니다.") from None
    _print_load_summary(summary, console)
    return 0


SessionFactory = Callable[[], AbstractContextManager[Session]]


def main(
    argv: list[str] | None = None,
    *,
    session_factory: SessionFactory | None = None,
    console: Console | None = None,
) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.cli", description="서버 콘솔 명령")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser(
        "seed", help="초기 데이터 시드(역할·메뉴·기본 권한·기본 위임, 여러 번 실행해도 같음)"
    )
    commands.add_parser("create-superadmin", help="최초 최고관리자 1명 생성(이미 있으면 그대로 둠)")
    load = commands.add_parser(
        "load-raw", help="원본 CSV 적재(master를 먼저, 같은 내용의 파일은 건너뜀)"
    )
    load.add_argument(
        "--kind",
        required=True,
        choices=[kind.value for kind in RawKind],
        help="파일 종류(갱신 파일은 같은 종류로)",
    )
    load.add_argument("csv", type=Path, help="CSV 파일 경로(UTF-8, 첫 행 헤더)")
    args = parser.parse_args(argv)

    console = console or Console()
    factory: SessionFactory = session_factory or get_sessionmaker()
    try:
        with factory() as db:
            if args.command == "seed":
                for message in run_seed(db):
                    print(message, file=console.out)
                return 0
            if args.command == "load-raw":
                return load_raw(db, RawKind(args.kind), args.csv, console)
            return create_superadmin(db, console)
    except CliError as exc:
        print(f"오류: {exc}", file=console.err)
        return exc.exit_code
    except (EOFError, KeyboardInterrupt):
        print("\n취소했습니다.", file=console.err)
        return 1
    except SQLAlchemyError as exc:
        # SQL·접속 정보가 담길 수 있는 메시지는 출력하지 않는다.
        print(f"오류: DB 작업에 실패했습니다({type(exc).__name__}).", file=console.err)
        return 1


if __name__ == "__main__":
    sys.exit(main())
