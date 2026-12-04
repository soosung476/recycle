"""관리자 회원 관리 API 요청·응답 스키마(F4: 프런트엔드가 `openapi.json`에서 타입 생성).

- 역할은 `ApiRole`(super_admin·mid_admin·admin·user), 상태는 `AccountStatus`(active·inactive),
  등록 경로는 `RegisteredVia`(self·admin)다.
- 요청의 알 수 없는 필드는 400으로 거부한다(`extra="forbid"`).
- 목록 항목의 이메일·휴대전화는 가린 값, 상세는 전체 값이다(O2). 비밀번호·해시는 어떤 응답에도
  없다(임시 비밀번호 발급 응답의 `temporary_password`만 예외: 한 번만 보여 줌).
"""

import uuid
from enum import StrEnum

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.auth.schemas import SignupRequest
from app.core.kst import KSTDateTime
from app.core.pagination import PageRequest
from app.me.schemas import UpdateMyProfileRequest
from app.members.constants import MemberAction
from app.members.schemas import AccountStatus, ApiRole, RegisteredVia
from app.members.service import ProfileUpdate

KEYWORD_MAX = 100


class MemberHistoryAction(StrEnum):
    """회원 이력의 작업 종류(API 값). DB 값(`MemberAction`)의 소문자다."""

    SIGNUP = "signup"
    CREATE_SUPER_ADMIN = "create_super_admin"
    UPDATE_PROFILE = "update_profile"
    CHANGE_PASSWORD = "change_password"
    CHANGE_TEMPORARY_PASSWORD = "change_temporary_password"
    ADMIN_CREATE = "admin_create"
    ADMIN_UPDATE_PROFILE = "admin_update_profile"
    ACTIVATE = "activate"
    DEACTIVATE = "deactivate"
    CHANGE_ROLE = "change_role"
    DELETE = "delete"
    ISSUE_TEMPORARY_PASSWORD = "issue_temporary_password"
    ASSIGN_ZONES = "assign_zones"

    @classmethod
    def of(cls, action: str) -> "MemberHistoryAction":
        return cls(MemberAction(action).value.lower())


# ---- 검색 ----


class AdminMemberSearchRequest(PageRequest):
    """조건은 함께 적용한다(AND). 삭제된 회원은 늘 빠진다."""

    model_config = ConfigDict(extra="forbid")

    keyword: str | None = Field(
        default=None,
        max_length=KEYWORD_MAX,
        description="아이디·표시 이름 부분 일치(대소문자 무시, 앞뒤 공백 제거, 빈 값은 조건 없음)",
    )
    role: ApiRole | None = None
    status: AccountStatus | None = None

    @field_validator("keyword")
    @classmethod
    def _keyword(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return value.strip() or None


class AdminMemberItem(BaseModel):
    """회원 목록 항목(이메일·휴대전화는 가린 값)."""

    id: uuid.UUID
    login_id: str = Field(examples=["alice01"])
    display_name: str = Field(examples=["앨리스"])
    email: str = Field(description="가린 이메일", examples=["al***@example.com"])
    phone: str | None = Field(description="가린 휴대전화, 없으면 null", examples=["010****5678"])
    role: ApiRole
    status: AccountStatus
    registered_via: RegisteredVia = Field(description="self 직접 가입, admin 관리자 등록")
    created_at: KSTDateTime = Field(description="가입일")
    manageable: bool = Field(
        description="요청자가 이 회원을 바꿀 수 있는지(회원 역할이 요청자 역할보다 낮음)"
    )


# ---- 상세·변경 응답 ----


class AdminMemberDetail(BaseModel):
    """회원 상세(이메일·휴대전화 전체 값)."""

    id: uuid.UUID
    login_id: str = Field(examples=["alice01"])
    display_name: str = Field(examples=["앨리스"])
    email: str = Field(description="이메일 전체 값", examples=["alice@example.com"])
    phone: str | None = Field(description="휴대전화 전체 값(숫자만), 없으면 null")
    role: ApiRole
    status: AccountStatus
    registered_via: RegisteredVia = Field(description="self 직접 가입, admin 관리자 등록")
    created_at: KSTDateTime = Field(description="가입일")
    updated_at: KSTDateTime = Field(description="마지막 변경 시각")
    must_change_password: bool = Field(description="임시 비밀번호를 바꿔야 하는지")
    locked: bool = Field(description="지금 로그인 잠금(연속 실패) 상태인지")
    manageable: bool = Field(
        description="요청자가 이 회원을 바꿀 수 있는지(회원 역할이 요청자 역할보다 낮음)"
    )


# ---- 등록·수정·상태·역할 ----


class AdminCreateMemberRequest(SignupRequest):
    """관리자 신규 등록 입력(가입과 같은 정규화·검증). 역할 user·관리자 등록·활성으로 만든다."""


class AdminUpdateMemberRequest(UpdateMyProfileRequest):
    """관리자 정보 수정 입력(내 정보 수정과 같은 규칙). 보낸 항목만 바꾸고, 그 밖의 필드는 400."""

    def to_profile_update(self) -> ProfileUpdate:
        """보낸 항목만 바꾸는 수정 값. 휴대전화는 보냈을 때만 바꾸고 null·빈 값이면 지운다.

        표시 이름·이메일의 null·빈 값은 검증기가 이미 400으로 막았다.
        """
        return ProfileUpdate(
            display_name=self.display_name,
            email=self.email,
            phone=self.phone,
            phone_sent="phone" in self.model_fields_set,
        )


class AdminMemberStatusRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: AccountStatus = Field(description="active 활성화, inactive 비활성화(모든 로그인 종료)")


class AdminMemberRoleRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: ApiRole = Field(
        description="새 역할. 요청자보다 낮아야 하고(아니면 403) super_admin은 400 "
        "`ROLE_NOT_ASSIGNABLE`"
    )


class TemporaryPasswordResponse(BaseModel):
    """한 번만 보여 주는 임시 비밀번호(서버에는 해시만 저장)."""

    temporary_password: str = Field(
        description="12자 이상, 헷갈리는 문자(0·O·o·1·l·I) 없음. 다시 볼 수 없다"
    )


# ---- 이력 ----


class MemberHistoryRequest(PageRequest):
    model_config = ConfigDict(extra="forbid")


class MemberHistoryItem(BaseModel):
    id: uuid.UUID
    action: MemberHistoryAction
    changed_fields: list[str] = Field(
        description="바뀐 항목 이름(값은 없음). 예: display_name·email·phone·status·role·password·"
        "zones"
    )
    previous_role: ApiRole | None = Field(description="역할 변경의 이전 역할(그 밖에는 null)")
    new_role: ApiRole | None = Field(description="역할 변경의 새 역할(그 밖에는 null)")
    added_zone_ids: list[str] = Field(
        description="담당 구역 배정(assign_zones)에서 추가한 zone_id(그 밖에는 빈 목록)"
    )
    removed_zone_ids: list[str] = Field(
        description="담당 구역 배정(assign_zones)에서 해제한 zone_id(그 밖에는 빈 목록)"
    )
    changed_by_login_id: str | None = Field(description="작업자 아이디(콘솔 시드는 null)")
    changed_by_display_name: str | None
    changed_at: KSTDateTime
