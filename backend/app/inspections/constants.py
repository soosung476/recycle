"""점검 요청 상수: 상태·결과·이력 작업(DB·API 값), 길이.

상태·결과 열은 DB ENUM이 아니라 문자열이다(값을 더해도 마이그레이션이 필요 없다). 처리 중(open)
= `received`·`reviewing`이고, 수거함마다 처리 중 요청은 1건이다(R6). 관리자의 상태 변경(⑧-2)은
`ALLOWED_TRANSITIONS`의 전환만 허용한다.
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
    """관리자 처리 결과(DB·API 값). 상태와 독립 항목이다(완료·보류 모두 세 값 중 아무거나)."""

    COLLECTION_NEEDED = "collection_needed"  # 수거 필요
    SITE_CHECK_NEEDED = "site_check_needed"  # 현장 확인 필요
    ON_HOLD = "on_hold"  # 보류


class InspectionAction(StrEnum):
    """요청 이력(E4)의 작업 종류(DB 값)."""

    CREATE = "CREATE"  # 사용자 등록
    STATUS_CHANGE = "STATUS_CHANGE"  # 관리자 상태 변경(⑧-2)


# 관리자 상태 변경의 허용 전환(현재 상태 -> 바꿀 수 있는 상태). done·on_hold는 마지막 상태다.
# 그 밖의 전환(같은 상태로, received에서 바로 done·on_hold, done·on_hold에서 어디로든)은 409
# `INSPECTION_INVALID_TRANSITION`이다.
ALLOWED_TRANSITIONS: dict[InspectionStatus, frozenset[InspectionStatus]] = {
    InspectionStatus.RECEIVED: frozenset({InspectionStatus.REVIEWING}),
    InspectionStatus.REVIEWING: frozenset({InspectionStatus.DONE, InspectionStatus.ON_HOLD}),
    InspectionStatus.DONE: frozenset(),
    InspectionStatus.ON_HOLD: frozenset(),
}

# 처리 결과·사유가 필요한 상태(완료·보류). 검토 중으로 바꿀 때는 결과·사유를 보내지 않는다.
RESULT_REQUIRED_STATUSES: frozenset[InspectionStatus] = frozenset(
    {InspectionStatus.DONE, InspectionStatus.ON_HOLD}
)


def is_allowed_transition(current: InspectionStatus, target: InspectionStatus) -> bool:
    return target in ALLOWED_TRANSITIONS[current]


STATUS_MAX = 20
RESULT_MAX = 30
ACTION_MAX = 20
REASON_MAX = 500
INITIAL_VERSION = 1
