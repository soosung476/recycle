"""회원·역할 상수."""

from dataclasses import dataclass
from enum import StrEnum


class RoleCode(StrEnum):
    """역할 4개 고정(G9: 계정마다 역할 1개)."""

    SUPER_ADMIN = "SUPER_ADMIN"
    MIDDLE_ADMIN = "MIDDLE_ADMIN"
    ADMIN = "ADMIN"
    USER = "USER"


@dataclass(frozen=True)
class RoleSpec:
    code: RoleCode
    name: str
    # 상하 비교용 등급: 클수록 상위 역할
    level: int


ROLE_SPECS: tuple[RoleSpec, ...] = (
    RoleSpec(RoleCode.SUPER_ADMIN, "최고관리자", 400),
    RoleSpec(RoleCode.MIDDLE_ADMIN, "중간관리자", 300),
    RoleSpec(RoleCode.ADMIN, "일반 관리자", 200),
    RoleSpec(RoleCode.USER, "사용자", 100),
)

# 관리자 로그인(`POST /api/v1/admin/auth/login`)만 쓰는 역할(G2). `USER`는 사용자 로그인만 쓴다.
ADMIN_ROLE_CODES = frozenset({RoleCode.SUPER_ADMIN, RoleCode.MIDDLE_ADMIN, RoleCode.ADMIN})


class RegistrationSource(StrEnum):
    SELF = "SELF"  # 직접 가입
    ADMIN = "ADMIN"  # 관리자 등록(최초 최고관리자 시드 포함)


class MemberAction(StrEnum):
    """회원 이력(E4)의 작업 종류. API(`MemberHistoryAction`)에는 소문자 값으로 나간다."""

    # 본인·콘솔 작업(스토리 ②)
    SIGNUP = "SIGNUP"
    CREATE_SUPER_ADMIN = "CREATE_SUPER_ADMIN"
    UPDATE_PROFILE = "UPDATE_PROFILE"
    CHANGE_PASSWORD = "CHANGE_PASSWORD"
    CHANGE_TEMPORARY_PASSWORD = "CHANGE_TEMPORARY_PASSWORD"
    # 관리자 회원 관리(스토리 ④): 작업자는 요청한 관리자
    ADMIN_CREATE = "ADMIN_CREATE"  # 신규 등록
    ADMIN_UPDATE_PROFILE = "ADMIN_UPDATE_PROFILE"  # 정보 수정(바뀐 항목 이름만)
    ACTIVATE = "ACTIVATE"  # 상태 변경: 활성화
    DEACTIVATE = "DEACTIVATE"  # 상태 변경: 비활성화
    CHANGE_ROLE = "CHANGE_ROLE"  # 역할 변경(바뀐 항목에 `role:<이전 코드>-><새 코드>`)
    DELETE = "DELETE"  # 소프트 삭제
    ISSUE_TEMPORARY_PASSWORD = "ISSUE_TEMPORARY_PASSWORD"  # 임시 비밀번호 발급(값은 남기지 않음)
    # 담당 구역 배정(스토리 ⑤, K6): 바뀐 항목에 `zones:+<추가 id>|-<해제 id>`(zone_id는 퍼센트
    # 인코딩, 예 `zones:+PZ001|-PZ003`). 사용자를 관리자 역할로 바꿔 배정을 모두 해제할 때도 남긴다.
    ASSIGN_ZONES = "ASSIGN_ZONES"
