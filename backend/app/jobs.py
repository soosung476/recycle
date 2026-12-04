"""주기 작업 등록 지점(B11).

작업은 반드시 `exclusive_job`으로 감싸 여러 gunicorn 워커 중 하나만 실행하게 한다. 잠금은 동시
실행만 막고 같은 주기에 워커마다 한 번씩 다시 실행될 수 있으므로, 작업은 여러 번 실행해도 결과가
같게(멱등) 만든다.

등록한 작업:
- `token_cleanup`: 만료·폐기된 지 보존 기간(7일)이 지난 리프레시 토큰·묶음 삭제(1시간마다)
- `result_batch_expiry`: 만료 시각(생성 + 24시간)이 지난 결과 업로드 대기 묶음을 `EXPIRED`로 바꾸고
  파일 내용 삭제(10분마다)
- `result_content_cleanup`: 대기 칸·현재 파일이 아닌데 파일 내용이 남은 업로드(반영 직후 이전 파일
  삭제가 실패한 경우 등)의 내용 삭제(10분마다)
"""

from apscheduler.schedulers.background import BackgroundScheduler

from app.auth.constants import TOKEN_CLEANUP_INTERVAL_MINUTES, TOKEN_CLEANUP_JOB_ID
from app.auth.service import cleanup_expired_tokens
from app.core.scheduler import exclusive_job
from app.results.apply import cleanup_contents_job
from app.results.constants import (
    CONTENT_CLEANUP_INTERVAL_MINUTES,
    CONTENT_CLEANUP_JOB_ID,
    EXPIRY_INTERVAL_MINUTES,
    EXPIRY_JOB_ID,
)
from app.results.service import expire_batches_job


def register_jobs(scheduler: BackgroundScheduler) -> None:
    """앱 lifespan이 스케줄러를 시작하기 전에 부른다."""
    scheduler.add_job(
        exclusive_job(TOKEN_CLEANUP_JOB_ID, cleanup_expired_tokens),
        "interval",
        minutes=TOKEN_CLEANUP_INTERVAL_MINUTES,
        id=TOKEN_CLEANUP_JOB_ID,
        replace_existing=True,
    )
    scheduler.add_job(
        exclusive_job(EXPIRY_JOB_ID, expire_batches_job),
        "interval",
        minutes=EXPIRY_INTERVAL_MINUTES,
        id=EXPIRY_JOB_ID,
        replace_existing=True,
    )
    scheduler.add_job(
        exclusive_job(CONTENT_CLEANUP_JOB_ID, cleanup_contents_job),
        "interval",
        minutes=CONTENT_CLEANUP_INTERVAL_MINUTES,
        id=CONTENT_CLEANUP_JOB_ID,
        replace_existing=True,
    )
