"""회원 입력 정규화·검증 규칙(명세 7.1 '회원 가입 입력 항목').

가입, 로그인(아이디 정규화), 내 정보 수정, 최고관리자 생성 명령이 같은 함수를 쓴다. 규칙에 맞지
않으면 화면에 보일 안내를 담은 `ValueError`를 던진다(입력값은 메시지에 넣지 않는다). Pydantic
검증기 안에서 던지면 오류 응답의 `field`가 그 입력란 이름이 된다.
"""

import re
import unicodedata

LOGIN_ID_MIN = 4
LOGIN_ID_MAX = 20
DISPLAY_NAME_MAX = 50
EMAIL_MAX = 254
PASSWORD_MIN = 12
PASSWORD_MAX = 128

# 앞뒤 공백 제거·소문자화한 값이 영문 소문자·숫자·`_`·`-` 4~20자(A18, 2026-12-03 결정). `.`은
# 쓸 수 없고 첫 글자 제한은 없다. ASCII만 허용한다.
_LOGIN_ID = re.compile(rf"[a-z0-9_-]{{{LOGIN_ID_MIN},{LOGIN_ID_MAX}}}")
LOGIN_ID_MESSAGE = (
    f"아이디는 영문·숫자·밑줄(_)·하이픈(-)으로 {LOGIN_ID_MIN}~{LOGIN_ID_MAX}자를 입력해 주세요."
)
# 로컬 부분@도메인(점으로 나눈 레이블, 마지막 레이블은 영문 2자 이상). ASCII만 허용한다.
_EMAIL = re.compile(
    r"[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*"
    r"@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}"
)
_PHONE_SEPARATORS = re.compile(r"[\s-]+")
_PHONE = re.compile(r"[0-9]{10,11}")
# 혼자서는 보이는 글자가 없는 유니코드 범주: 서식(Cf, 영폭 공백 등)·제어(Cc)·결합 표시(Mn·Me,
# 앞 글자에 붙는 악센트 등)
_INVISIBLE_CATEGORIES = frozenset({"Cf", "Cc", "Mn", "Me"})
# 범주는 글자(Lo)·기호(So)지만 빈칸으로 보이는 문자: 한글 채움 문자(초성·중성 채움, 한글 채움,
# 반각 한글 채움)와 점자 빈칸
_BLANK_LOOKING = frozenset({"\u115f", "\u1160", "\u3164", "\uffa0", "\u2800"})


def normalize_login_id(value: str) -> str:
    """앞뒤 공백 제거 후 소문자로 바꾸고 형식을 확인한다."""
    stripped = value.strip()
    # 소문자로 바꾸기 전에 ASCII인지 본다(켈빈 기호 'K'처럼 소문자가 되면 영문이 되는 문자를 막음).
    login_id = stripped.lower()
    if not stripped.isascii() or not _LOGIN_ID.fullmatch(login_id):
        raise ValueError(LOGIN_ID_MESSAGE)
    return login_id


def canonical_login_id(value: str) -> str | None:
    """로그인 입력을 가입과 같은 규칙으로 정규화한다. 가입할 수 없는 형식이면 None.

    로그인 조회를 DB 콜레이션(대소문자뿐 아니라 악센트·전각·무시 문자도 같게 봄)에 맡기지 않고,
    가입 규칙에 맞는 아이디만 그대로 비교하게 한다.
    """
    try:
        return normalize_login_id(value)
    except ValueError:
        return None


def _is_blank_looking(char: str) -> bool:
    return (
        char.isspace()
        or char in _BLANK_LOOKING
        or unicodedata.category(char) in _INVISIBLE_CATEGORIES
    )


def normalize_display_name(value: str) -> str:
    """앞뒤 공백을 지운다. 보이는 글자가 하나도 없으면(공백·영폭 공백 같은 서식·제어 문자·결합
    표시·한글 채움 문자·점자 빈칸뿐이면) 빈 값으로 본다."""
    name = value.strip()
    if all(_is_blank_looking(char) for char in name):
        raise ValueError("표시 이름을 입력하세요.")
    if len(name) > DISPLAY_NAME_MAX:
        raise ValueError(f"표시 이름은 {DISPLAY_NAME_MAX}자 이하로 입력하세요.")
    return name


def normalize_email(value: str) -> str:
    """앞뒤 공백 제거·소문자로 정규화한다. 저장(암호화)과 중복 검사(HMAC) 모두 이 값을 쓴다."""
    stripped = value.strip()
    email = stripped.lower()
    if not email:
        raise ValueError("이메일을 입력하세요.")
    if len(email) > EMAIL_MAX:
        raise ValueError(f"이메일은 {EMAIL_MAX}자 이하로 입력하세요.")
    if not stripped.isascii() or not _EMAIL.fullmatch(email):
        raise ValueError("이메일 형식이 올바르지 않습니다.")
    return email


def normalize_phone(value: str | None) -> str | None:
    """공백·하이픈을 지운 숫자 10~11자리. 빈 값(또는 None)은 None(휴대전화 없음)."""
    if value is None:
        return None
    phone = _PHONE_SEPARATORS.sub("", value)
    if not phone:
        return None
    if not _PHONE.fullmatch(phone):
        raise ValueError("휴대전화 번호는 숫자 10~11자리로 입력하세요(공백·하이픈 제외).")
    return phone


def check_password(value: str) -> str:
    """12~128자. 공백을 지우지 않고 조합 규칙도 두지 않는다."""
    if not PASSWORD_MIN <= len(value) <= PASSWORD_MAX:
        raise ValueError(f"비밀번호는 {PASSWORD_MIN}~{PASSWORD_MAX}자로 입력하세요.")
    return value


def check_password_confirm(password: str, confirm: str) -> None:
    if password != confirm:
        raise ValueError("비밀번호 확인이 일치하지 않습니다.")
