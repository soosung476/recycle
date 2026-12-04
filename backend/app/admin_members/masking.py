"""회원 목록에서 이메일·휴대전화를 가린다(O2: 목록은 가린 값, 상세에서만 전체 값).

- 이메일: 로컬부 앞 2글자(로컬부가 2자 이하면 1글자)만 남기고 `***`, 도메인은 그대로.
  `alice@example.com` -> `al***@example.com`, `a@x.io` -> `a***@x.io`
- 휴대전화(숫자만 저장): 앞 3자리와 뒤 4자리만 남기고 가운데를 `*`로.
  `01012345678` -> `010****5678`, `0101234567` -> `010***4567`
"""

EMAIL_MASK = "***"
PHONE_MASK_CHAR = "*"
_PHONE_HEAD = 3
_PHONE_TAIL = 4


def mask_email(email: str) -> str:
    local, at, domain = email.rpartition("@")
    if not at:  # 저장 값은 늘 이메일 형식이지만, 형식이 아니면 전체를 가린다
        return EMAIL_MASK
    keep = 2 if len(local) > 2 else 1
    return f"{local[:keep]}{EMAIL_MASK}@{domain}"


def mask_phone(phone: str | None) -> str | None:
    if phone is None:
        return None
    hidden = len(phone) - _PHONE_HEAD - _PHONE_TAIL
    if hidden <= 0:  # 저장 값은 늘 10~11자리지만, 짧으면 전체를 가린다
        return PHONE_MASK_CHAR * len(phone)
    return f"{phone[:_PHONE_HEAD]}{PHONE_MASK_CHAR * hidden}{phone[-_PHONE_TAIL:]}"
