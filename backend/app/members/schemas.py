"""회원 응답 스키마(비밀값 없음: 비밀번호·해시·토큰은 어떤 응답에도 넣지 않는다)."""

import uuid

from pydantic import BaseModel, Field

from app.members.models import Member


class RoleSummary(BaseModel):
    code: str = Field(examples=["USER"], description="역할 코드")
    name: str = Field(examples=["사용자"], description="역할 이름")


class MemberSummary(BaseModel):
    """로그인 상태·가입·로그인 응답의 회원 요약."""

    id: uuid.UUID
    login_id: str = Field(examples=["alice01"])
    display_name: str = Field(examples=["앨리스"])
    role: RoleSummary
    must_change_password: bool = Field(description="임시 비밀번호를 바꿔야 하는지")

    @classmethod
    def of(cls, member: Member) -> "MemberSummary":
        return cls(
            id=member.id,
            login_id=member.login_id,
            display_name=member.display_name,
            role=RoleSummary(code=member.role.code, name=member.role.name),
            must_change_password=member.must_change_password,
        )
