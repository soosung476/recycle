"""인증 상수."""

from datetime import timedelta
from enum import StrEnum

# 같은 아이디로 연속 5회 실패하면 15분 잠금(A16)
MAX_FAILED_LOGINS = 5
LOCK_DURATION = timedelta(minutes=15)

# 만료되거나 폐기된 지 이 기간이 지난 리프레시 토큰·묶음은 주기 작업이 지운다.
TOKEN_RETENTION = timedelta(days=7)
TOKEN_CLEANUP_JOB_ID = "token_cleanup"
TOKEN_CLEANUP_INTERVAL_MINUTES = 60

LOGIN_HISTORY_LOGIN_ID_MAX = 100
IP_ADDRESS_MAX = 45


class LoginPortal(StrEnum):
    """로그인 화면(G2). 사용자 화면은 `USER`만, 관리자 화면은 관리자 3역할만 쓴다."""

    USER = "USER"
    ADMIN = "ADMIN"


class LoginResult(StrEnum):
    """로그인 이력(A19)의 결과. 응답에는 싣지 않는다."""

    SUCCESS = "SUCCESS"
    UNKNOWN_LOGIN_ID = "UNKNOWN_LOGIN_ID"
    WRONG_PASSWORD = "WRONG_PASSWORD"
    LOCKED = "LOCKED"
    INACTIVE = "INACTIVE"
    DELETED = "DELETED"
    PORTAL_MISMATCH = "PORTAL_MISMATCH"
