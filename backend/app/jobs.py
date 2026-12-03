"""주기 작업 등록 지점(B11).

이후 스토리(만료 토큰 정리·대기 묶음 폐기·삭제 실패 파일 재시도)가 여기서 작업을 등록한다.
작업은 반드시 `exclusive_job`으로 감싸 여러 gunicorn 워커 중 하나만 실행하게 한다. 잠금은 동시
실행만 막고 같은 주기에 워커마다 한 번씩 다시 실행될 수 있으므로, 작업은 여러 번 실행해도 결과가
같게(멱등) 만든다. 예:

    from app.core.scheduler import exclusive_job
    from app.auth.service import cleanup_expired_tokens

    scheduler.add_job(
        exclusive_job("token_cleanup", cleanup_expired_tokens),
        "interval", minutes=10, id="token_cleanup", replace_existing=True,
    )
"""

from apscheduler.schedulers.background import BackgroundScheduler


def register_jobs(scheduler: BackgroundScheduler) -> None:
    """앱 lifespan이 스케줄러를 시작하기 전에 부른다. 이번 스토리에서는 등록할 작업이 없다."""
    del scheduler
