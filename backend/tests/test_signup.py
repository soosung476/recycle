"""회원 가입(AC-3·AC-4)."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.security import decrypt_pii, email_hmac
from app.members import repository as members_repository
from app.members.models import Member, MemberHistory
from tests.auth_support import PASSWORD, login_response, reload_member, send, signup_body

SIGNUP = "/api/v1/auth/signup"


def _signup(client: TestClient, **overrides: object):
    return send(client, "POST", SIGNUP, json=signup_body(**overrides))


def _member_count(db: Session) -> int:
    return int(db.scalar(select(func.count()).select_from(Member)) or 0)


# ---- AC-3: 가입 성공 ----


def test_signup_creates_active_user_with_normalized_encrypted_values(
    client: TestClient, db_session: Session, roles: None
) -> None:
    response = _signup(
        client,
        login_id="  Alice01 ",
        display_name="  앨리스  ",
        email="  Alice@Example.COM ",
        phone="010-1234 5678",
    )

    assert response.status_code == 201, response.text
    body = response.json()
    assert body == {
        "id": body["id"],
        "login_id": "alice01",
        "display_name": "앨리스",
        "role": {"code": "USER", "name": "사용자"},
        "must_change_password": False,
    }
    # 응답에 비밀값이 없고 토큰 쿠키도 주지 않는다.
    assert PASSWORD not in response.text
    assert "argon2" not in response.text and "token" not in response.text
    assert "set-cookie" not in response.headers

    member = reload_member(db_session, "alice01")
    assert str(member.id) == body["id"]
    assert member.role.code == "USER"
    assert member.registration_source == "SELF"
    assert member.is_active is True
    assert member.must_change_password is False
    assert member.deleted_at is None
    # 이메일·휴대전화 열에는 평문이 없고, 복호화하면 정규화한 값이다.
    for plain in ("alice@example.com", "Alice@Example.COM", "01012345678", "010-1234 5678"):
        assert plain not in member.email_encrypted
        assert member.phone_encrypted is not None and plain not in member.phone_encrypted
    assert decrypt_pii(member.email_encrypted) == "alice@example.com"
    assert decrypt_pii(member.phone_encrypted) == "01012345678"
    assert member.email_hash == email_hmac("alice@example.com")
    assert member.password_hash.startswith("$argon2id$")
    assert PASSWORD not in member.password_hash

    history = db_session.scalars(
        select(MemberHistory).where(MemberHistory.member_id == member.id)
    ).all()
    assert [(row.action, row.actor_member_id) for row in history] == [("SIGNUP", member.id)]


@pytest.mark.parametrize("phone", [None, "", "  ", "-"])
def test_empty_phone_is_stored_as_null(
    client: TestClient, db_session: Session, roles: None, phone: str | None
) -> None:
    response = _signup(client, phone=phone)

    assert response.status_code == 201, response.text
    assert reload_member(db_session, "alice01").phone_encrypted is None


def test_phone_can_be_omitted(client: TestClient, db_session: Session, roles: None) -> None:
    body = signup_body()
    del body["phone"]
    response = send(client, "POST", SIGNUP, json=body)

    assert response.status_code == 201
    assert reload_member(db_session, "alice01").phone_encrypted is None


@pytest.mark.parametrize(
    ("phone", "stored"),
    [
        ("0101234567", "0101234567"),
        ("010 1234 5678", "01012345678"),
        ("02-1234-5678", "0212345678"),
        (" 010-1234-5678 ", "01012345678"),
    ],
)
def test_phone_10_or_11_digits_after_removing_spaces_and_hyphens(
    client: TestClient, db_session: Session, roles: None, phone: str, stored: str
) -> None:
    response = _signup(client, phone=phone)

    assert response.status_code == 201
    member = reload_member(db_session, "alice01")
    assert member.phone_encrypted is not None
    assert decrypt_pii(member.phone_encrypted) == stored


def test_password_whitespace_is_preserved(
    client: TestClient, db_session: Session, roles: None
) -> None:
    spaced = "  spaced pass  "  # 15자(앞뒤 공백 포함)
    response = _signup(client, password=spaced, password_confirm=spaced)
    assert response.status_code == 201

    assert login_response(client, "alice01", spaced).status_code == 200
    assert login_response(client, "alice01", spaced.strip()).status_code == 401


# ---- AC-4: 입력 검증 400 + field, 응답에 비밀번호 없음 ----

INVALID_INPUTS = [
    ("login_id", {"login_id": "abc"}),  # 3자
    ("login_id", {"login_id": "a" * 31}),
    ("login_id", {"login_id": "_alice"}),  # 첫 글자가 영문·숫자가 아님
    ("login_id", {"login_id": "ali ce"}),
    ("login_id", {"login_id": "앨리스01"}),
    ("login_id", {"login_id": "Kelvin"}),  # 켈빈 기호(소문자로 바꾸면 'k')
    ("display_name", {"display_name": "   "}),
    ("display_name", {"display_name": "\u200b"}),  # 영폭 공백(서식 문자)만
    ("display_name", {"display_name": " \u200b \u2060\u0007 "}),  # 서식·제어 문자와 공백만
    ("display_name", {"display_name": "\u3164"}),  # 한글 채움 문자
    ("display_name", {"display_name": "\u3164\u3164"}),
    ("display_name", {"display_name": "\u115f\u1160"}),  # 한글 초성·중성 채움 문자
    ("display_name", {"display_name": "\uffa0"}),  # 반각 한글 채움 문자
    ("display_name", {"display_name": "\u2800"}),  # 점자 빈칸
    ("display_name", {"display_name": "\u0301"}),  # 결합 표시(악센트)만
    ("display_name", {"display_name": " \u3164\u2800\u20dd\u200b "}),  # 위 문자와 공백 섞음
    ("display_name", {"display_name": "가" * 51}),
    ("email", {"email": "not-an-email"}),
    ("email", {"email": "alice@example"}),
    ("email", {"email": "alice@@example.com"}),
    ("email", {"email": "a" * 245 + "@example.com"}),  # 257자
    ("phone", {"phone": "010123456"}),  # 9자리
    ("phone", {"phone": "010123456789"}),  # 12자리
    ("phone", {"phone": "010-1234-567a"}),
    ("password", {"password": "p" * 11, "password_confirm": "p" * 11}),
    ("password", {"password": "p" * 129, "password_confirm": "p" * 129}),
    ("password_confirm", {"password_confirm": PASSWORD + "x"}),
]


@pytest.mark.parametrize(("field", "overrides"), INVALID_INPUTS)
def test_invalid_input_is_400_with_field_and_no_password(
    client: TestClient, db_session: Session, roles: None, field: str, overrides: dict[str, str]
) -> None:
    response = _signup(client, **overrides)

    assert response.status_code == 400, response.text
    body = response.json()
    assert body["code"] == "VALIDATION_ERROR"
    assert body["field"] == field
    for secret in {PASSWORD, overrides.get("password"), overrides.get("password_confirm")}:
        if secret:
            assert secret not in response.text
    assert _member_count(db_session) == 0


@pytest.mark.parametrize(
    "field", ["login_id", "display_name", "email", "password", "password_confirm"]
)
def test_missing_required_field_is_400(
    client: TestClient, db_session: Session, roles: None, field: str
) -> None:
    body = signup_body()
    del body[field]

    response = send(client, "POST", SIGNUP, json=body)

    assert response.status_code == 400
    assert response.json()["field"] == field


def test_unknown_field_like_role_is_rejected(
    client: TestClient, db_session: Session, roles: None
) -> None:
    response = _signup(client, role="SUPER_ADMIN")

    assert response.status_code == 400
    assert response.json()["field"] == "role"
    assert _member_count(db_session) == 0


@pytest.mark.parametrize("login_id", ["ALICE01", "  Alice01  "])
def test_duplicate_login_id_ignoring_case_is_409(
    client: TestClient, db_session: Session, roles: None, login_id: str
) -> None:
    assert _signup(client).status_code == 201

    response = _signup(client, login_id=login_id, email="other@example.com")

    assert response.status_code == 409
    assert response.json() == {
        "code": "DUPLICATE_LOGIN_ID",
        "message": "이미 사용 중인 아이디입니다.",
        "field": "login_id",
    }
    assert _member_count(db_session) == 1


@pytest.mark.parametrize(
    "email", ["ALICE@EXAMPLE.COM", "  alice@example.com  ", " Alice@Example.com"]
)
def test_duplicate_email_ignoring_case_and_spaces_is_409(
    client: TestClient, db_session: Session, roles: None, email: str
) -> None:
    assert _signup(client).status_code == 201

    response = _signup(client, login_id="bob01", email=email)

    assert response.status_code == 409
    assert response.json() == {
        "code": "DUPLICATE_EMAIL",
        "message": "이미 사용 중인 이메일입니다.",
        "field": "email",
    }
    assert _member_count(db_session) == 1


@pytest.mark.parametrize(
    ("overrides", "field"),
    [
        ({"login_id": "ALICE01", "email": "other@example.com"}, "login_id"),
        ({"login_id": "bob01", "email": "ALICE@example.com"}, "email"),
    ],
)
def test_db_unique_constraint_race_is_mapped_to_409(
    client: TestClient,
    db_session: Session,
    roles: None,
    monkeypatch: pytest.MonkeyPatch,
    overrides: dict[str, str],
    field: str,
) -> None:
    """동시 가입: 사전 조회를 통과한 뒤 DB 고유 제약에 걸려도 409와 field를 준다."""
    assert _signup(client).status_code == 201
    monkeypatch.setattr(members_repository, "login_id_exists", lambda *a, **k: False)
    monkeypatch.setattr(members_repository, "email_hash_exists", lambda *a, **k: False)

    response = _signup(client, **overrides)

    assert response.status_code == 409
    assert response.json()["field"] == field
    assert _member_count(db_session) == 1
    # 롤백 뒤에도 세션을 계속 쓸 수 있다(다음 가입 성공).
    assert _signup(client, login_id="carol01", email="carol@example.com").status_code == 201
