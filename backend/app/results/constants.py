"""결과 업로드 상수: 결과 종류·헤더(명세 2절), 묶음·업로드 상태, 이력 작업, 반영 결과, 한도.

상태 열은 DB ENUM이 아니라 문자열이다(값을 더해도 마이그레이션이 필요 없다).
"""

from datetime import timedelta
from enum import StrEnum


class ResultType(StrEnum):
    """결과 종류(API·DB 값). 묶음은 종류마다 칸이 하나씩 있다."""

    BIN_LATEST = "bin_latest"  # 기간 종료 시점의 수거함 상태
    BIN_HOURLY = "bin_hourly"  # 구역·수거함·시간대 관측 집계


RESULT_TYPE_ORDER: tuple[ResultType, ...] = tuple(ResultType)


class FileFormat(StrEnum):
    """업로드 파일 형식(API·DB 값). 확장자로 정한다."""

    XLSX = "xlsx"
    CSV = "csv"


class BatchStatus(StrEnum):
    """업로드 묶음 상태(DB 값). API에는 소문자로 나간다."""

    PENDING = "PENDING"  # 대기(파일을 더하거나 바꿀 수 있음)
    CANCELLED = "CANCELLED"  # 관리자가 취소
    EXPIRED = "EXPIRED"  # 만료 시각이 지나 주기 작업이 폐기
    APPLIED = "APPLIED"  # 반영함(그 기간의 현재 결과가 됨)
    SUPERSEDED = "SUPERSEDED"  # 더 최신 묶음이 이미 반영되어 현재 결과를 바꾸지 않음(내용 삭제)


class UploadStatus(StrEnum):
    """파일 업로드 상태(DB 값)."""

    PENDING = "PENDING"  # 대기 묶음의 칸을 차지
    REPLACED = "REPLACED"  # 같은 칸에 새 파일이 올라와 밀려남(내용 삭제, 기록은 남김)
    CANCELLED = "CANCELLED"  # 묶음 취소(내용 삭제)
    EXPIRED = "EXPIRED"  # 묶음 만료(내용 삭제)
    APPLIED = "APPLIED"  # 그 기간·종류의 현재 파일(내용 유지)
    # 현재 파일에서 밀려났거나(전환 커밋 뒤 내용 삭제, 실패하면 주기 작업이 다시 지움) 묶음이
    # superseded됨(내용 즉시 삭제). 기록은 남긴다.
    SUPERSEDED = "SUPERSEDED"


class BatchAction(StrEnum):
    """묶음 이력(E4)의 작업 종류(DB 값)."""

    CREATE = "CREATE"  # 묶음 생성(기간 확정)
    ADD_FILE = "ADD_FILE"  # 빈 칸에 파일 추가
    REPLACE_FILE = "REPLACE_FILE"  # 같은 칸의 파일 교체(이전 업로드는 REPLACED)
    CANCEL = "CANCEL"  # 관리자 취소
    EXPIRE = "EXPIRE"  # 주기 작업 만료(작업자 없음)
    APPLY = "APPLY"  # 반영(현재 결과 전환). detail에 결과 종류별 새로 씀·재사용과 밀려난 업로드
    REUSE = "REUSE"  # 같은 내용이라 그 종류의 집계 행을 재사용(결과 종류마다 1건)
    SUPERSEDE = "SUPERSEDE"  # 더 최신 묶음이 이미 반영되어 현재 결과를 바꾸지 않음
    # 밀려난 업로드의 파일 내용 삭제(이력의 묶음은 그 업로드의 묶음). 반영 직후는 반영한 관리자,
    # 주기 작업은 작업자 없음
    DELETE_CONTENT = "DELETE_CONTENT"


class ApplyOutcome(StrEnum):
    """반영 결과(API 값)."""

    APPLIED = "applied"  # 하나 이상의 결과 종류를 새로 저장함
    ALREADY_APPLIED = "already_applied"  # 두 종류 모두 같은 내용: 집계 행 재사용, 파일 정보만 바뀜
    SUPERSEDED = "superseded"  # 더 최신 묶음이 이미 반영됨: 현재 결과를 바꾸지 않음


BIN_LATEST_HEADERS: tuple[str, ...] = (
    "period_start",
    "period_end",
    "zone_id",
    "zone_name",
    "bin_id",
    "bin_name",
    "bin_type",
    "measured_at",
    "last_collected_at",
    "fill_pct",
    "threshold_pct",
    "is_over_threshold",
)
BIN_HOURLY_HEADERS: tuple[str, ...] = (
    "period_start",
    "period_end",
    "zone_id",
    "zone_name",
    "bin_id",
    "bin_name",
    "hour_start",
    "measurement_count",
    "over_count",
    "avg_fill_pct",
)
RESULT_HEADERS: dict[ResultType, tuple[str, ...]] = {
    ResultType.BIN_LATEST: BIN_LATEST_HEADERS,
    ResultType.BIN_HOURLY: BIN_HOURLY_HEADERS,
}

# XLSX에서 읽을 시트(명세 3절·7.3절)
RESULT_SHEET = "result"

# 재활용 기준 기간: 정시 시작, 12시간(명세 7.3절 '조회 화면에서 기준 시작 시각 사용')
PERIOD_LENGTH = timedelta(hours=12)
# 대기 묶음은 만들고 24시간 뒤 만료(L2)
BATCH_TTL = timedelta(hours=24)
# 같은 IP에서 새 묶음을 만드는 업로드는 이 시간에 1번(B7·T4)
RATE_LIMIT_WINDOW = timedelta(seconds=60)

PIN_NAME_MAX = 100
FILE_NAME_MAX = 255
COLUMN_NAME_MAX = 50
REASON_MAX = 255
HISTORY_DETAIL_MAX = 500
# 오류의 원래 값·미리보기 값은 이 길이에서 자른다(긴 값 하나 때문에 저장이 실패하지 않게)
VALUE_MAX = 2_000
VALUE_TRUNCATED = "…(잘림)"
PREVIEW_ROWS = 10  # 미리보기: 데이터 앞 10행
ERRORS_SHOWN = 100  # 묶음 보기의 오류: 처음 100건(전체는 오류 행 CSV)
NUMBER_SCALE = 4  # 수치는 소수 넷째 자리까지
# 반영된 집계의 백분율 열: 0~100, 소수 넷째 자리까지(DECIMAL(7,4))
RESULT_PCT_PRECISION = 7
RESULT_PCT_SCALE = NUMBER_SCALE
# 반영된 집계의 건수 열(INT) 상한. 넘는 값은 반영할 수 없다(400 `BATCH_NOT_READY`).
COUNT_MAX = 2_147_483_647

# 만료 묶음 폐기 주기 작업(B11)
EXPIRY_JOB_ID = "result_batch_expiry"
EXPIRY_INTERVAL_MINUTES = 10
# 밀려난 업로드의 파일 내용 삭제 재시도 주기 작업(명세 7.3절 '파일 삭제가 실패하면 … 다시 시도')
CONTENT_CLEANUP_JOB_ID = "result_content_cleanup"
CONTENT_CLEANUP_INTERVAL_MINUTES = 10

# 업로드 저장 문장 크기 추정(파일 크기 상한은 두지 않지만 DB `max_allowed_packet`은 넘을 수 없다,
# L1). PyMySQL은 바이트 값을 16진 문자열(`X'…'`)로 보내므로 파일 내용은 2배로 센다. 미리보기 JSON도
# 문자열 이스케이프로 늘 수 있어 2배로 세고, 나머지 열과 SQL 문은 여유분으로 둔다.
UPLOAD_STATEMENT_OVERHEAD = 16 * 1024
