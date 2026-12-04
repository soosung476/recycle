"""내 정보 서비스. 대상은 항상 로그인한 본인이다(다른 회원을 지정하는 경로·파라미터는 없다)."""

import logging

from sqlalchemy.orm import Session

from app.core.errors import BadRequestError, ErrorCode
from app.core.security import decrypt_pii, email_hmac, encrypt_pii, hash_password, verify_password
from app.me.schemas import UpdateMyProfileRequest
from app.members import repository as members_repository
from app.members.constants import MemberAction
from app.members.models import Member
from app.members.service import duplicate_email_error, flush_or_conflict

logger = logging.getLogger(__name__)


def update_profile(db: Session, member: Member, body: UpdateMyProfileRequest) -> Member:
    """보낸 항목만 바꾼다. 실제로 바뀐 항목 이름을 회원 이력에 남긴다(값은 남기지 않음).

    모든 검사를 마친 뒤에 값을 바꾸므로, 실패하면 기존 정보가 그대로다.
    """
    sent = body.model_fields_set
    changed: list[str] = []
    new_display_name = member.display_name
    new_email_hash: str | None = None
    new_phone_encrypted = member.phone_encrypted

    # 스키마 검증기가 보낸 표시 이름·이메일의 null·빈 값을 이미 400으로 막았다.
    if body.display_name is not None and body.display_name != member.display_name:
        new_display_name = body.display_name
        changed.append("display_name")
    if body.email is not None:
        email_hash = email_hmac(body.email)
        if email_hash != member.email_hash:
            if members_repository.email_hash_exists(db, email_hash, exclude_member_id=member.id):
                raise duplicate_email_error()
            new_email_hash = email_hash
            changed.append("email")
    if "phone" in sent:
        current_phone = decrypt_pii(member.phone_encrypted) if member.phone_encrypted else None
        if body.phone != current_phone:
            new_phone_encrypted = encrypt_pii(body.phone) if body.phone else None
            changed.append("phone")

    if not changed:
        return member

    member.display_name = new_display_name
    if new_email_hash is not None and body.email is not None:
        member.email_hash = new_email_hash
        member.email_encrypted = encrypt_pii(body.email)
    member.phone_encrypted = new_phone_encrypted
    flush_or_conflict(db)  # 동시 수정으로 이메일 고유 제약에 걸리면 409
    members_repository.add_history(
        db,
        member_id=member.id,
        actor_member_id=member.id,
        action=MemberAction.UPDATE_PROFILE.value,
        changed_fields=changed,
    )
    db.commit()
    logger.info("내 정보 수정: member_id=%s fields=%s", member.id, ",".join(changed))
    return member


def change_password(
    db: Session, member: Member, *, current_password: str, new_password: str
) -> None:
    """현재 비밀번호를 확인하고 새 해시를 저장한다. 다른 기기의 로그인은 유지한다(A12)."""
    valid, _ = verify_password(current_password, member.password_hash)
    if not valid:
        raise BadRequestError(code=ErrorCode.CURRENT_PASSWORD_MISMATCH, field="current_password")
    member.password_hash = hash_password(new_password)
    members_repository.add_history(
        db,
        member_id=member.id,
        actor_member_id=member.id,
        action=MemberAction.CHANGE_PASSWORD.value,
        changed_fields=["password"],
    )
    db.commit()
    logger.info("비밀번호 변경: member_id=%s", member.id)
