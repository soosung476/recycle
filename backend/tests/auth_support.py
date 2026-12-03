"""인증 테스트 공통 도구: 가짜 시계, 회원 생성, 로그인, 쿠키 해석·전송."""

import re
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

import httpx
import jwt
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.members import service as members_service
from app.members.constants import MemberAction, RegistrationSource, RoleCode
from app.members.models import Member

PASSWORD = "correct horse battery"
ALLOWED_ORIGIN = "http://localhost:5173"
CLIENT_IP = "203.0.113.7"


class FakeClock:
    def __init__(self, now: datetime) -> None:
        self.now = now

    def __call__(self) -> datetime:
        return self.now

    def advance(self, **delta: float) -> None:
        self.now += timedelta(**delta)


@dataclass(frozen=True)
class SetCookie:
    name: str
    value: str
    attrs: dict[str, str]  # 속성 이름은 소문자, 값 없는 속성(HttpOnly)은 ""
    raw: str


def set_cookies(response: httpx.Response) -> dict[str, SetCookie]:
    result: dict[str, SetCookie] = {}
    for header in response.headers.get_list("set-cookie"):
        first, *rest = header.split(";")
        name, _, value = first.strip().partition("=")
        attrs: dict[str, str] = {}
        for item in rest:
            key, _, attr_value = item.strip().partition("=")
            attrs[key.lower()] = attr_value
        result[name] = SetCookie(name=name, value=value, attrs=attrs, raw=header)
    return result


@dataclass(frozen=True)
class Tokens:
    access: str
    refresh: str

    def cookies(self, *, access: bool = True, refresh: bool = True) -> dict[str, str]:
        values: dict[str, str] = {}
        if access:
            values["access_token"] = self.access
        if refresh:
            values["refresh_token"] = self.refresh
        return values


def send(
    client: TestClient,
    method: str,
    url: str,
    *,
    cookies: dict[str, str] | None = None,
    **kwargs: Any,
) -> httpx.Response:
    """정한 쿠키만 `Cookie` 헤더로 보내고, 응답이 쿠키 저장소에 넣은 쿠키는 비운다.

    여러 기기(묶음)를 한 클라이언트로 흉내 내므로 저장소에 남은 쿠키가 섞이지 않게 한다.
    """
    headers = dict(kwargs.pop("headers", {}) or {})
    if cookies:
        headers["Cookie"] = "; ".join(f"{name}={value}" for name, value in cookies.items())
    client.cookies.clear()
    try:
        return client.request(method, url, headers=headers, **kwargs)
    finally:
        client.cookies.clear()


def tokens_from(response: httpx.Response) -> Tokens:
    cookies = set_cookies(response)
    return Tokens(access=cookies["access_token"].value, refresh=cookies["refresh_token"].value)


USER_LOGIN = "/api/v1/auth/login"
ADMIN_LOGIN = "/api/v1/admin/auth/login"
INVALID_CREDENTIALS = {
    "code": "INVALID_CREDENTIALS",
    "message": "아이디 또는 비밀번호가 올바르지 않습니다.",
}
KST_DATETIME = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}")


def login_response(
    client: TestClient, login_id: str, password: str = PASSWORD, *, admin: bool = False
) -> httpx.Response:
    path = ADMIN_LOGIN if admin else USER_LOGIN
    return send(client, "POST", path, json={"login_id": login_id, "password": password})


def login(
    client: TestClient, login_id: str, password: str = PASSWORD, *, admin: bool = False
) -> Tokens:
    response = login_response(client, login_id, password, admin=admin)
    assert response.status_code == 200, response.text
    return tokens_from(response)


def access_exp(access_token: str) -> int:
    """액세스 토큰 JWT의 `exp`(서명 확인, 만료는 보지 않음)."""
    claims = jwt.decode(
        access_token,
        get_settings().jwt_secret_key.get_secret_value(),
        algorithms=["HS256"],
        options={"verify_exp": False, "verify_iat": False},
    )
    return int(claims["exp"])


def kst_text_of_exp(access_token: str) -> str:
    """JWT `exp`를 KST `YYYY-MM-DD HH:mm:ss`로 바꾼 값(응답 `access_expires_at`과 비교용).

    앱 코드와 독립적으로 Unix 기준 시각 + 9시간으로 계산한다.
    """
    kst = datetime(1970, 1, 1) + timedelta(seconds=access_exp(access_token), hours=9)
    return kst.strftime("%Y-%m-%d %H:%M:%S")


def make_member(
    db: Session,
    login_id: str = "alice01",
    *,
    password: str = PASSWORD,
    email: str | None = None,
    phone: str | None = None,
    display_name: str = "앨리스",
    role: RoleCode = RoleCode.USER,
    must_change_password: bool = False,
) -> Member:
    """테스트 회원을 만든다(`roles` 픽스처 필요). 값은 이미 정규화된 형태로 넘긴다."""
    member = members_service.create_member(
        db,
        members_service.NewMember(
            login_id=login_id,
            display_name=display_name,
            email=email or f"{login_id}@example.com",
            phone=phone,
            password=password,
        ),
        role_code=role,
        source=RegistrationSource.SELF if role is RoleCode.USER else RegistrationSource.ADMIN,
        action=MemberAction.SIGNUP,
        self_actor=True,
        must_change_password=must_change_password,
    )
    db.commit()
    return member


def reload_member(db: Session, login_id: str) -> Member:
    member = db.scalar(
        select(Member).where(Member.login_id == login_id).execution_options(populate_existing=True)
    )
    assert member is not None
    return member


def signup_body(**overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "login_id": "alice01",
        "display_name": "앨리스",
        "email": "alice@example.com",
        "phone": "010-1234-5678",
        "password": PASSWORD,
        "password_confirm": PASSWORD,
    }
    body.update(overrides)
    return body
