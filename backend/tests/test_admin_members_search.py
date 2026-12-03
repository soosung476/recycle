"""회원 검색(스토리 ④ AC-1): 아이디·표시 이름 부분 일치, 역할·상태 필터, 페이지, 삭제 제외, 가림."""

from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.kst import now_kst
from app.members.constants import RoleCode
from tests.admin_member_support import search, set_member, soft_deleted, target
from tests.auth_support import KST_DATETIME, Tokens
from tests.permission_support import login_as

ITEM_KEYS = {
    "id",
    "login_id",
    "display_name",
    "email",
    "phone",
    "role",
    "status",
    "registered_via",
    "created_at",
    "manageable",
}


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None) -> Tokens:
    """최고관리자 `root01`로 로그인하고 검색 대상 회원을 만든다(만든 순서 = 가입일 오래된 순)."""
    tokens = login_as(client, db_session, RoleCode.SUPER_ADMIN)
    target(
        db_session,
        "alice01",
        display_name="Alice Kim",
        email="alice@example.com",
        phone="01012345678",
    )
    target(db_session, "bob_02", display_name="밥 앨리스", email="bob@example.com")
    target(db_session, "carol03", display_name="Carol", email="a@x.io", phone="0212345678")
    target(db_session, "midboss", RoleCode.MIDDLE_ADMIN, display_name="ALICE Mid")
    target(db_session, "gone001", display_name="Alice Gone", email="gone@example.com")
    set_member(db_session, "carol03", is_active=False)
    soft_deleted(db_session, "gone001", now_kst())
    return tokens


def _login_ids(response: Any) -> list[str]:
    assert response.status_code == 200, response.text
    return [item["login_id"] for item in response.json()["items"]]


def _by_login_id(response: Any) -> dict[str, dict[str, Any]]:
    return {item["login_id"]: item for item in response.json()["items"]}


def test_keyword_matches_login_id_or_display_name_ignoring_case(
    client: TestClient, root: Tokens
) -> None:
    # 아이디 alice01, 표시 이름 ALICE Mid·Alice Kim(대소문자 무시). 삭제된 gone001은 제외
    assert _login_ids(search(client, root, keyword="aLiCe")) == ["midboss", "alice01"]
    # 표시 이름의 한글 부분 일치
    assert _login_ids(search(client, root, keyword="앨리스")) == ["bob_02"]
    # 아이디 부분 일치, 앞뒤 공백은 지운다
    assert _login_ids(search(client, root, keyword="  OOT0  ")) == ["root01"]


def test_like_wildcards_in_keyword_are_literal(client: TestClient, root: Tokens) -> None:
    # `_`가 와일드카드였다면 alice01("e0")·carol03("l0")·root01("t0")도 맞는다
    assert _login_ids(search(client, root, keyword="_0")) == ["bob_02"]
    assert _login_ids(search(client, root, keyword="%")) == []


def test_blank_keyword_is_no_condition(client: TestClient, root: Tokens) -> None:
    everyone = _login_ids(search(client, root))

    assert _login_ids(search(client, root, keyword="   ")) == everyone
    assert everyone == ["midboss", "carol03", "bob_02", "alice01", "root01"]  # 가입일 최신순


def test_role_and_status_filters_apply_together_with_keyword(
    client: TestClient, root: Tokens
) -> None:
    assert _login_ids(search(client, root, role="mid_admin")) == ["midboss"]
    assert _login_ids(search(client, root, keyword="alice", role="user")) == ["alice01"]
    assert _login_ids(search(client, root, keyword="alice", role="admin")) == []
    assert _login_ids(search(client, root, status="inactive")) == ["carol03"]
    assert _login_ids(search(client, root, status="active", role="user")) == ["bob_02", "alice01"]
    assert _login_ids(search(client, root, keyword="carol", status="active")) == []


def test_page_size_and_total(client: TestClient, root: Tokens) -> None:
    first = search(client, root, page=1, size=2)
    second = search(client, root, page=2, size=2)
    last = search(client, root, page=3, size=2)
    beyond = search(client, root, page=4, size=2)

    assert {k: v for k, v in first.json().items() if k != "items"} == {
        "total": 5,
        "page": 1,
        "size": 2,
    }
    assert _login_ids(first) == ["midboss", "carol03"]
    assert _login_ids(second) == ["bob_02", "alice01"]
    assert _login_ids(last) == ["root01"]
    assert beyond.json() == {"items": [], "total": 5, "page": 4, "size": 2}
    filtered = search(client, root, role="user", size=1)
    assert (filtered.json()["total"], len(filtered.json()["items"])) == (3, 1)


def test_deleted_members_are_never_listed(client: TestClient, root: Tokens) -> None:
    for body in ({}, {"keyword": "gone"}, {"status": "active"}, {"role": "user"}):
        response = search(client, root, **body)
        assert "gone001" not in _login_ids(response), body
        assert "gone@example.com" not in response.text


def test_items_mask_email_and_phone(client: TestClient, root: Tokens) -> None:
    response = search(client, root)
    items = _by_login_id(response)

    alice, carol, bob = items["alice01"], items["carol03"], items["bob_02"]
    assert set(alice) == ITEM_KEYS
    assert (alice["email"], alice["phone"]) == ("al***@example.com", "010****5678")
    assert (carol["email"], carol["phone"]) == ("a***@x.io", "021***5678")
    assert (bob["email"], bob["phone"]) == ("bo***@example.com", None)
    for full in ("alice@example.com", "01012345678", "a@x.io", "0212345678", "bob@example.com"):
        assert full not in response.text
    assert KST_DATETIME.fullmatch(alice["created_at"])
    assert (alice["role"], alice["status"], alice["registered_via"]) == ("user", "active", "self")
    assert (carol["status"], items["midboss"]["role"]) == ("inactive", "mid_admin")


def test_manageable_reflects_requester_role(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    items = _by_login_id(search(client, root))

    assert items["alice01"]["manageable"] is True
    assert items["midboss"]["manageable"] is True
    assert items["root01"]["manageable"] is False  # 본인(최고관리자)

    mid = login_as(client, db_session, RoleCode.MIDDLE_ADMIN)
    seen_by_mid = _by_login_id(search(client, mid))
    assert seen_by_mid["alice01"]["manageable"] is True
    assert seen_by_mid["midboss"]["manageable"] is False  # 동급
    assert seen_by_mid["mid01"]["manageable"] is False  # 본인
    assert seen_by_mid["root01"]["manageable"] is False  # 상위


@pytest.mark.parametrize(
    ("body", "field"),
    [
        ({"role": "boss"}, "role"),
        ({"status": "deleted"}, "status"),
        ({"keyword": "x" * 101}, "keyword"),
        ({"size": 101}, "size"),
        ({"page": 0}, "page"),
        ({"unknown": 1}, "unknown"),
    ],
)
def test_invalid_search_body_is_400_with_field(
    client: TestClient, root: Tokens, body: dict[str, Any], field: str
) -> None:
    response = search(client, root, **body)

    assert response.status_code == 400
    assert response.json()["field"] == field
