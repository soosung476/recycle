import logging
import re
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.core.log import (
    FRAMEWORK_LOGGERS,
    HANDLER_NAME,
    LOG_FORMAT,
    KSTFormatter,
    mask_pii,
    setup_logging,
    trace_id_var,
)

LINE_HEAD = re.compile(
    r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}\+09:00 [A-Z]+ \[(?P<trace>[^\]]+)\] "
)
PII = [
    "hong.gildong@example.com",
    "010-1234-5678",
    "01098765432",
    "+82-10-2222-3333",
    "192.168.0.15",
]


def _flush() -> None:
    for handler in logging.getLogger().handlers:
        handler.flush()


@pytest.fixture
def log_file(tmp_path: Path) -> Iterator[Path]:
    path = tmp_path / "logs" / "app.log"
    setup_logging(path)
    yield path
    setup_logging(get_settings().log_file)  # 다른 테스트용 원래 경로로 되돌림


@pytest.mark.parametrize(
    ("raw", "masked"),
    [
        ("mail hong.gildong@example.com now", "mail [EMAIL] now"),
        ("mail A.B+tag@sub.example.co.kr", "mail [EMAIL]"),
        ("tel 010-1234-5678.", "tel [PHONE]."),
        ("tel 01098765432", "tel [PHONE]"),
        ("tel 011 234 5678", "tel [PHONE]"),
        ("tel +82-10-2222-3333", "tel [PHONE]"),
        ("from 192.168.0.15:8000", "from [IP]:8000"),
        ("from 127.0.0.1.", "from [IP]."),
        ("from 2001:db8::1 now", "from [IP] now"),
        ("from fe80::1%lo0, next", "from [IP], next"),
        ("from ::1.", "from [IP]."),
        ("peer [2001:db8:85a3::8a2e:370:7334]:443", "peer [[IP]]:443"),
        ("mapped ::ffff:192.168.0.15", "mapped [IP]"),
        ("full 2001:0db8:0000:0000:0000:ff00:0042:8329", "full [IP]"),
    ],
)
def test_mask_pii(raw: str, masked: str) -> None:
    assert mask_pii(raw) == masked


@pytest.mark.parametrize(
    "safe",
    [
        "2026-11-28 00:00:00 fill_pct=85.5 bins=120",
        "bin_id 000123 zone A-01",
        "version 1.2.3",
        "999.1.1.1 is not an IP",
        "at 12:30:45 and 23:59:59.123",
        "mac aa:bb:cc:dd:ee:ff",
        "std::vector and http://localhost:8000/api/v1/health",
    ],
)
def test_mask_pii_keeps_non_personal_text(safe: str) -> None:
    assert mask_pii(safe) == safe


def test_file_log_masks_pii_and_puts_trace_id_on_every_line(log_file: Path) -> None:
    logger = logging.getLogger("app.test")
    token = trace_id_var.set("trace-abc123")
    try:
        logger.info("가입 요청 email=%s phone=%s", PII[0], PII[1])
        logger.warning("문자 %s, %s / 접속 %s", PII[2], PII[3], PII[4])
        try:
            raise ValueError(f"중복 이메일 {PII[0]} from {PII[4]}")
        except ValueError:
            logger.exception("실패\n두 번째 줄 %s", PII[1])
    finally:
        trace_id_var.reset(token)
    logger.info("요청 밖 기록")
    _flush()

    content = log_file.read_text(encoding="utf-8")
    lines = content.splitlines()
    for value in PII:
        assert value not in content
    assert "[EMAIL]" in content and "[PHONE]" in content and "[IP]" in content
    assert "Traceback" in content  # 예외 추적은 로그에만 남는다
    assert len(lines) > 5
    for line in lines:
        match = LINE_HEAD.match(line)
        assert match, line
    traces = [LINE_HEAD.match(line)["trace"] for line in lines]
    assert traces[-1] == "-"
    assert set(traces[:-1]) == {"trace-abc123"}


def test_mismatched_log_arguments_do_not_raise_and_are_masked(log_file: Path) -> None:
    # 회귀: 처리기 필터의 getMessage() 예외가 호출한 쪽으로 올라가 요청이 500이 되던 문제
    logger = logging.getLogger("app.test")

    logger.info("two args %s %s", PII[0])
    logger.info("bad format %d", "not-a-number")
    try:
        raise ValueError("original")
    except ValueError:
        logger.exception("in except %s %s", PII[4])
    _flush()

    content = log_file.read_text(encoding="utf-8")
    assert "two args %s %s [로그 인자 불일치: ('[EMAIL]',)]" in content
    assert "bad format %d [로그 인자 불일치: ('not-a-number',)]" in content
    assert "in except %s %s [로그 인자 불일치: ('[IP]',)]" in content
    assert "ValueError: original" in content
    assert PII[0] not in content and PII[4] not in content
    for line in content.splitlines():
        assert LINE_HEAD.match(line), line


def test_kst_formatter_writes_kst_time() -> None:
    record = logging.LogRecord("x", logging.INFO, __file__, 1, "hello", None, None)
    record.created = 0.0  # 1970-01-01 00:00:00 UTC
    record.msecs = 0.0
    record.trace_id = "t1"

    line = KSTFormatter(LOG_FORMAT).format(record)

    assert line == "1970-01-01 09:00:00.000+09:00 INFO [t1] x: hello"


def test_setup_logging_is_idempotent_and_file_only(log_file: Path) -> None:
    setup_logging(log_file)
    setup_logging(log_file)

    root = logging.getLogger()
    ours = [handler for handler in root.handlers if handler.get_name() == HANDLER_NAME]
    assert len(ours) == 1
    assert isinstance(ours[0], logging.FileHandler)
    for name in FRAMEWORK_LOGGERS:
        assert logging.getLogger(name).handlers == []
        assert logging.getLogger(name).propagate is True


router = APIRouter(prefix="/api/v1/_test")


@router.get("/log")
def write_log() -> dict[str, str]:
    logging.getLogger("app.test").info("요청 처리 user=%s ip=%s", PII[0], PII[4])
    return {"trace_id": trace_id_var.get()}


def test_request_gets_trace_id_header_and_log_lines(app: FastAPI) -> None:
    app.include_router(router)
    with TestClient(app) as client:
        first = client.get("/api/v1/_test/log")
        second = client.get("/api/v1/_test/log")
    _flush()

    trace_id = first.headers["X-Trace-Id"]
    assert re.fullmatch(r"[0-9a-f]{32}", trace_id)
    assert first.json() == {"trace_id": trace_id}  # 라우트 안 로그 문맥과 헤더가 같다
    assert second.headers["X-Trace-Id"] != trace_id  # 요청마다 새로 만든다

    content = Path(get_settings().log_file).read_text(encoding="utf-8")
    request_lines = [line for line in content.splitlines() if f"[{trace_id}]" in line]
    assert any("요청 처리 user=[EMAIL] ip=[IP]" in line for line in request_lines)
    assert any("GET /api/v1/_test/log -> 200" in line for line in request_lines)
    assert PII[0] not in content and PII[4] not in content


def test_health_response_has_trace_id_header(client: TestClient) -> None:
    response = client.get("/api/v1/health")
    assert re.fullmatch(r"[0-9a-f]{32}", response.headers["X-Trace-Id"])
