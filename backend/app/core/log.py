"""파일 로그(D8·O4·D12).

- 로그는 파일에만 쓴다(`LOG_FILE`). uvicorn·gunicorn 로거의 콘솔 처리기를 떼고 루트로 모은다.
- 각 줄: `<KST 시각> <수준> [<추적 ID>] <로거>: <메시지>`.
  여러 줄(예외 추적)도 줄마다 같은 머리를 붙인다.
- 추적 ID는 요청마다 `RequestContextMiddleware`가 만들어 `trace_id_var`에 넣는다(요청 밖은 `-`).
- 이메일·휴대전화 번호·IP 주소(IPv4·IPv6)는 기록 전에 가린다(`PIIMaskingFilter`).
  로그 호출의 형식 문자열과 인자가 맞지 않아도 예외를 호출한 쪽으로 올리지 않고, 가린 원문과
  인자를 그대로 남긴다.
- gunicorn 마스터 프로세스의 로그는 `gunicorn.conf.py`가 같은 파일·형식으로 보낸다.
"""

import ipaddress
import logging
import re
import uuid
from contextvars import ContextVar
from datetime import datetime
from logging.handlers import WatchedFileHandler
from pathlib import Path
from typing import Any

from app.core.kst import KST

trace_id_var: ContextVar[str] = ContextVar("trace_id", default="-")

HANDLER_NAME = "recycle-file"
LOG_FORMAT = "%(asctime)s %(levelname)s [%(trace_id)s] %(name)s: %(message)s"
# 프레임워크 로거: 자체 콘솔 처리기를 떼고 루트(파일)로 보낸다.
FRAMEWORK_LOGGERS = ("uvicorn", "uvicorn.error", "uvicorn.access", "gunicorn", "gunicorn.error")
# 접근 로그는 미들웨어가 추적 ID와 함께 남기므로 uvicorn 접근 로그(클라이언트 IP 포함)는 끈다.
QUIET_LOGGERS = ("uvicorn.access", "gunicorn.access")

_EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}")
_PHONE = re.compile(
    r"(?<![0-9])(?:\+82[-.\s]?1[016789]|01[016789])[-.\s]?[0-9]{3,4}[-.\s]?[0-9]{4}(?![0-9])"
)
_OCTET = r"(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])"
_IPV4 = re.compile(rf"(?<![0-9.]){_OCTET}(?:\.{_OCTET}){{3}}(?![0-9]|\.[0-9])")
# IPv6 후보: 콜론이 두 개 이상인 16진수·콜론·점 묶음(+ 선택 영역 ID `%lo0`). 후보는
# `ipaddress`로 실제 주소인지 확인한 뒤에만 가리므로 `00:00:00` 같은 시각은 그대로 둔다.
_IPV6_CANDIDATE = re.compile(
    r"(?<![0-9A-Za-z:])(?=[0-9A-Fa-f.]*:[0-9A-Fa-f.]*:)[0-9A-Fa-f:.]+(?:%[0-9A-Za-z_.-]+)?"
)

EMAIL_MASK = "[EMAIL]"
PHONE_MASK = "[PHONE]"
IP_MASK = "[IP]"


def new_trace_id() -> str:
    return uuid.uuid4().hex


def _is_ipv6(token: str) -> bool:
    try:
        ipaddress.IPv6Address(token)
    except ValueError:
        return False
    return True


def _mask_ipv6(match: re.Match[str]) -> str:
    token = match.group(0)
    # 문장 끝의 `.`·`:`(예: "from ::1.")는 주소가 아니므로 떼어 보고 남겨 둔다.
    for candidate in (token, token.rstrip(".:")):
        if candidate and _is_ipv6(candidate):
            return IP_MASK + token[len(candidate) :]
    return token


def mask_pii(text: str) -> str:
    """이메일 -> 휴대전화 -> IPv6 -> IPv4 순서로 가린다."""
    text = _EMAIL.sub(EMAIL_MASK, text)
    text = _PHONE.sub(PHONE_MASK, text)
    text = _IPV6_CANDIDATE.sub(_mask_ipv6, text)
    return _IPV4.sub(IP_MASK, text)


class TraceIdFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        record.trace_id = trace_id_var.get()
        return True


class PIIMaskingFilter(logging.Filter):
    """메시지·예외 추적·스택 정보에서 개인정보를 가린다."""

    _exception_formatter = logging.Formatter()

    def filter(self, record: logging.LogRecord) -> bool:
        # 처리기 필터는 표준 로깅의 handleError 보호 밖에서 돈다. 형식 문자열과 인자가 맞지 않아
        # 예외가 나면 호출한 쪽(요청 처리·except 블록)으로 올라가므로, 여기서 잡아 원문을 남긴다.
        try:
            message = record.getMessage()
        except Exception:
            message = f"{record.msg} [로그 인자 불일치: {record.args!r}]"
        record.msg = mask_pii(message)
        record.args = None
        if record.exc_info and not record.exc_text:
            record.exc_text = self._exception_formatter.formatException(record.exc_info)
        if record.exc_text:
            record.exc_text = mask_pii(record.exc_text)
        if record.stack_info:
            record.stack_info = mask_pii(record.stack_info)
        return True


class KSTFormatter(logging.Formatter):
    """시각을 KST(`YYYY-MM-DD HH:mm:ss.SSS+09:00`)로 쓰고, 여러 줄 메시지는 줄마다 머리를 붙인다."""

    def formatTime(self, record: logging.LogRecord, datefmt: str | None = None) -> str:
        moment = datetime.fromtimestamp(record.created, KST)
        return f"{moment:%Y-%m-%d %H:%M:%S}.{int(record.msecs):03d}+09:00"

    def format(self, record: logging.LogRecord) -> str:
        text = super().format(record)
        lines = text.splitlines()
        if len(lines) <= 1:
            return text
        head = f"{self.formatTime(record)} {record.levelname} [{getattr(record, 'trace_id', '-')}]"
        return "\n".join([lines[0], *(f"{head} | {line}" for line in lines[1:])])


def build_file_handler(log_file: Path) -> logging.Handler:
    log_file.parent.mkdir(parents=True, exist_ok=True)
    handler = WatchedFileHandler(log_file, encoding="utf-8")
    handler.set_name(HANDLER_NAME)
    handler.addFilter(TraceIdFilter())
    handler.addFilter(PIIMaskingFilter())
    handler.setFormatter(KSTFormatter(LOG_FORMAT))
    return handler


def setup_logging(log_file: Path, level: str = "INFO") -> None:
    """루트 로거에 파일 처리기 하나만 단다. 여러 번 불러도 처리기는 하나로 유지된다."""
    root = logging.getLogger()
    for handler in list(root.handlers):
        if handler.get_name() == HANDLER_NAME:
            root.removeHandler(handler)
            handler.close()
    root.addHandler(build_file_handler(log_file))
    root.setLevel(level.upper())

    for name in FRAMEWORK_LOGGERS:
        framework_logger = logging.getLogger(name)
        for handler in list(framework_logger.handlers):
            framework_logger.removeHandler(handler)
        framework_logger.propagate = True
    for name in QUIET_LOGGERS:
        logging.getLogger(name).setLevel(logging.WARNING)


def gunicorn_logconfig_dict(log_file: Path, level: str = "INFO") -> dict[str, Any]:
    """gunicorn 마스터용 `logconfig_dict`(gunicorn.conf.py에서 쓴다).

    마스터의 기동·주소·워커 관리·타임아웃 로그를 콘솔 대신 앱과 같은 파일·형식으로 보낸다.
    처리기는 루트에만 달고 이름을 `HANDLER_NAME`으로 두므로, 워커가 앱을 불러 `setup_logging`을
    실행하면 물려받은 처리기를 닫고 새 처리기 하나로 바꾼다(줄이 두 번 찍히지 않음).
    gunicorn은 이 dict를 자체 기본값에 최상위 키 단위로 덮어쓰므로 콘솔 처리기 키도 모두 바꾼다.
    """
    level = level.upper()
    return {
        "version": 1,
        "disable_existing_loggers": False,
        "formatters": {},
        "handlers": {HANDLER_NAME: {"()": build_file_handler, "log_file": log_file}},
        "root": {"level": level, "handlers": [HANDLER_NAME]},
        "loggers": {
            "gunicorn.error": {"level": level, "handlers": [], "propagate": True},
            "gunicorn.access": {"level": "WARNING", "handlers": [], "propagate": True},
        },
    }
