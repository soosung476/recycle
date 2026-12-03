"""앱 안 주기 작업(B11): APScheduler 시작·종료와 MariaDB `GET_LOCK` 단일 실행 래퍼.

gunicorn 워커마다 스케줄러가 하나씩 돌므로, 작업은 `exclusive_job`으로 감싸 DB 잠금을 잡은
워커 하나만 실행하게 한다. 잠금 이름은 서버 전역이므로 DB명을 앞에 붙여 개발·테스트 DB를 나눈다.

주의(멱등): `GET_LOCK`은 같은 작업이 *동시에* 두 번 도는 것만 막는다. 워커 A가 작업을 끝내고 잠금을
푼 뒤에 워커 B의 같은 주기 트리거가 실행되면 B도 잠금을 잡아 한 번 더 실행한다. 따라서 등록하는
작업은 여러 번 실행해도 결과가 같아야 한다(예: "만료 시각이 지난 토큰 삭제", "기한이 지난 대기
묶음 폐기", "삭제 실패로 표시된 파일 재시도"처럼 DB 상태를 조건으로 골라 처리).

작업 등록 지점은 `app/jobs.py`의 `register_jobs`다. 예:
    scheduler.add_job(exclusive_job("token_cleanup", cleanup_tokens), "interval", minutes=10,
                      id="token_cleanup", replace_existing=True)
"""

import logging
from collections.abc import Callable
from functools import wraps

from apscheduler.schedulers.background import BackgroundScheduler
from sqlalchemy import Engine, text

from app.core.db import get_engine
from app.core.kst import KST
from app.core.log import new_trace_id, trace_id_var

logger = logging.getLogger(__name__)

JobRegistrar = Callable[[BackgroundScheduler], None]


def lock_name_for(engine: Engine, name: str) -> str:
    return f"{engine.url.database}:{name}"


def run_with_db_lock(
    name: str,
    job: Callable[[], object],
    *,
    engine: Engine | None = None,
    timeout_seconds: int = 0,
) -> bool:
    """`GET_LOCK`을 잡으면 `job`을 실행하고 True, 다른 워커가 잡고 있으면 실행하지 않고 False.

    잠금은 작업이 끝나거나 예외가 나도 `RELEASE_LOCK`으로 푼다(연결이 끊겨도 서버가 푼다).
    동시 실행만 막으므로 `job`은 멱등이어야 한다(모듈 설명 참고).
    """
    engine = engine or get_engine()
    lock_name = lock_name_for(engine, name)
    with engine.connect() as connection:
        acquired = connection.execute(
            text("SELECT GET_LOCK(:name, :timeout)"),
            {"name": lock_name, "timeout": timeout_seconds},
        ).scalar()
        if acquired != 1:
            logger.info("다른 워커가 실행 중이라 작업을 건너뜀: %s", name)
            return False
        try:
            job()
            return True
        finally:
            connection.execute(text("SELECT RELEASE_LOCK(:name)"), {"name": lock_name})


def exclusive_job(name: str, job: Callable[[], object]) -> Callable[[], bool]:
    """스케줄러에 등록할 함수. 실행마다 추적 ID를 새로 붙이고 예외는 로그에 남긴다."""

    @wraps(job)
    def run() -> bool:
        token = trace_id_var.set(f"job-{new_trace_id()}")
        try:
            return run_with_db_lock(name, job)
        except Exception:
            logger.exception("주기 작업 실패: %s", name)
            return False
        finally:
            trace_id_var.reset(token)

    return run


def start_scheduler(enabled: bool, register: JobRegistrar) -> BackgroundScheduler | None:
    """설정에서 켠 경우에만 스케줄러를 만들고 작업을 등록한 뒤 시작한다."""
    if not enabled:
        logger.info("스케줄러 사용 안 함(SCHEDULER_ENABLED=false)")
        return None
    scheduler = BackgroundScheduler(timezone=KST)
    register(scheduler)
    scheduler.start()
    logger.info("스케줄러 시작: 작업 %d개", len(scheduler.get_jobs()))
    return scheduler


def shutdown_scheduler(scheduler: BackgroundScheduler | None) -> None:
    if scheduler is not None and scheduler.running:
        scheduler.shutdown(wait=False)
        logger.info("스케줄러 종료")
