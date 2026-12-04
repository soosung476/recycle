"""비밀번호 해시와 개인정보 암호화(O1).

- 비밀번호: `pwdlib[argon2]`의 Argon2id 해시만 저장한다(`$argon2id$...`). 평문·해시는 응답·로그에
  넣지 않는다.
- 이메일·휴대전화: `PII_ENCRYPTION_KEY`(Fernet)로 암호화해 저장한다.
- 이메일 중복: 정규화(앞뒤 공백 제거·소문자)한 이메일의 HMAC-SHA256(`EMAIL_HMAC_KEY`) 16진 값을
  고유 제약 열에 저장해 막는다. 정규화는 `app.members.validation.normalize_email`이 한다.
- 클라이언트 IP: 평문을 저장하지 않고 같은 키의 HMAC-SHA256(용도 구분 접두어 `client-ip:`)만
  저장한다(결과 업로드 요청 횟수 제한).
"""

import hashlib
import hmac
import secrets
from functools import lru_cache

from cryptography.fernet import Fernet, InvalidToken
from pwdlib import PasswordHash
from pwdlib.hashers.argon2 import Argon2Hasher

from app.core.config import get_settings

_password_hash = PasswordHash((Argon2Hasher(),))


def hash_password(password: str) -> str:
    return _password_hash.hash(password)


def verify_password(password: str, password_hash: str) -> tuple[bool, str | None]:
    """(일치 여부, 다시 저장할 새 해시). 해시 매개변수가 바뀌었으면 새 해시를 함께 준다."""
    return _password_hash.verify_and_update(password, password_hash)


@lru_cache
def _dummy_password_hash() -> str:
    return hash_password(secrets.token_urlsafe(24))


def burn_password_check(password: str) -> None:
    """없는 아이디·잠긴 계정에도 해시 검사를 한 번 해, 응답 시간으로 계정 상태를 드러내지 않는다."""
    _password_hash.verify(password, _dummy_password_hash())


def _fernet() -> Fernet:
    return Fernet(get_settings().pii_encryption_key.get_secret_value())


def encrypt_pii(value: str) -> str:
    return _fernet().encrypt(value.encode("utf-8")).decode("ascii")


class PIIDecryptionError(RuntimeError):
    """키가 바뀌었거나 값이 손상돼 복호화할 수 없음(값은 싣지 않는다)."""


def decrypt_pii(token: str) -> str:
    try:
        return _fernet().decrypt(token.encode("ascii")).decode("utf-8")
    except InvalidToken:
        raise PIIDecryptionError("개인정보를 복호화할 수 없습니다(키 확인 필요).") from None


def email_hmac(normalized_email: str) -> str:
    key = get_settings().email_hmac_key.get_secret_value().encode("utf-8")
    return hmac.new(key, normalized_email.encode("utf-8"), hashlib.sha256).hexdigest()


_CLIENT_IP_PREFIX = b"client-ip:"


def client_ip_hmac(ip_address: str) -> str:
    """IP 주소의 HMAC-SHA256 16진 값. 이메일 해시와 섞이지 않게 접두어를 붙인다."""
    key = get_settings().email_hmac_key.get_secret_value().encode("utf-8")
    message = _CLIENT_IP_PREFIX + ip_address.encode("utf-8")
    return hmac.new(key, message, hashlib.sha256).hexdigest()
