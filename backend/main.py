"""ASGI 진입점(backend/에서 실행).

uv run gunicorn main:app -k uvicorn_worker.UvicornWorker -w 2 -b localhost:8000
uv run uvicorn main:app --host localhost --port 8000   # Windows
"""

from app.factory import create_app

app = create_app()
