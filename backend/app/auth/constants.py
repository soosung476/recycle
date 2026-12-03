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
    """로그인 영역(G2, 양방향 차단). 사용자 로그인(`POST /api/v1/auth/login`)은 `USER`만, 관리자
    로그인(`POST /api/v1/admin/auth/login`)은 관리자 3역할만 쓴다."""

    USER = "USER"
    ADMIN = "ADMIN"


class LoginResult(StrEnum):
    """로그인 이력(A19)의 결과. 응답에는 싣지 않는다(응답은 모두 같은 401 `INVALID_CREDENTIALS`)."""

    SUCCESS = "SUCCESS"
    UNKNOWN_LOGIN_ID = "UNKNOWN_LOGIN_ID"
    WRONG_PASSWORD = "WRONG_PASSWORD"
    LOCKED = "LOCKED"
    INACTIVE = "INACTIVE"
    DELETED = "DELETED"
    # 비밀번호는 맞지만 다른 로그인 영역의 계정(연속 실패 수에 넣지 않음)
    PORTAL_MISMATCH = "PORTAL_MISMATCH"


# 임시 비밀번호 변경이 필요한 회원(`must_change_password`)도 부를 수 있는 보호 API(A15) 허용 목록.
# 여기 없는 보호 API는 403 `PASSWORD_CHANGE_REQUIRED`다(`app.auth.dependencies`가 검사). 갱신·
# 로그아웃은 액세스 토큰 인증을 거치지 않아 늘 통과하지만 계약을 한곳에서 보이도록 함께 적는다.
# 항목은 (메서드, 전체 경로)이고 경로 매개변수가 없는 경로만 적는다(요청 경로와 그대로 비교).
# 내 메뉴 조회(스토리 ③)는 이때 빈 목록(`{menus: []}`)을 준다.
PASSWORD_CHANGE_ALLOWED_APIS: frozenset[tuple[str, str]] = frozenset(
    {
        ("GET", "/api/v1/auth/me"),
        ("GET", "/api/v1/auth/permissions"),
        ("POST", "/api/v1/auth/refresh"),
        ("POST", "/api/v1/auth/logout"),
        ("PUT", "/api/v1/me/password/temporary"),
    }
)
