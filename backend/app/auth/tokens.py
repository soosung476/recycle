"""액세스 토큰(JWT HS256)과 리프레시 토큰(무작위 불투명 값).

- 액세스 토큰 클레임: `sub`=회원 ID, `sid`=토큰 묶음 ID, `iat`, `exp`, `typ`="access".
  `exp`는 min(발급 + 8시간, 묶음 만료)이다.
- 만료 검사는 PyJWT의 실제 시계 대신 주입한 시계(`now`)로 한다(테스트에서 시각을 옮길 수 있게).
  서명·알고리즘·필수 클레임은 PyJWT가 검사한다.
- 리프레시 토큰은 DB에 SHA-256 해시만 저장한다.
"""

import hashlib
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta

import jwt

from app.core.config import get_settings
from app.core.kst import KST

ALGORITHM = "HS256"
ACCESS_TOKEN_TYPE = "access"
ACCESS_TOKEN_LIFETIME = timedelta(hours=8)
FAMILY_LIFETIME = timedelta(hours=24)
ACCESS_TOKEN_MAX_AGE = int(ACCESS_TOKEN_LIFETIME.total_seconds())  # 28800
FAMILY_MAX_AGE = int(FAMILY_LIFETIME.total_seconds())  # 86400


class InvalidAccessTokenError(Exception):
    """서명·형식·만료 검사 실패(원인은 응답에 싣지 않는다)."""


@dataclass(frozen=True)
class AccessClaims:
    member_id: uuid.UUID
    family_id: uuid.UUID
    expires_at: int  # Unix 초


def kst_epoch(value: datetime) -> int:
    """KST naive 시각 -> Unix 초."""
    return int(value.replace(tzinfo=KST).timestamp())


def kst_from_epoch(seconds: int) -> datetime:
    """Unix 초 -> KST naive 시각(`kst_epoch`의 역). 응답의 `access_expires_at`에 쓴다."""
    return datetime.fromtimestamp(seconds, KST).replace(tzinfo=None)


def access_token_expiry(issued_at: datetime, family_expires_at: datetime) -> datetime:
    return min(issued_at + ACCESS_TOKEN_LIFETIME, family_expires_at)


def create_access_token(
    member_id: uuid.UUID, family_id: uuid.UUID, *, issued_at: datetime, expires_at: datetime
) -> str:
    payload = {
        "sub": str(member_id),
        "sid": str(family_id),
        "typ": ACCESS_TOKEN_TYPE,
        "iat": kst_epoch(issued_at),
        "exp": kst_epoch(expires_at),
    }
    return jwt.encode(payload, _secret(), algorithm=ALGORITHM)


def decode_access_token(token: str, *, now: datetime | None) -> AccessClaims:
    """서명을 검사하고 클레임을 읽는다. `now`가 None이면 만료를 보지 않는다(로그아웃용)."""
    try:
        payload = jwt.decode(
            token,
            _secret(),
            algorithms=[ALGORITHM],
            options={
                "require": ["sub", "sid", "exp", "iat"],
                "verify_exp": False,
                "verify_iat": False,
                "verify_nbf": False,
            },
        )
        if payload.get("typ") != ACCESS_TOKEN_TYPE:
            raise InvalidAccessTokenError
        claims = AccessClaims(
            member_id=uuid.UUID(str(payload["sub"])),
            family_id=uuid.UUID(str(payload["sid"])),
            expires_at=int(payload["exp"]),
        )
    except (jwt.PyJWTError, ValueError, TypeError) as exc:
        raise InvalidAccessTokenError from exc
    if now is not None and claims.expires_at <= kst_epoch(now):
        raise InvalidAccessTokenError
    return claims


def new_refresh_token() -> str:
    return secrets.token_urlsafe(32)


def hash_refresh_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _secret() -> str:
    return get_settings().jwt_secret_key.get_secret_value()
