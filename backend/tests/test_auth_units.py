"""입력 규칙·개인정보 암호화·토큰 도구 단위 테스트."""

import uuid
from datetime import datetime, timedelta

import jwt
import pytest
from pydantic import ValidationError
from starlette.responses import Response

from app.auth.cookies import clear_auth_cookies, cookie_header
from app.auth.tokens import (
    InvalidAccessTokenError,
    create_access_token,
    decode_access_token,
    hash_refresh_token,
    kst_epoch,
    kst_from_epoch,
    new_refresh_token,
)
from app.core.config import get_settings
from app.core.errors import ERROR_CATALOG, ErrorCode
from app.core.security import (
    PIIDecryptionError,
    decrypt_pii,
    email_hmac,
    encrypt_pii,
    hash_password,
    verify_password,
)
from app.members import validation
from app.members.constants import RoleCode
from app.members.models import Member
from app.members.schemas import account_status, api_role, registered_via
from tests.helpers import DUMMY_KEY, make_settings

# ---- 입력 규칙 ----


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("abcd", "abcd"),
        ("  Ab_c-1 ", "ab_c-1"),
        ("9" + "a" * 19, "9" + "a" * 19),
        ("_abc", "_abc"),  # 첫 글자 제한 없음
        ("-ABC", "-abc"),
        ("\tUSER_01\n", "user_01"),
    ],
)
def test_login_id_accepts_letters_digits_underscore_hyphen_4_to_20(raw: str, expected: str) -> None:
    assert validation.normalize_login_id(raw) == expected


@pytest.mark.parametrize(
    "raw",
    ["abc", "a" * 21, "a.bc", ".abc", "ab cd", "abçd", "\u212aelvin", "한글아이디", "ab@cd", ""],
)
def test_login_id_rejects_bad_format_with_contract_message(raw: str) -> None:
    with pytest.raises(ValueError) as excinfo:
        validation.normalize_login_id(raw)
    assert str(excinfo.value) == (
        "아이디는 영문·숫자·밑줄(_)·하이픈(-)으로 4~20자를 입력해 주세요."
    )
    assert validation.canonical_login_id(raw) is None


def test_password_length_bounds_without_stripping() -> None:
    assert validation.check_password(" " * 12) == " " * 12
    assert validation.check_password("p" * 128) == "p" * 128
    for bad in ("p" * 11, "p" * 129):
        with pytest.raises(ValueError):
            validation.check_password(bad)


@pytest.mark.parametrize(
    "blank",
    [
        "",
        "   ",
        "\u200b",
        "\u3164",
        "\u3164\u3164",
        "\u115f",
        "\u1160",
        "\uffa0",
        "\u2800",
        "\u0301",
        "\u20dd",
        " \u3164 \u2800\u0301 ",
    ],
)
def test_display_name_without_visible_character_is_rejected(blank: str) -> None:
    with pytest.raises(ValueError, match="표시 이름을 입력하세요"):
        validation.normalize_display_name(blank)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("  앨리스 ", "앨리스"),
        ("Ame\u0301lie", "Ame\u0301lie"),  # 결합 악센트가 붙은 이름
        ("ㄱ\u3164ㄴ", "ㄱ\u3164ㄴ"),  # 채움 문자가 섞여도 보이는 글자가 있음
        ("\u2800가", "\u2800가"),
    ],
)
def test_display_name_with_visible_character_is_kept(raw: str, expected: str) -> None:
    assert validation.normalize_display_name(raw) == expected


def test_email_and_phone_normalization() -> None:
    assert validation.normalize_email("  A.B+tag@Sub.Example.CO.KR ") == "a.b+tag@sub.example.co.kr"
    assert validation.normalize_phone(None) is None
    assert validation.normalize_phone(" - ") is None
    assert validation.normalize_phone("010 1234-5678") == "01012345678"
    for bad_email in ("a@b", "a b@example.com", "ä@example.com", "@example.com"):
        with pytest.raises(ValueError):
            validation.normalize_email(bad_email)
    for bad_phone in ("010123456", "010123456789", "０１０１２３４５６７８"):
        with pytest.raises(ValueError):
            validation.normalize_phone(bad_phone)


# ---- 비밀번호·개인정보 ----


def test_password_hash_is_argon2id_and_verifies() -> None:
    hashed = hash_password("correct horse battery")
    assert hashed.startswith("$argon2id$")
    assert verify_password("correct horse battery", hashed)[0] is True
    assert verify_password("correct horse batter", hashed)[0] is False


def test_pii_encryption_round_trip_without_plaintext() -> None:
    first, second = encrypt_pii("alice@example.com"), encrypt_pii("alice@example.com")
    assert first != second  # 매번 다른 암호문
    assert "alice" not in first
    assert decrypt_pii(first) == decrypt_pii(second) == "alice@example.com"
    with pytest.raises(PIIDecryptionError):
        decrypt_pii("gAAAAAbroken")


def test_email_hmac_is_deterministic_hex() -> None:
    value = email_hmac("alice@example.com")
    assert value == email_hmac("alice@example.com") != email_hmac("bob@example.com")
    assert len(value) == 64 and int(value, 16) >= 0


def test_settings_require_fernet_pii_key() -> None:
    with pytest.raises(ValidationError) as excinfo:
        make_settings(pii_encryption_key=DUMMY_KEY)
    assert "PII_ENCRYPTION_KEY" in str(excinfo.value)
    assert DUMMY_KEY not in str(excinfo.value)


# ---- 토큰·쿠키 ----


def test_access_token_round_trip_and_expiry_against_given_clock() -> None:
    member_id, family_id = uuid.uuid4(), uuid.uuid4()
    issued = datetime(2026, 12, 3, 9, 0, 0)
    token = create_access_token(
        member_id, family_id, issued_at=issued, expires_at=issued + timedelta(hours=8)
    )

    claims = decode_access_token(token, now=issued + timedelta(hours=7))
    assert (claims.member_id, claims.family_id) == (member_id, family_id)
    assert claims.expires_at == kst_epoch(issued + timedelta(hours=8))
    with pytest.raises(InvalidAccessTokenError):
        decode_access_token(token, now=issued + timedelta(hours=8))
    # 만료를 보지 않는 해석(로그아웃용)도 서명은 검사한다.
    assert decode_access_token(token, now=None).family_id == family_id
    with pytest.raises(InvalidAccessTokenError):
        decode_access_token(token[:-2] + ("AA" if token[-2:] != "AA" else "BB"), now=None)


def test_access_token_requires_access_type_and_claims() -> None:
    key = get_settings().jwt_secret_key.get_secret_value()
    base = {"sub": str(uuid.uuid4()), "sid": str(uuid.uuid4()), "iat": 1, "exp": 4102444800}
    for payload in (
        {**base, "typ": "refresh"},
        {key_: value for key_, value in base.items() if key_ != "sid"} | {"typ": "access"},
        {**base, "sub": "not-a-uuid", "typ": "access"},
    ):
        with pytest.raises(InvalidAccessTokenError):
            decode_access_token(jwt.encode(payload, key, algorithm="HS256"), now=None)


def test_kst_epoch() -> None:
    assert kst_epoch(datetime(1970, 1, 1, 9, 0, 0)) == 0


def test_kst_from_epoch_is_inverse_of_kst_epoch() -> None:
    assert kst_from_epoch(0) == datetime(1970, 1, 1, 9, 0, 0)
    value = datetime(2026, 12, 3, 23, 59, 59)
    assert kst_from_epoch(kst_epoch(value)) == value
    assert kst_from_epoch(kst_epoch(value)).tzinfo is None


# ---- API 표현 값(②-보정 AC-4·AC-6) ----


def test_api_role_values_for_every_role_code() -> None:
    assert {code: api_role(code).value for code in RoleCode} == {
        RoleCode.SUPER_ADMIN: "super_admin",
        RoleCode.MIDDLE_ADMIN: "mid_admin",
        RoleCode.ADMIN: "admin",
        RoleCode.USER: "user",
    }


@pytest.mark.parametrize(
    ("is_active", "source", "status", "via"),
    [
        (True, "SELF", "active", "self"),
        (False, "SELF", "inactive", "self"),
        (True, "ADMIN", "active", "admin"),
        (False, "ADMIN", "inactive", "admin"),
    ],
)
def test_account_status_and_registered_via(
    is_active: bool, source: str, status: str, via: str
) -> None:
    member = Member(is_active=is_active, registration_source=source)

    assert account_status(member).value == status
    assert registered_via(member).value == via


def test_refresh_token_is_random_and_hashed() -> None:
    first, second = new_refresh_token(), new_refresh_token()
    assert first != second and len(first) >= 43
    assert hash_refresh_token(first) == hash_refresh_token(first)
    assert len(hash_refresh_token(first)) == 64 and first not in hash_refresh_token(first)


def test_cookie_header_format() -> None:
    assert cookie_header("access_token", "abc", path="/api", max_age=28800) == (
        "access_token=abc; HttpOnly; Max-Age=28800; Path=/api; SameSite=Lax"
    )
    response = Response()
    clear_auth_cookies(response)
    assert response.headers.getlist("set-cookie") == [
        "access_token=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Max-Age=0; Path=/api;"
        " SameSite=Lax",
        "refresh_token=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Max-Age=0;"
        " Path=/api/v1/auth; SameSite=Lax",
    ]


@pytest.mark.parametrize(
    ("code", "status"),
    [
        ("INVALID_CREDENTIALS", 401),
        ("DUPLICATE_LOGIN_ID", 409),
        ("DUPLICATE_EMAIL", 409),
        ("PASSWORD_CHANGE_REQUIRED", 403),
        ("PASSWORD_CHANGE_NOT_REQUIRED", 403),
        ("ORIGIN_NOT_ALLOWED", 403),
        ("CURRENT_PASSWORD_MISMATCH", 400),
        ("CONCURRENT_UPDATE", 409),
    ],
)
def test_auth_error_codes_are_in_catalog(code: str, status: int) -> None:
    spec = ERROR_CATALOG[ErrorCode(code)]
    assert spec.status == status and spec.message
