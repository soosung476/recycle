"""`.env.example`의 <...> 자리표시자를 무작위 값으로 채워 `backend/.env`를 만든다.

- DB 비밀번호와 JWT·개인정보 암호화·이메일 HMAC 키를 새로 만든다.
- 이미 `.env`가 있으면 건드리지 않는다(`--force`로만 덮어씀). 비밀값은 화면에 출력하지 않는다.
- 만든 `.env`는 소유자만 읽을 수 있게(0600) 둔다.

사용(backend/에서):
    uv run python scripts/init_env.py [--force]
"""

import argparse
import base64
import os
import re
import secrets
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
EXAMPLE_FILE = BACKEND_DIR / ".env.example"
ENV_FILE = BACKEND_DIR / ".env"
PLACEHOLDER = re.compile(r"<([A-Z_]+)>")


def generate_secrets() -> dict[str, str]:
    """자리표시자 이름 -> 무작위 값.

    DB 비밀번호는 URL·SQL에 그대로 넣을 수 있는 [A-Za-z0-9_-]만 쓴다.
    """
    return {
        "DB_PASSWORD": secrets.token_urlsafe(24),
        "JWT_SECRET_KEY": secrets.token_urlsafe(48),
        # Fernet 키 형식(URL-safe base64로 인코딩한 32바이트)
        "PII_ENCRYPTION_KEY": base64.urlsafe_b64encode(secrets.token_bytes(32)).decode(),
        "EMAIL_HMAC_KEY": secrets.token_urlsafe(48),
    }


def render_env(template: str, values: dict[str, str]) -> str:
    def replace(match: re.Match[str]) -> str:
        name = match.group(1)
        if name not in values:
            raise KeyError(f"알 수 없는 자리표시자: <{name}>")
        return values[name]

    return PLACEHOLDER.sub(replace, template)


def write_env(env_file: Path, template: str, *, force: bool = False) -> bool:
    """`.env`를 만들었으면 True, 이미 있어 그대로 두었으면 False."""
    if env_file.exists() and not force:
        return False
    content = render_env(template, generate_secrets())
    fd = os.open(env_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(content)
    env_file.chmod(0o600)
    return True


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--force", action="store_true", help="기존 .env를 새 값으로 덮어쓴다")
    args = parser.parse_args(argv)

    created = write_env(ENV_FILE, EXAMPLE_FILE.read_text(encoding="utf-8"), force=args.force)
    if created:
        print(f"{ENV_FILE} 를 만들었습니다(비밀값은 출력하지 않음).")
        print("다음: uv run python scripts/setup_local_db.py 로 DB와 앱 계정을 만드세요.")
    else:
        print(f"{ENV_FILE} 가 이미 있어 그대로 둡니다(새로 만들려면 --force).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
