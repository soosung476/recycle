"""관리자 회원 관리 서비스(명세 5절 '관리자 회원 관리', 7.1절).

규칙
- 관리 가능 대상(R-2): 바꾸는 API(정보 수정·상태 변경·역할 변경·삭제·임시 비밀번호 발급)의 대상
  회원 역할은 요청자 역할보다 낮아야 한다. 최고관리자는 중간관리자·일반 관리자·사용자, 중간관리자는
  일반 관리자·사용자, 일반 관리자는 사용자만 바꾼다. 동급·상위(본인 포함)는 403이다. 조회(검색·
  상세·이력)는 read 권한만 있으면 모든 회원을 보고, 항목마다 `manageable`로 바꿀 수 있는지 알린다.
- 마지막 활성 최고관리자(K7): 대상이 마지막 활성 최고관리자이면 비활성화·삭제·역할 변경은 요청자와
  무관하게 409 `LAST_SUPER_ADMIN`이다(관리 가능 대상 검사보다 먼저). 최고관리자 역할은 누구에게도
  주지 않는다(400 `ROLE_NOT_ASSIGNABLE`).
- 검사 순서: 없는·삭제된 회원 404 -> 마지막 활성 최고관리자 409 -> 관리 가능 대상 403 -> 같은 값이면
  변경·이력 없이 200. 거부되면 아무것도 저장하지 않는다.
- 이력(E4): 작업마다 대상·작업자·작업 종류·바뀐 항목 이름·시각을 남긴다. 이메일·휴대전화·비밀번호
  값은 남기지 않는다. 역할 변경만 바뀐 항목에 `role:<이전 코드>-><새 코드>`를 남긴다.
- 담당 구역(K6, 스토리 ⑤): 조회는 read, 배정(전체 교체)은 update. 배정 대상은 `USER`만(관리자 역할은
  400 `ZONE_ASSIGNMENT_NOT_ALLOWED`)이고 관리 가능 대상 규칙을 따른다. raw_bins에 없는 zone_id는 400
  (field: zone_ids). 바뀌면 이력 `ASSIGN_ZONES`(바뀐 항목 `zones:+<추가>|-<해제>`)를 남긴다.
  사용자를 관리자 역할로 바꾸면 남은 배정을 모두 해제하고 같은 이력을 남긴다.

동시성(MariaDB REPEATABLE READ, `innodb_snapshot_isolation=ON`): 인증·권한 확인 조회 트랜잭션을
끝내고(rollback), 새 트랜잭션의 첫 문장으로 잠금 읽기를 한다. 상태 변경·역할 변경·삭제는 먼저
최고관리자 역할 행을 잠가(SELECT … FOR UPDATE) 활성 최고관리자 수를 바꿀 수 있는 변경을 줄 세우고,
대상 회원 행을 잠근 뒤 활성 최고관리자 수를 센다. 잠금을 얻은 뒤의 첫 일반 조회가 스냅숏을 만들므로
앞선 요청이 커밋한 결과를 보고, 동시 요청에도 활성 최고관리자가 0명이 되지 않는다. 잠금 충돌(교착·
대기 초과·1020)은 `retry_on_conflict`로 처음부터 다시 한다.

커밋은 이 모듈이 한다.
"""

import logging
import secrets
import uuid
from collections.abc import Callable
from datetime import datetime

from sqlalchemy.orm import Session

from app.admin_members import repository
from app.admin_members.masking import mask_email, mask_phone
from app.admin_members.schemas import (
    AdminCreateMemberRequest,
    AdminMemberDetail,
    AdminMemberItem,
    AdminMemberSearchRequest,
    AdminUpdateMemberRequest,
    MemberHistoryAction,
    MemberHistoryItem,
    MemberHistoryRequest,
)
from app.auth import service as auth_service
from app.core.db import retry_on_conflict
from app.core.errors import (
    AppError,
    BadRequestError,
    ConflictError,
    ErrorCode,
    ForbiddenError,
    NotFoundError,
)
from app.core.pagination import Page
from app.core.security import decrypt_pii, hash_password
from app.members import repository as members_repository
from app.members import service as members_service
from app.members.constants import MemberAction, RegistrationSource, RoleCode
from app.members.models import Member, Role
from app.members.schemas import (
    AccountStatus,
    ApiRole,
    account_status,
    api_role,
    registered_via,
    role_code_of,
)
from app.permissions.service import Actor
from app.zones import repository as zones_repository
from app.zones import service as zones_service
from app.zones.schemas import MemberZonesResponse

logger = logging.getLogger(__name__)

# 임시 비밀번호(A15): 헷갈리기 쉬운 문자(숫자 0·1, 영문 O·o·I·l)를 뺀 영문 대소문자·숫자 16자
TEMPORARY_PASSWORD_LENGTH = 16
TEMPORARY_PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789"

ROLE_FIELD = "role"
_ROLE_CHANGE_ARROW = "->"


def generate_temporary_password() -> str:
    return "".join(
        secrets.choice(TEMPORARY_PASSWORD_ALPHABET) for _ in range(TEMPORARY_PASSWORD_LENGTH)
    )


def role_change_field(old: RoleCode, new: RoleCode) -> str:
    """역할 변경 이력의 바뀐 항목: `role:USER->ADMIN`."""
    return f"{ROLE_FIELD}:{old.value}{_ROLE_CHANGE_ARROW}{new.value}"


def parse_changed_fields(value: str | None) -> tuple[list[str], ApiRole | None, ApiRole | None]:
    """이력의 바뀐 항목 -> (항목 이름 목록, 이전 역할, 새 역할)."""
    names: list[str] = []
    previous: ApiRole | None = None
    new: ApiRole | None = None
    for entry in (value or "").split(","):
        if not entry:
            continue
        name, _, change = entry.partition(":")
        names.append(name)
        if name == ROLE_FIELD and _ROLE_CHANGE_ARROW in change:
            old_code, _, new_code = change.partition(_ROLE_CHANGE_ARROW)
            previous, new = api_role(RoleCode(old_code)), api_role(RoleCode(new_code))
    return names, previous, new


def zone_changes(value: str | None) -> zones_service.ZoneChange:
    """이력의 바뀐 항목에서 담당 구역 추가·해제 목록(담당 구역 배정이 아니면 빈 목록)."""
    for entry in (value or "").split(","):
        name, _, change = entry.partition(":")
        if name == zones_service.ZONES_FIELD:
            return zones_service.parse_zone_change(change)
    return zones_service.ZoneChange(added=(), removed=())


# ---- 관리 가능 대상 ----


def can_manage(actor: Actor, target_role: Role) -> bool:
    """대상 역할이 요청자 역할보다 낮으면 바꿀 수 있다(본인·동급·상위는 불가)."""
    return target_role.level < actor.level


def _check_manageable(actor: Actor, target: Member) -> None:
    if not can_manage(actor, target.role):
        raise ForbiddenError("자기보다 낮은 역할의 회원만 바꿀 수 있습니다.")


def _check_not_last_super_admin(db: Session, target: Member) -> None:
    """대상이 마지막 활성 최고관리자이면 409. 최고관리자 역할 행을 잠근 트랜잭션에서 부른다."""
    if (
        target.role.role_code is RoleCode.SUPER_ADMIN
        and target.is_active
        and members_repository.count_active_super_admins(db) <= 1
    ):
        raise ConflictError(code=ErrorCode.LAST_SUPER_ADMIN)


def _not_found() -> NotFoundError:
    return NotFoundError("회원을 찾을 수 없습니다.")


def _locked_target(
    db: Session, member_id: uuid.UUID, *, serialize_super_admins: bool = False
) -> Member:
    """(필요하면 최고관리자 역할 행을 먼저 잠그고) 대상 회원 행을 잠가 읽는다. 없거나 삭제면 404."""
    if serialize_super_admins:
        members_repository.get_role(db, RoleCode.SUPER_ADMIN, for_update=True)
    target = members_repository.get_member_for_update(db, member_id)
    if target is None or target.is_deleted:
        raise _not_found()
    return target


def _run_write[T](db: Session, label: str, write: Callable[[], T]) -> T:
    """조회 트랜잭션을 끝내고 새 트랜잭션에서 `write`(첫 문장이 잠금 읽기, 커밋까지)를 실행한다.

    거부(앱 오류)되면 바로 롤백해 잡은 행 잠금을 푼다.
    """
    db.rollback()
    try:
        return retry_on_conflict(db, write, label=label)
    except AppError:
        db.rollback()
        raise


def _add_history(
    db: Session,
    target: Member,
    actor: Actor,
    action: MemberAction,
    now: datetime,
    changed_fields: list[str] | None = None,
) -> None:
    members_repository.add_history(
        db,
        member_id=target.id,
        actor_member_id=actor.member_id,
        action=action.value,
        changed_fields=changed_fields or (),
        created_at=now,
    )


# ---- 응답 ----


def _item(member: Member, actor: Actor) -> AdminMemberItem:
    phone = decrypt_pii(member.phone_encrypted) if member.phone_encrypted else None
    return AdminMemberItem(
        id=member.id,
        login_id=member.login_id,
        display_name=member.display_name,
        email=mask_email(decrypt_pii(member.email_encrypted)),
        phone=mask_phone(phone),
        role=api_role(member.role.role_code),
        status=account_status(member),
        registered_via=registered_via(member),
        created_at=member.created_at,
        manageable=can_manage(actor, member.role),
    )


def _detail(member: Member, actor: Actor, now: datetime) -> AdminMemberDetail:
    return AdminMemberDetail(
        id=member.id,
        login_id=member.login_id,
        display_name=member.display_name,
        email=decrypt_pii(member.email_encrypted),
        phone=decrypt_pii(member.phone_encrypted) if member.phone_encrypted else None,
        role=api_role(member.role.role_code),
        status=account_status(member),
        registered_via=registered_via(member),
        created_at=member.created_at,
        updated_at=member.updated_at,
        must_change_password=member.must_change_password,
        locked=member.locked_until is not None and member.locked_until > now,
        manageable=can_manage(actor, member.role),
    )


# ---- 조회 ----


def search(db: Session, member: Member, request: AdminMemberSearchRequest) -> Page[AdminMemberItem]:
    actor = Actor.of(member)
    members, total = repository.search_members(
        db,
        keyword=request.keyword,
        role_code=role_code_of(request.role).value if request.role else None,
        is_active=None if request.status is None else request.status is AccountStatus.ACTIVE,
        offset=request.offset,
        limit=request.limit,
    )
    return Page[AdminMemberItem].of(
        [_item(found, actor) for found in members], total=total, request=request
    )


def get_detail(
    db: Session, member: Member, member_id: uuid.UUID, now: datetime
) -> AdminMemberDetail:
    actor = Actor.of(member)
    target = members_repository.get_member(db, member_id)
    if target is None or target.is_deleted:
        raise _not_found()
    return _detail(target, actor, now)


def history(
    db: Session, member_id: uuid.UUID, request: MemberHistoryRequest
) -> Page[MemberHistoryItem]:
    """삭제된 회원의 이력도 준다(누가 언제 삭제했는지 확인). 없는 회원은 404."""
    if not repository.member_exists(db, member_id):
        raise _not_found()
    rows, total = repository.search_history(
        db, member_id, offset=request.offset, limit=request.limit
    )
    items = []
    for row in rows:
        names, previous, new = parse_changed_fields(row.history.changed_fields)
        zones = zone_changes(row.history.changed_fields)
        items.append(
            MemberHistoryItem(
                id=row.history.id,
                action=MemberHistoryAction.of(row.history.action),
                changed_fields=names,
                previous_role=previous,
                new_role=new,
                added_zone_ids=list(zones.added),
                removed_zone_ids=list(zones.removed),
                changed_by_login_id=row.actor_login_id,
                changed_by_display_name=row.actor_display_name,
                changed_at=row.history.created_at,
            )
        )
    return Page[MemberHistoryItem].of(items, total=total, request=request)


# ---- 등록 ----


def create(
    db: Session, member: Member, body: AdminCreateMemberRequest, now: datetime
) -> AdminMemberDetail:
    """일반 사용자(USER)·관리자 등록·활성으로 만든다. 아이디·이메일 중복은 409."""
    actor = Actor.of(member)
    created = members_service.create_member(
        db,
        body.to_new_member(),
        role_code=RoleCode.USER,
        source=RegistrationSource.ADMIN,
        action=MemberAction.ADMIN_CREATE,
        self_actor=False,
        actor_member_id=actor.member_id,
    )
    db.commit()
    logger.info("관리자 회원 등록: actor=%s member_id=%s", actor.member_id, created.id)
    return _detail(created, actor, now)


# ---- 변경 ----


def update_profile(
    db: Session,
    member: Member,
    member_id: uuid.UUID,
    body: AdminUpdateMemberRequest,
    now: datetime,
) -> AdminMemberDetail:
    """보낸 항목(표시 이름·이메일·휴대전화)만 바꾼다. 바뀐 것이 없으면 이력 없이 200."""
    actor = Actor.of(member)
    update = body.to_profile_update()

    def write() -> tuple[Member, list[str]]:
        target = _locked_target(db, member_id)
        _check_manageable(actor, target)
        changed = members_service.apply_profile_update(db, target, update)
        if changed:
            _add_history(db, target, actor, MemberAction.ADMIN_UPDATE_PROFILE, now, changed)
        db.commit()
        return target, changed

    target, changed = _run_write(db, "회원 정보 수정", write)
    if changed:
        logger.info(
            "관리자 회원 정보 수정: actor=%s member_id=%s fields=%s",
            actor.member_id,
            target.id,
            ",".join(changed),
        )
    return _detail(target, actor, now)


def change_status(
    db: Session, member: Member, member_id: uuid.UUID, status: AccountStatus, now: datetime
) -> AdminMemberDetail:
    """활성화·비활성화. 비활성화하면 그 회원의 모든 토큰 묶음을 폐기한다(다음 요청부터 401)."""
    actor = Actor.of(member)
    activate = status is AccountStatus.ACTIVE

    def write() -> tuple[Member, bool]:
        target = _locked_target(db, member_id, serialize_super_admins=True)
        if not activate:
            _check_not_last_super_admin(db, target)
        _check_manageable(actor, target)
        if target.is_active == activate:
            db.commit()  # 바뀐 것 없이 잠금만 푼다
            return target, False
        target.is_active = activate
        if not activate:
            auth_service.revoke_all_sessions(db, target.id, now)
        action = MemberAction.ACTIVATE if activate else MemberAction.DEACTIVATE
        _add_history(db, target, actor, action, now, ["status"])
        db.commit()
        return target, True

    target, changed = _run_write(db, "회원 상태 변경", write)
    if changed:
        logger.info(
            "관리자 회원 상태 변경: actor=%s member_id=%s status=%s",
            actor.member_id,
            target.id,
            status,
        )
    return _detail(target, actor, now)


def change_role(
    db: Session, member: Member, member_id: uuid.UUID, role: ApiRole, now: datetime
) -> AdminMemberDetail:
    """역할 변경(G9: 계정당 하나). 로그인은 유지되고 다음 요청부터 새 역할의 권한이 적용된다.

    담당 구역은 `USER`만 가지므로(K6) 관리자 역할로 바꾸면 남은 배정을 같은 트랜잭션에서 모두
    해제하고 이력 `ASSIGN_ZONES`를 함께 남긴다(다시 사용자로 바꿔도 예전 배정이 되살아나지 않음).
    """
    if role is ApiRole.SUPER_ADMIN:
        raise BadRequestError(code=ErrorCode.ROLE_NOT_ASSIGNABLE, field="role")
    actor = Actor.of(member)
    new_code = role_code_of(role)

    def write() -> tuple[Member, str | None, zones_service.ZoneChange | None]:
        target = _locked_target(db, member_id, serialize_super_admins=True)
        _check_not_last_super_admin(db, target)
        _check_manageable(actor, target)
        new_role = members_repository.get_role(db, new_code)
        if new_role is None:
            raise RuntimeError("역할이 없습니다. 먼저 시드 명령을 실행하세요.")
        if new_role.level >= actor.level:
            raise ForbiddenError("자기보다 낮은 역할만 줄 수 있습니다.")
        old_role = target.role
        if old_role.id == new_role.id:
            db.commit()  # 바뀐 것 없이 잠금만 푼다
            return target, None, None
        target.role = new_role
        change = role_change_field(old_role.role_code, new_role.role_code)
        _add_history(db, target, actor, MemberAction.CHANGE_ROLE, now, [change])
        released = None
        if new_role.role_code is not RoleCode.USER:
            released = zones_service.replace_member_zones(
                db, member_id=target.id, zone_ids=[], actor_member_id=actor.member_id, now=now
            )
            if released.changed:
                field = released.history_field()
                _add_history(db, target, actor, MemberAction.ASSIGN_ZONES, now, [field])
        db.commit()
        return target, change, released

    target, change, released = _run_write(db, "회원 역할 변경", write)
    if change is not None:
        logger.info(
            "관리자 회원 역할 변경: actor=%s member_id=%s %s", actor.member_id, target.id, change
        )
    if released is not None and released.changed:
        logger.info(
            "관리자 역할 변경으로 담당 구역 해제: actor=%s member_id=%s removed=%s",
            actor.member_id,
            target.id,
            ",".join(released.removed),
        )
    return _detail(target, actor, now)


def delete(db: Session, member: Member, member_id: uuid.UUID, now: datetime) -> None:
    """소프트 삭제(`deleted_at`만 표시)하고 모든 토큰 묶음을 폐기한다."""
    actor = Actor.of(member)

    def write() -> None:
        target = _locked_target(db, member_id, serialize_super_admins=True)
        _check_not_last_super_admin(db, target)
        _check_manageable(actor, target)
        target.soft_delete(now)
        auth_service.revoke_all_sessions(db, target.id, now)
        _add_history(db, target, actor, MemberAction.DELETE, now)
        db.commit()

    _run_write(db, "회원 삭제", write)
    logger.info("관리자 회원 삭제: actor=%s member_id=%s", actor.member_id, member_id)


def issue_temporary_password(
    db: Session, member: Member, member_id: uuid.UUID, now: datetime
) -> str:
    """무작위 임시 비밀번호의 해시를 저장하고 변경 필요 표시를 켜고 로그인 잠금을 푼다.

    평문은 응답으로 한 번만 돌려주고 DB·이력·로그에는 남기지 않는다. 그 회원은 다음 로그인부터
    임시 비밀번호 변경 흐름(스토리 ②)을 탄다.
    """
    actor = Actor.of(member)
    temporary = generate_temporary_password()
    password_hash = hash_password(temporary)  # 잠금을 잡기 전에 계산한다(Argon2id는 느림)

    def write() -> None:
        target = _locked_target(db, member_id)
        _check_manageable(actor, target)
        target.password_hash = password_hash
        target.must_change_password = True
        target.failed_login_count = 0
        target.locked_until = None
        _add_history(db, target, actor, MemberAction.ISSUE_TEMPORARY_PASSWORD, now, ["password"])
        db.commit()

    _run_write(db, "임시 비밀번호 발급", write)
    logger.info("관리자 임시 비밀번호 발급: actor=%s member_id=%s", actor.member_id, member_id)
    return temporary


# ---- 담당 구역(K6) ----


def get_zones(db: Session, member_id: uuid.UUID) -> MemberZonesResponse:
    """회원의 담당 구역. 없거나 삭제된 회원은 404."""
    target = members_repository.get_member(db, member_id)
    if target is None or target.is_deleted:
        raise _not_found()
    return zones_service.member_zones(db, member_id)


def assign_zones(
    db: Session, member: Member, member_id: uuid.UUID, zone_ids: list[str], now: datetime
) -> MemberZonesResponse:
    """담당 구역 전체 교체(빈 목록이면 모두 해제). 같은 구성이면 변경·이력 없이 200.

    검사 순서: 없는·삭제된 회원 404 -> 관리 가능 대상 403 -> 사용자 역할이 아님 400
    `ZONE_ASSIGNMENT_NOT_ALLOWED` -> raw_bins에 없는 zone_id 400(field: zone_ids).
    """
    actor = Actor.of(member)

    def write() -> zones_service.ZoneChange:
        target = _locked_target(db, member_id)
        _check_manageable(actor, target)
        if target.role.role_code is not RoleCode.USER:
            raise BadRequestError(code=ErrorCode.ZONE_ASSIGNMENT_NOT_ALLOWED)
        if set(zone_ids) - zones_repository.existing_zone_ids(db, zone_ids):
            raise BadRequestError(
                "구역 목록에 없는 zone_id가 있습니다.",
                code=ErrorCode.VALIDATION_ERROR,
                field="zone_ids",
            )
        change = zones_service.replace_member_zones(
            db, member_id=target.id, zone_ids=zone_ids, actor_member_id=actor.member_id, now=now
        )
        if change.changed:
            _add_history(
                db, target, actor, MemberAction.ASSIGN_ZONES, now, [change.history_field()]
            )
        db.commit()
        return change

    change = _run_write(db, "담당 구역 배정", write)
    if change.changed:
        logger.info(
            "관리자 담당 구역 배정: actor=%s member_id=%s added=%s removed=%s",
            actor.member_id,
            member_id,
            ",".join(change.added),
            ",".join(change.removed),
        )
    return zones_service.member_zones(db, member_id)
