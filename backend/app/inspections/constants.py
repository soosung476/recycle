"""점검 요청 상수: 상태·결과·이력 작업(DB·API 값), 길이.

상태·결과 열은 DB ENUM이 아니라 문자열이다(다음 스토리 ⑧이 값을 쓰기 쉽게, 값을 더해도
마이그레이션이 필요 없다). 처리 중(open) = `received`·`reviewing`이고, 수거함마다 처리 중
요청은 1건이다(R6).
"""

from enum import StrEnum


class InspectionStatus(StrEnum):
    """요청 상태(DB·API 값)."""

    RECEIVED = "received"  # 접수
    REVIEWING = "reviewing"  # 검토 중
    DONE = "done"  # 처리 완료
    ON_HOLD = "on_hold"  # 보류


# 처리 중 상태. 이 상태의 요청은 수거함마다 1건만 있을 수 있다.
OPEN_STATUSES: tuple[InspectionStatus, ...] = (
    InspectionStatus.RECEIVED,
    InspectionStatus.REVIEWING,
)


class InspectionResult(StrEnum):
    """관리자 처리 결과(DB·API 값, ⑧이 쓴다)."""

    COLLECTION_NEEDED = "collection_needed"  # 수거 필요
    SITE_CHECK_NEEDED = "site_check_needed"  # 현장 확인 필요
    ON_HOLD = "on_hold"  # 보류


class InspectionAction(StrEnum):
    """요청 이력(E4)의 작업 종류(DB 값). ⑧이 상태 변경을 더한다."""

    CREATE = "CREATE"  # 사용자 등록


STATUS_MAX = 20
RESULT_MAX = 30
ACTION_MAX = 20
REASON_MAX = 500
INITIAL_VERSION = 1
