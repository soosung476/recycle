from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

from app.core.db import get_db


def test_health_runs_select_one_on_db(client: TestClient) -> None:
    response = client.get("/api/v1/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "database": "ok", "db_result": 1}


def test_health_is_registered_only_under_api_v1(client: TestClient) -> None:
    response = client.get("/health")

    assert response.status_code == 404
    assert response.json() == {"code": "NOT_FOUND", "message": "대상을 찾을 수 없습니다."}


class _BrokenSession:
    def execute(self, *args: object, **kwargs: object) -> object:
        raise OperationalError("SELECT 1", {}, Exception("connect to 10.0.0.5 refused"))


def test_health_returns_503_without_sql_when_db_unavailable(app: FastAPI) -> None:
    app.dependency_overrides[get_db] = lambda: _BrokenSession()
    with TestClient(app) as client:
        response = client.get("/api/v1/health")

    assert response.status_code == 503
    assert response.json() == {
        "code": "DB_UNAVAILABLE",
        "message": "DB에 연결할 수 없습니다. 잠시 후 다시 시도하세요.",
    }
    assert "SELECT" not in response.text
    assert "10.0.0.5" not in response.text
