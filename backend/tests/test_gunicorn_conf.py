"""gunicorn 마스터 로그가 콘솔이 아니라 앱 로그 파일에 같은 형식으로 남는지(D8) 확인한다.

gunicorn의 로깅 설정은 프로세스 전역 처리기를 모두 닫고 다시 만들므로, 테스트 프로세스의
로깅을 건드리지 않게 별도 프로세스에서 gunicorn 자체 `Logger`로 `gunicorn.conf.py`를 적용한다.
"""

import os
import re
import subprocess
import sys
from pathlib import Path

from app.core.config import BACKEND_DIR

LINE_HEAD = re.compile(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}\+09:00 [A-Z]+ \[-\] ")

GUNICORN_MASTER = """
import runpy

from gunicorn.config import Config
from gunicorn.glogging import Logger

namespace = runpy.run_path("gunicorn.conf.py")
config = Config()
config.set("logconfig_dict", namespace["logconfig_dict"])
log = Logger(config)
log.info("Listening at: http://127.0.0.1:8000 (%s)", 1234)
log.error("Worker (pid:%s) was sent SIGKILL! peer 10.0.0.7 / fe80::1%%lo0", 99)
"""


def test_gunicorn_master_logs_go_to_app_log_file_only(tmp_path: Path) -> None:
    log_file = tmp_path / "logs" / "app.log"
    # 마스터는 로그 설정만 읽으므로 비밀값 환경 변수가 없어도 된다.
    env = {
        key: value
        for key, value in os.environ.items()
        if not key.endswith(("_KEY", "DATABASE_URL"))
    }
    env.update({"LOG_FILE": str(log_file), "LOG_LEVEL": "INFO"})

    result = subprocess.run(
        [sys.executable, "-c", GUNICORN_MASTER],
        cwd=BACKEND_DIR,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )

    assert result.returncode == 0, result.stderr
    console = result.stdout + result.stderr
    assert "Listening at" not in console and "SIGKILL" not in console

    lines = log_file.read_text(encoding="utf-8").splitlines()
    assert len(lines) == 2
    assert all(LINE_HEAD.match(line) for line in lines), lines
    assert lines[0].endswith("INFO [-] gunicorn.error: Listening at: http://[IP]:8000 (1234)")
    assert lines[1].endswith("gunicorn.error: Worker (pid:99) was sent SIGKILL! peer [IP] / [IP]")
