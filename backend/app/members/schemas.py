"""회원 정보의 API 표현 값(비밀값 없음: 비밀번호·해시·토큰은 어떤 응답에도 넣지 않는다).

DB에는 대문자 코드(`RoleCode`·`RegistrationSource`)와 불리언(`is_active`)을 저장하고, API 응답에는
프런트엔드 계약(`frontend/src/api/types.ts`)의 소문자 값을 준다.
"""

from enum import StrEnum

from app.members.constants import RegistrationSource, RoleCode
from app.members.models import Member


class ApiRole(StrEnum):
    """역할(API 값). DB 코드 SUPER_ADMIN·MIDDLE_ADMIN·ADMIN·USER에 차례로 대응한다."""

    SUPER_ADMIN = "super_admin"
    MID_ADMIN = "mid_admin"
    ADMIN = "admin"
    USER = "user"


class AccountStatus(StrEnum):
    """계정 상태(API 값)."""

    ACTIVE = "active"
    INACTIVE = "inactive"


class RegisteredVia(StrEnum):
    """등록 경로(API 값): self 직접 가입, admin 관리자 등록(최초 최고관리자 포함)."""

    SELF = "self"
    ADMIN = "admin"


_API_ROLES: dict[RoleCode, ApiRole] = {
    RoleCode.SUPER_ADMIN: ApiRole.SUPER_ADMIN,
    RoleCode.MIDDLE_ADMIN: ApiRole.MID_ADMIN,
    RoleCode.ADMIN: ApiRole.ADMIN,
    RoleCode.USER: ApiRole.USER,
}
_REGISTERED_VIA: dict[RegistrationSource, RegisteredVia] = {
    RegistrationSource.SELF: RegisteredVia.SELF,
    RegistrationSource.ADMIN: RegisteredVia.ADMIN,
}


_ROLE_CODES: dict[ApiRole, RoleCode] = {api: code for code, api in _API_ROLES.items()}


def api_role(code: RoleCode) -> ApiRole:
    return _API_ROLES[code]


def role_code_of(role: ApiRole) -> RoleCode:
    """API 역할 값 -> DB 역할 코드(`api_role`의 역)."""
    return _ROLE_CODES[role]


def account_status(member: Member) -> AccountStatus:
    return AccountStatus.ACTIVE if member.is_active else AccountStatus.INACTIVE


def registered_via(member: Member) -> RegisteredVia:
    return _REGISTERED_VIA[RegistrationSource(member.registration_source)]
