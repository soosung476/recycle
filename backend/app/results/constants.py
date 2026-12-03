"""결과 업로드 상수: 결과 종류·헤더(명세 2절), 묶음·업로드 상태, 이력 작업, 한도.

상태 열은 DB ENUM이 아니라 문자열이다. 다음 스토리(⑥-2 반영)가 `APPLIED`·`SUPERSEDED` 같은 값을
더한다.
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


class UploadStatus(StrEnum):
    """파일 업로드 상태(DB 값)."""

    PENDING = "PENDING"  # 대기 묶음의 칸을 차지
    REPLACED = "REPLACED"  # 같은 칸에 새 파일이 올라와 밀려남(내용 삭제, 기록은 남김)
    CANCELLED = "CANCELLED"  # 묶음 취소(내용 삭제)
    EXPIRED = "EXPIRED"  # 묶음 만료(내용 삭제)


class BatchAction(StrEnum):
    """묶음 이력(E4)의 작업 종류(DB 값)."""

    CREATE = "CREATE"  # 묶음 생성(기간 확정)
    ADD_FILE = "ADD_FILE"  # 빈 칸에 파일 추가
    REPLACE_FILE = "REPLACE_FILE"  # 같은 칸의 파일 교체(이전 업로드는 REPLACED)
    CANCEL = "CANCEL"  # 관리자 취소
    EXPIRE = "EXPIRE"  # 주기 작업 만료(작업자 없음)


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

# 만료 묶음 폐기 주기 작업(B11)
EXPIRY_JOB_ID = "result_batch_expiry"
EXPIRY_INTERVAL_MINUTES = 10
