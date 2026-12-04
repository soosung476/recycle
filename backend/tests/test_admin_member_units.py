"""관리자 회원 관리의 순수 규칙: 목록 가림(O2), 임시 비밀번호 생성(A15), 이력 표현."""

import pytest

from app.admin_members.masking import mask_email, mask_phone
from app.admin_members.schemas import MemberHistoryAction
from app.admin_members.service import (
    TEMPORARY_PASSWORD_ALPHABET,
    generate_temporary_password,
    parse_changed_fields,
    role_change_field,
)
from app.members.constants import MemberAction, RoleCode
from app.members.schemas import ApiRole
from app.members.validation import PASSWORD_MAX, PASSWORD_MIN


@pytest.mark.parametrize(
    ("email", "masked"),
    [
        ("alice@example.com", "al***@example.com"),
        ("abc@x.io", "ab***@x.io"),
        ("ab@x.io", "a***@x.io"),  # 로컬부 2자 이하면 1글자만
        ("a@x.io", "a***@x.io"),
        ("first.last+tag@sub.example.co.kr", "fi***@sub.example.co.kr"),
    ],
)
def test_mask_email_keeps_two_leading_chars_and_domain(email: str, masked: str) -> None:
    assert mask_email(email) == masked
    local = email.split("@")[0]
    if len(local) > 2:
        assert local not in mask_email(email)


def test_mask_email_without_at_sign_hides_everything() -> None:
    assert mask_email("not-an-email") == "***"


@pytest.mark.parametrize(
    ("phone", "masked"),
    [
        ("01012345678", "010****5678"),
        ("0101234567", "010***4567"),
        ("0212345678", "021***5678"),
        (None, None),
        ("1234567", "*******"),  # 저장 규칙 밖의 짧은 값은 전부 가린다
    ],
)
def test_mask_phone_keeps_first_three_and_last_four(phone: str | None, masked: str | None) -> None:
    assert mask_phone(phone) == masked


def test_temporary_password_is_long_random_and_unambiguous() -> None:
    passwords = {generate_temporary_password() for _ in range(50)}

    assert len(passwords) == 50  # 매번 다르다
    for password in passwords:
        assert PASSWORD_MIN <= len(password) <= PASSWORD_MAX
        assert set(password) <= set(TEMPORARY_PASSWORD_ALPHABET)
    assert not set("0O1lIo") & set(TEMPORARY_PASSWORD_ALPHABET)


def test_role_change_field_round_trips_to_api_roles() -> None:
    field = role_change_field(RoleCode.USER, RoleCode.ADMIN)

    assert field == "role:USER->ADMIN"
    assert parse_changed_fields(field) == (["role"], ApiRole.USER, ApiRole.ADMIN)


@pytest.mark.parametrize(
    ("stored", "expected"),
    [
        (None, ([], None, None)),
        ("", ([], None, None)),
        ("status", (["status"], None, None)),
        ("display_name,email,phone", (["display_name", "email", "phone"], None, None)),
    ],
)
def test_parse_changed_fields_without_role(
    stored: str | None, expected: tuple[list[str], None, None]
) -> None:
    assert parse_changed_fields(stored) == expected


def test_every_member_action_has_a_lowercase_api_value() -> None:
    assert {action.value.lower() for action in MemberAction} == set(MemberHistoryAction)
    for action in MemberAction:
        assert MemberHistoryAction.of(action.value).value == action.value.lower()
