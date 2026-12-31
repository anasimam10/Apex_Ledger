"""conftest.py - Pytest fixtures for ApexLedger v3.4 API authentication & RBAC integration tests."""
from __future__ import annotations

import os
import sys
from pathlib import Path
from urllib.parse import urlparse

import httpx
import pytest
from fastapi.testclient import TestClient

API_DIR = Path(__file__).resolve().parent
if str(API_DIR) not in sys.path:
    sys.path.insert(0, str(API_DIR))

PROTECTED_DBS = {"apexledger_db", "apexledger_test"}
DEFAULT_TEST_DSN = "postgresql://apex_app_user:change_me_app@localhost:5432/apexledger_v34_test"

dsn = os.environ.get("APEX_DSN", DEFAULT_TEST_DSN)
parsed_db = urlparse(dsn).path.lstrip("/")
if parsed_db in PROTECTED_DBS and os.environ.get("ALLOW_PROTECTED_DB") != "1":
    os.environ["APEX_DSN"] = DEFAULT_TEST_DSN
elif "APEX_DSN" not in os.environ:
    os.environ["APEX_DSN"] = DEFAULT_TEST_DSN

os.environ.setdefault("APEX_SESSION_SECRET", "v34-pytest-session-secret-key-at-least-32-chars")

import security  # noqa: E402
from main import app  # noqa: E402

CSRF_HEADERS = {"X-Requested-With": "ApexLedger"}


class RoleSession:
    """Isolated cookie jar operating over a single shared TestClient event loop."""

    def __init__(self, client: TestClient) -> None:
        self._client = client
        self.cookies = httpx.Cookies()

    def request(self, method: str, url: str, **kwargs) -> httpx.Response:
        # Clear shared client jar so each RoleSession controls only its own cookies
        self._client.cookies.clear()
        for cookie in self.cookies.jar:
            self._client.cookies.jar.set_cookie(cookie)
        resp = self._client.request(method, url, **kwargs)
        for cookie in self._client.cookies.jar:
            self.cookies.jar.set_cookie(cookie)
        self._client.cookies.clear()
        return resp

    def get(self, url: str, **kwargs) -> httpx.Response:
        return self.request("GET", url, **kwargs)

    def post(self, url: str, **kwargs) -> httpx.Response:
        return self.request("POST", url, **kwargs)

    def patch(self, url: str, **kwargs) -> httpx.Response:
        return self.request("PATCH", url, **kwargs)


@pytest.fixture(autouse=True)
def _reset_rate_limiter():
    security.login_rate_limiter.clear_all()
    yield
    security.login_rate_limiter.clear_all()


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


def login_as(client: TestClient, email: str, password: str = "Password123!") -> RoleSession:
    s = RoleSession(client)
    resp = s.post(
        "/api/v1/auth/login",
        json={"email": email, "password": password},
        headers=CSRF_HEADERS,
    )
    assert resp.status_code == 200, f"Login failed for {email}: {resp.status_code} {resp.text}"
    return s
