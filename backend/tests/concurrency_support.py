"""실제 DB 연결 여러 개로 동시 실행을 재현하는 테스트 도구.

`db_session`(롤백되는 바깥 트랜잭션)과 달리 이 도구를 쓰는 테스트는 테스트 스키마에 실제로
커밋하므로, 끝나면 `delete_committed_members`로 직접 지운다.
"""

import threading
import time
from collections.abc import Callable, Iterable

from sqlalchemy import Connection, Engine, delete, func, or_, select, text, update

from app.auth.models import LoginHistory, RefreshToken, RefreshTokenFamily
from app.members.models import Member, MemberHistory, Role
from app.permissions.models import (
    Delegation,
    Menu,
    PermissionHistory,
    RoleMenuAccess,
    RoleMenuAction,
)

# 다른 연결이 `pattern`(LIKE)에 맞는 문장을 실행하는 중(= 행 잠금을 기다리는 중)인지 본다.
# PROCESSLIST는 PROCESS 권한이 없어도 같은 계정의 연결을 보여 준다(CI 계정도 같음).
_RUNNING_STATEMENTS = text(
    "SELECT COUNT(*) FROM information_schema.PROCESSLIST"
    " WHERE ID <> CONNECTION_ID() AND COMMAND = 'Query' AND INFO LIKE :pattern"
)
LOCKING_READ = "%FOR UPDATE%"
_SNAPSHOT_ISOLATION = text("SHOW VARIABLES LIKE 'innodb_snapshot_isolation'")


def snapshot_isolation_on(engine: Engine) -> bool:
    """서버가 `innodb_snapshot_isolation=ON`인지(새 연결의 세션 값 = 서버 기본값). 이 변수가 없는
    옛 서버나 OFF인 서버(예: MariaDB 11.4 기본값)는 스냅숏 뒤에 바뀐 행을 고쳐도 1020 충돌이 나지
    않고 나중 쓰기가 이긴다. 로컬·CI의 MariaDB 12.3은 기본 ON이다."""
    with engine.connect() as connection:
        row = connection.execute(_SNAPSHOT_ISOLATION).first()
    return row is not None and str(row[1]).upper() == "ON"


def wait_for_blocked_statement(engine: Engine, pattern: str, timeout: float = 10.0) -> bool:
    """다른 연결이 `pattern`에 맞는 문장에서 기다리기 시작할 때까지 기다린다. 보이면 True."""
    deadline = time.monotonic() + timeout
    with engine.connect() as connection:
        while time.monotonic() < deadline:
            if connection.execute(_RUNNING_STATEMENTS, {"pattern": pattern}).scalar():
                # 문장이 실행 중이면 곧 잠금을 요청한다. 잠금 대기열에 들어갈 여유를 조금 둔다.
                time.sleep(0.2)
                return True
            connection.rollback()
            time.sleep(0.02)
    return False


def wait_for_blocked_locking_read(engine: Engine, timeout: float = 10.0) -> bool:
    """다른 연결이 잠금 읽기(`SELECT … FOR UPDATE`)에서 기다리기 시작할 때까지 기다린다."""
    return wait_for_blocked_statement(engine, LOCKING_READ, timeout)


def wait_until_done_or_blocked(
    thread: threading.Thread, engine: Engine, pattern: str = LOCKING_READ, timeout: float = 10.0
) -> str:
    """스레드가 끝나거나(`"done"`) 다른 연결이 `pattern` 문장에서 기다리기 시작할 때
    (`"blocked"`)까지 기다린다. 제한 시간이 지나면 `"timeout"`."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if not thread.is_alive():
            return "done"
        if wait_for_blocked_statement(engine, pattern, timeout=0.05):
            return "blocked"
    return "timeout"


class PausingTokenSource:
    """`new_refresh_token` 대역. 정한 값을 차례로 주고, `pause_on`번째 호출(갱신 요청이 묶음·토큰
    행을 잠근 채 새 토큰을 만드는 시점)에서는 `resume_when()`이 끝날 때까지 멈춘다."""

    def __init__(
        self, values: Iterable[str], *, pause_on: int, resume_when: Callable[[], bool]
    ) -> None:
        self._values = iter(values)
        self._pause_on = pause_on
        self._resume_when = resume_when
        self._calls = 0
        self.paused = threading.Event()
        self.resumed_after_wait = False

    def __call__(self) -> str:
        self._calls += 1
        if self._calls == self._pause_on:
            self.paused.set()
            self.resumed_after_wait = self._resume_when()
        return next(self._values)


def delete_permission_data(connection: Connection) -> None:
    """메뉴·권한·위임·권한 이력을 모두 지운다(역할을 지우기 전에, 외래 키 의존 역순)."""
    connection.execute(delete(PermissionHistory))
    connection.execute(delete(Delegation))
    connection.execute(delete(RoleMenuAction))
    connection.execute(delete(RoleMenuAccess))
    connection.execute(update(Menu).values(parent_id=None))
    connection.execute(delete(Menu))


def delete_committed_members(engine: Engine, login_ids: Iterable[str]) -> None:
    """회원과 그 회원의 토큰·묶음·로그인 이력·회원 이력·권한 이력을 지운다. 회원이 없으면 메뉴·
    권한·위임과 역할도 지운다."""
    ids = list(login_ids)
    member_ids = select(Member.id).where(Member.login_id.in_(ids))
    family_ids = select(RefreshTokenFamily.id).where(RefreshTokenFamily.member_id.in_(member_ids))
    with engine.begin() as connection:
        connection.execute(delete(RefreshToken).where(RefreshToken.family_id.in_(family_ids)))
        connection.execute(
            delete(RefreshTokenFamily).where(RefreshTokenFamily.member_id.in_(member_ids))
        )
        connection.execute(
            delete(LoginHistory).where(
                or_(LoginHistory.member_id.in_(member_ids), LoginHistory.login_id.in_(ids))
            )
        )
        connection.execute(
            delete(MemberHistory).where(
                or_(
                    MemberHistory.member_id.in_(member_ids),
                    MemberHistory.actor_member_id.in_(member_ids),
                )
            )
        )
        connection.execute(
            delete(PermissionHistory).where(PermissionHistory.actor_member_id.in_(member_ids))
        )
        connection.execute(
            update(Delegation)
            .where(Delegation.changed_by_member_id.in_(member_ids))
            .values(changed_by_member_id=None)
        )
        connection.execute(delete(Member).where(Member.login_id.in_(ids)))
        if not connection.execute(select(func.count()).select_from(Member)).scalar():
            delete_permission_data(connection)
            connection.execute(delete(Role))


def in_thread[T](target: Callable[[], T]) -> tuple[threading.Thread, dict[str, object]]:
    """`target`을 실행할 스레드(아직 시작 전)와 결과 사전(`"response"` 또는 `"error"`)을 준다."""
    result: dict[str, object] = {}

    def run() -> None:
        try:
            result["response"] = target()
        except Exception as exc:  # 스레드 안 예외를 테스트 본문에서 보이게 한다
            result["error"] = exc

    return threading.Thread(target=run), result
