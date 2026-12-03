import pytest
from apscheduler.schedulers.background import BackgroundScheduler
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text

from app.core import scheduler as scheduler_module
from app.core.config import get_settings
from app.core.log import trace_id_var
from app.core.scheduler import (
    exclusive_job,
    lock_name_for,
    run_with_db_lock,
    shutdown_scheduler,
    start_scheduler,
)
from app.factory import create_app
from app.jobs import register_jobs

LOCK = "pytest_lock"


def _is_free(engine: Engine, name: str) -> bool:
    with engine.connect() as connection:
        return (
            connection.execute(
                text("SELECT IS_FREE_LOCK(:name)"), {"name": lock_name_for(engine, name)}
            ).scalar()
            == 1
        )


def test_lock_name_is_scoped_by_database(engine: Engine) -> None:
    assert lock_name_for(engine, "token_cleanup") == f"{engine.url.database}:token_cleanup"


def test_second_acquire_fails_while_first_runs_and_lock_is_released(engine: Engine) -> None:
    calls: list[str] = []

    def second_job() -> None:
        calls.append("second")

    def first_job() -> None:
        calls.append("first")
        assert not _is_free(engine, LOCK)
        # 다른 워커가 같은 잠금으로 실행을 시도하면 획득에 실패해 작업을 건너뛴다.
        assert run_with_db_lock(LOCK, second_job, engine=engine) is False

    assert run_with_db_lock(LOCK, first_job, engine=engine) is True
    assert calls == ["first"]
    assert _is_free(engine, LOCK)


def test_skips_job_while_another_connection_holds_lock(engine: Engine) -> None:
    calls: list[str] = []
    with engine.connect() as other_worker:
        held = other_worker.execute(
            text("SELECT GET_LOCK(:name, 0)"), {"name": lock_name_for(engine, LOCK)}
        ).scalar()
        assert held == 1
        try:
            assert run_with_db_lock(LOCK, lambda: calls.append("x"), engine=engine) is False
        finally:
            other_worker.execute(
                text("SELECT RELEASE_LOCK(:name)"), {"name": lock_name_for(engine, LOCK)}
            )

    assert calls == []
    assert run_with_db_lock(LOCK, lambda: calls.append("y"), engine=engine) is True
    assert calls == ["y"]


def test_lock_is_released_when_job_raises(engine: Engine) -> None:
    def failing_job() -> None:
        raise RuntimeError("job failed")

    with pytest.raises(RuntimeError):
        run_with_db_lock(LOCK, failing_job, engine=engine)

    assert _is_free(engine, LOCK)


def test_exclusive_job_sets_job_trace_id_and_swallows_errors(
    engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(scheduler_module, "get_engine", lambda: engine)
    seen: list[str] = []

    def job() -> None:
        seen.append(trace_id_var.get())
        raise RuntimeError("boom")

    assert exclusive_job(LOCK, job)() is False
    assert seen[0].startswith("job-")
    assert trace_id_var.get() == "-"
    assert _is_free(engine, LOCK)


def test_scheduler_is_not_started_in_test_environment(client: TestClient) -> None:
    assert get_settings().scheduler_enabled is False
    assert client.app.state.scheduler is None


def test_start_scheduler_disabled_does_not_register_jobs() -> None:
    registered: list[BackgroundScheduler] = []
    assert start_scheduler(False, registered.append) is None
    assert registered == []


def test_start_scheduler_enabled_registers_jobs_and_shuts_down() -> None:
    def register(scheduler: BackgroundScheduler) -> None:
        scheduler.add_job(lambda: None, "interval", hours=1, id="noop")

    scheduler = start_scheduler(True, register)
    try:
        assert scheduler is not None and scheduler.running
        assert [job.id for job in scheduler.get_jobs()] == ["noop"]
    finally:
        shutdown_scheduler(scheduler)
    assert not scheduler.running


def test_lifespan_starts_and_stops_scheduler_when_enabled() -> None:
    settings = get_settings().model_copy(update={"scheduler_enabled": True})
    app = create_app(settings)

    with TestClient(app):
        scheduler = app.state.scheduler
        assert scheduler is not None and scheduler.running

    assert not scheduler.running


def test_register_jobs_has_no_jobs_yet() -> None:
    scheduler = BackgroundScheduler()
    register_jobs(scheduler)
    assert scheduler.get_jobs() == []
