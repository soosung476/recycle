"""원본 CSV 종류·헤더(명세 2절), 적재 문제 종류, 열 길이."""

from dataclasses import dataclass
from enum import StrEnum


class RawKind(StrEnum):
    """원본 파일 종류(DB·API·명령 값). 갱신 파일은 같은 종류로 적재한다."""

    MASTER = "master"
    MEASUREMENTS = "measurements"
    COLLECTIONS = "collections"


class IssueType(StrEnum):
    """적재 문제 행의 종류(DB 값)."""

    DUPLICATE = "DUPLICATE"  # 같은 ID·같은 값(이미 있거나 같은 파일에 다시 나옴): 한 번만 씀
    CONFLICT = "CONFLICT"  # 같은 ID·다른 값: 기존 행을 유지
    INVALID = "INVALID"  # 필수값 공백·형식·범위·길이·열 개수 오류
    UNKNOWN_BIN = "UNKNOWN_BIN"  # 기준(raw_bins)에 없는 bin_id


class LoadStatus(StrEnum):
    """적재 파일 기록의 상태. 실패한 적재는 롤백하므로 기록이 남지 않는다."""

    COMPLETED = "COMPLETED"  # 문제 행 없이 모두 적재
    COMPLETED_WITH_ISSUES = "COMPLETED_WITH_ISSUES"  # 적재했고 문제 행(중복·충돌·오류)이 있음


@dataclass(frozen=True)
class RawFileSpec:
    kind: RawKind
    table: str
    headers: tuple[str, ...]  # 첫 행 헤더(이 순서와 정확히 같아야 적재)
    id_column: str  # 업무 키(고유)


MASTER_HEADERS = ("bin_id", "bin_name", "zone_id", "zone_name", "bin_type", "threshold_pct")
MEASUREMENT_HEADERS = ("measurement_id", "bin_id", "measured_at", "fill_pct")
COLLECTION_HEADERS = ("collection_id", "bin_id", "collected_at")

RAW_FILE_SPECS: dict[RawKind, RawFileSpec] = {
    RawKind.MASTER: RawFileSpec(RawKind.MASTER, "raw_bins", MASTER_HEADERS, "bin_id"),
    RawKind.MEASUREMENTS: RawFileSpec(
        RawKind.MEASUREMENTS, "raw_bin_measurements", MEASUREMENT_HEADERS, "measurement_id"
    ),
    RawKind.COLLECTIONS: RawFileSpec(
        RawKind.COLLECTIONS, "raw_bin_collections", COLLECTION_HEADERS, "collection_id"
    ),
}

# 문자열 열 길이(넘으면 INVALID). ID·코드·분류 열은 정확히 비교하도록 이진 콜레이션을 쓴다.
ID_MAX = 50
NAME_MAX = 100
TYPE_MAX = 50
FILE_NAME_MAX = 255
# 적재율·경보 기준: 0~100, 소수 둘째 자리까지(DECIMAL(5,2))
PCT_PRECISION = 5
PCT_SCALE = 2
PCT_MIN = 0
PCT_MAX = 100
# 대소문자까지 그대로 비교하는 콜레이션(테이블 기본 `utf8mb4_unicode_ci`는 대소문자를 무시)
EXACT_COLLATION = "utf8mb4_bin"
