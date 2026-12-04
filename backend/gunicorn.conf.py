"""gunicorn 설정. `backend/`에서 gunicorn을 실행하면 gunicorn이 이 파일을 자동으로 읽는다.

    uv run gunicorn main:app -k uvicorn_worker.UvicornWorker -w 2 -b localhost:8000

- 로그(D8): gunicorn 마스터의 로그(기동, 수신 주소, 워커 시작·종료·타임아웃)도 콘솔이 아니라
  앱과 같은 로그 파일(`LOG_FILE`)에 같은 형식으로 남긴다(요청 밖이므로 추적 ID는 `-`).
- 마스터는 비밀값 없이 로그 설정만 읽는다. 비밀값이 잘못돼 워커가 뜨지 못하면 그 원인도
  이 파일에 남는다.
- 실행 명령의 인자(-k, -w, -b 등)가 이 파일보다 우선한다.
"""

from app.core.config import LogSettings
from app.core.log import gunicorn_logconfig_dict

_log_settings = LogSettings()

logconfig_dict = gunicorn_logconfig_dict(_log_settings.log_file, _log_settings.log_level)
