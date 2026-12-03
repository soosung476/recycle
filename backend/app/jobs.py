"""주기 작업 등록 지점(B11).

작업은 반드시 `exclusive_job`으로 감싸 여러 gunicorn 워커 중 하나만 실행하게 한다. 잠금은 동시
실행만 막고 같은 주기에 워커마다 한 번씩 다시 실행될 수 있으므로, 작업은 여러 번 실행해도 결과가
같게(멱등) 만든다.

등록한 작업:
- `token_cleanup`: 만료·폐기된 지 보존 기간(7일)이 지난 리프레시 토큰·묶음 삭제(1시간마다)
"""

from apscheduler.schedulers.background import BackgroundScheduler

from app.auth.constants import TOKEN_CLEANUP_INTERVAL_MINUTES, TOKEN_CLEANUP_JOB_ID
from app.auth.service import cleanup_expired_tokens
from app.core.scheduler import exclusive_job


def register_jobs(scheduler: BackgroundScheduler) -> None:
    """앱 lifespan이 스케줄러를 시작하기 전에 부른다."""
    scheduler.add_job(
        exclusive_job(TOKEN_CLEANUP_JOB_ID, cleanup_expired_tokens),
        "interval",
        minutes=TOKEN_CLEANUP_INTERVAL_MINUTES,
        id=TOKEN_CLEANUP_JOB_ID,
        replace_existing=True,
    )
