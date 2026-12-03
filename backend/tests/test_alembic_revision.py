"""새 Alembic 리비전 파일이 그대로 `ruff check`·`ruff format --check`를 통과하는지 확인한다.

리비전 템플릿은 `sa`·`op`를 늘 import하므로, 빈 리비전은 쓰지 않는 import(F401)가 남는다.
`alembic.ini`의 post_write_hooks(`ruff check --fix` -> `ruff format`)가 이를 고쳐야 한다.
실제 versions 폴더를 건드리지 않게 임시 폴더에 Alembic 설정을 복사해 리비전을 만든다.
"""

import shutil
import subprocess
import sys
from pathlib import Path

from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory

from app.core.config import BACKEND_DIR


def _ruff(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", "ruff", *args],
        cwd=BACKEND_DIR,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )


def test_new_revision_passes_ruff_check_and_format(tmp_path: Path) -> None:
    shutil.copy(BACKEND_DIR / "alembic.ini", tmp_path / "alembic.ini")
    shutil.copytree(
        BACKEND_DIR / "alembic",
        tmp_path / "alembic",
        ignore=shutil.ignore_patterns("__pycache__"),
    )
    config = Config(str(tmp_path / "alembic.ini"))
    head = ScriptDirectory.from_config(config).get_current_head()

    command.revision(config, message="probe revision", rev_id="0999")

    [revision] = (tmp_path / "alembic" / "versions").glob("0999_*.py")
    source = revision.read_text(encoding="utf-8")
    assert f'down_revision: str | Sequence[str] | None = "{head}"' in source
    assert "import sqlalchemy as sa" not in source  # 쓰지 않는 import는 훅이 지운다

    project_config = str(BACKEND_DIR / "pyproject.toml")
    check = _ruff("check", "--no-cache", "--config", project_config, str(revision))
    fmt = _ruff("format", "--check", "--no-cache", "--config", project_config, str(revision))
    assert check.returncode == 0, check.stdout + check.stderr
    assert fmt.returncode == 0, fmt.stdout + fmt.stderr
