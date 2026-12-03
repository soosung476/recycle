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
    """회원 이력(E4)의 작업 종류."""

    SIGNUP = "SIGNUP"
    CREATE_SUPER_ADMIN = "CREATE_SUPER_ADMIN"
    UPDATE_PROFILE = "UPDATE_PROFILE"
    CHANGE_PASSWORD = "CHANGE_PASSWORD"
    CHANGE_TEMPORARY_PASSWORD = "CHANGE_TEMPORARY_PASSWORD"
