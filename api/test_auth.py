"""test_auth.py - Phase A & Phase C authentication, session lifetime, CSRF, and rate-limit tests."""
from __future__ import annotations

import time
from urllib.parse import unquote

import pytest
from fastapi.testclient import TestClient

import security
from conftest import CSRF_HEADERS, RoleSession


def test_health_unauthenticated_minimal(client: TestClient):
    client.cookies.clear()
    r = client.get("/api/v1/health")
    assert r.status_code == 200
    assert r.json() == {"status": "healthy"}


def test_unauthenticated_requests_rejected_401(client: TestClient):
    client.cookies.clear()
    for path in (
        "/api/v1/auth/me",
        "/api/v1/accounts",
        "/api/v1/users",
        "/api/v1/transactions",
        "/api/v1/fraud/alerts",
        "/api/v1/audit/verify",
        "/api/v1/dashboard/customer",
        "/api/v1/dashboard/admin",
    ):
        r = client.get(path)
        assert r.status_code == 401, f"{path} returned {r.status_code}"


def test_login_invalid_credentials_generic_error(client: TestClient):
    s = RoleSession(client)
    r1 = s.post(
        "/api/v1/auth/login",
        json={"email": "cust1@apex.test", "password": "WrongPassword!"},
        headers=CSRF_HEADERS,
    )
    r2 = s.post(
        "/api/v1/auth/login",
        json={"email": "nonexistent@apex.test", "password": "WrongPassword!"},
        headers=CSRF_HEADERS,
    )
    assert r1.status_code == 401
    assert r2.status_code == 401
    assert r1.json()["detail"] == r2.json()["detail"]
    assert r1.json()["detail"]["message"] == "Invalid email or password."


def test_login_cookie_flags_and_no_trusted_roles_in_cookie(client: TestClient):
    s = RoleSession(client)
    r = s.post(
        "/api/v1/auth/login",
        json={"email": "admin@apex.test", "password": "Password123!"},
        headers=CSRF_HEADERS,
    )
    assert r.status_code == 200
    set_cookie = r.headers.get("set-cookie", "")
    assert "HttpOnly" in set_cookie
    assert "samesite=strict" in set_cookie.lower()
    assert "password" not in set_cookie.lower()
    assert "ADMIN" not in set_cookie

    cookie_val = r.cookies.get(security.SESSION_COOKIE_NAME)
    assert cookie_val
    decoded = security.decode_session_token(cookie_val)
    assert set(decoded.keys()) == {"uid", "iat", "last"}
    assert r.headers.get("cache-control") == "no-store"

    me = s.get("/api/v1/auth/me")
    assert me.status_code == 200
    assert me.json()["email"] == "admin@apex.test"
    assert "ADMIN" in me.json()["roles"]


def test_csrf_required_on_state_changing_endpoints(client: TestClient):
    s = RoleSession(client)
    r_login = s.post("/api/v1/auth/login", json={"email": "cust1@apex.test", "password": "Password123!"})
    assert r_login.status_code == 403
    assert r_login.json()["detail"]["code"] == "CSRF_REQUIRED"

    assert s.post(
        "/api/v1/auth/login",
        json={"email": "teller@apex.test", "password": "Password123!"},
        headers=CSRF_HEADERS,
    ).status_code == 200

    r_dep = s.post(
        "/api/v1/deposits",
        json={"account_number": "ACC-0001", "amount": "10.00", "description": "csrf check"},
        headers={"Idempotency-Key": "CSRF-CHECK-KEY-0001"},
    )
    assert r_dep.status_code == 403
    assert r_dep.json()["detail"]["code"] == "CSRF_REQUIRED"

    r_logout = s.post("/api/v1/auth/logout")
    assert r_logout.status_code == 403


def test_tampered_or_forged_cookie_rejected(client: TestClient):
    client.cookies.clear()
    r = client.get("/api/v1/auth/me", headers={"Cookie": f"{security.SESSION_COOKIE_NAME}=tampered.cookie.value"})
    assert r.status_code == 401

    from itsdangerous import URLSafeTimedSerializer

    forged = URLSafeTimedSerializer("wrong-secret-key-1234567890", salt="apexledger.session.v1").dumps(
        {"uid": "00000000-0000-0000-0000-000000000001", "iat": int(time.time()), "last": int(time.time()), "roles": ["ADMIN"]}
    )
    r2 = client.get("/api/v1/auth/me", headers={"Cookie": f"{security.SESSION_COOKIE_NAME}={forged}"})
    assert r2.status_code == 401


def test_idle_and_absolute_session_expiration():
    now = int(time.time())
    idle_expired = security.create_session_token(
        "11111111-1111-1111-1111-111111111111",
        now=now - security.IDLE_TIMEOUT_SECONDS - 5,
        iat=now - security.IDLE_TIMEOUT_SECONDS - 5,
    )
    with pytest.raises(Exception) as exc1:
        security.decode_session_token(idle_expired, now=now)
    assert exc1.value.status_code == 401

    abs_expired = security.create_session_token(
        "11111111-1111-1111-1111-111111111111",
        now=now - 5,
        iat=now - security.ABSOLUTE_TIMEOUT_SECONDS - 5,
    )
    with pytest.raises(Exception) as exc2:
        security.decode_session_token(abs_expired, now=now)
    assert exc2.value.status_code == 401


def test_sliding_idle_refresh_and_logout_clears_cookie(client: TestClient):
    s = RoleSession(client)
    r = s.post(
        "/api/v1/auth/login",
        json={"email": "cust1@apex.test", "password": "Password123!"},
        headers=CSRF_HEADERS,
    )
    assert r.status_code == 200
    old_ts = int(time.time()) - 120
    uid = r.json()["user_id"]
    stale_token = security.create_session_token(uid, now=old_ts, iat=old_ts)

    client.cookies.clear()
    me = client.get("/api/v1/auth/me", headers={"Cookie": f"{security.SESSION_COOKIE_NAME}={stale_token}"})
    assert me.status_code == 200
    new_cookie = unquote(me.cookies.get(security.SESSION_COOKIE_NAME, ""))
    assert new_cookie
    refreshed = security.decode_session_token(new_cookie)
    assert refreshed["iat"] == old_ts
    assert refreshed["last"] >= old_ts + 100

    out = client.post(
        "/api/v1/auth/logout",
        headers={**CSRF_HEADERS, "Cookie": f"{security.SESSION_COOKIE_NAME}={new_cookie}"},
    )
    assert out.status_code == 200
    assert "max-age=0" in out.headers.get("set-cookie", "").lower()


def test_login_rate_limiting_and_untrusted_forwarded_header(client: TestClient):
    s = RoleSession(client)
    for _ in range(security.LOGIN_MAX_ATTEMPTS_PER_ACCOUNT):
        r = s.post(
            "/api/v1/auth/login",
            json={"email": "cust1@apex.test", "password": "BadPassword1"},
            headers={**CSRF_HEADERS, "X-Forwarded-For": "203.0.113.55"},
        )
        assert r.status_code == 401

    blocked = s.post(
        "/api/v1/auth/login",
        json={"email": "cust1@apex.test", "password": "Password123!"},
        headers={**CSRF_HEADERS, "X-Forwarded-For": "198.51.100.77"},
    )
    assert blocked.status_code == 429
    assert blocked.json()["detail"]["code"] == "RATE_LIMITED"
    assert "retry-after" in blocked.headers


def test_customer_registration_onboarding_and_isolation(client: TestClient):
    import uuid
    from conftest import login_as

    unique = uuid.uuid4().hex[:8]
    reg_email = f"onboard_{unique}@example.com"
    reg_nid = f"NID-ONB-{unique}"
    reg_pass = "OnboardPass123!"

    # Missing CSRF header -> 403
    r_no_csrf = client.post(
        "/api/v1/auth/register",
        json={
            "email": reg_email,
            "password": reg_pass,
            "full_name": "New Customer",
            "national_id": reg_nid,
            "currency_code": "PKR",
            "account_type": "CHECKING",
        },
    )
    assert r_no_csrf.status_code == 403

    # Valid registration -> 201, ACTIVE account, no session cookie auto-set
    client.cookies.clear()
    r_ok = client.post(
        "/api/v1/auth/register",
        json={
            "email": reg_email,
            "password": reg_pass,
            "full_name": "New Customer",
            "national_id": reg_nid,
            "currency_code": "PKR",
            "account_type": "CHECKING",
        },
        headers=CSRF_HEADERS,
    )
    assert r_ok.status_code == 201, r_ok.text
    created = r_ok.json()
    new_acct = created["account_number"]
    assert created["email"] == reg_email
    assert created["account_status"] == "ACTIVE"
    assert created["currency_code"] == "PKR"
    assert security.SESSION_COOKIE_NAME not in r_ok.cookies

    # Duplicate email -> 409 EMAIL_EXISTS
    r_dup = client.post(
        "/api/v1/auth/register",
        json={
            "email": reg_email,
            "password": reg_pass,
            "full_name": "Another Name",
            "national_id": f"NID-OTHER-{unique}",
            "currency_code": "PKR",
            "account_type": "CHECKING",
        },
        headers=CSRF_HEADERS,
    )
    assert r_dup.status_code == 409
    assert r_dup.json()["detail"]["code"] == "EMAIL_EXISTS"

    # Sign in as newly registered customer
    new_cust = login_as(client, reg_email, reg_pass)
    me = new_cust.get("/api/v1/auth/me").json()
    assert me["roles"] == ["CUSTOMER"]

    # Own account starts at strictly 0.00 derived balance
    accts = new_cust.get("/api/v1/accounts").json()
    assert len(accts) == 1
    assert accts[0]["account_number"] == new_acct
    assert accts[0]["status"] == "ACTIVE"
    assert accts[0]["balance"] == "0.00"

    # Customer cannot view other customer's account or self-deposit
    assert new_cust.get("/api/v1/accounts/ACC-0001").status_code == 404
    assert new_cust.post(
        "/api/v1/deposits",
        json={"account_number": new_acct, "amount": "500.00"},
        headers={**CSRF_HEADERS, "Idempotency-Key": f"SELF-DEP-{unique}"},
    ).status_code == 403

    # Teller funds the newly registered customer account
    teller = login_as(client, "teller@apex.test")
    dep = teller.post(
        "/api/v1/deposits",
        json={"account_number": new_acct, "amount": "500.00", "description": "Initial cash funding"},
        headers={**CSRF_HEADERS, "Idempotency-Key": f"TELLER-ONB-{unique}"},
    )
    assert dep.status_code == 201

    # Customer balance reflects 500.00 and customer can now execute their first transfer
    dash1 = new_cust.get("/api/v1/dashboard/customer").json()
    assert dash1["accounts"][0]["balance"] == "500.00"

    xfer = new_cust.post(
        "/api/v1/transfers",
        json={
            "sender_account": new_acct,
            "receiver_account": "ACC-0001",
            "amount": "125.00",
            "description": "First customer transfer",
        },
        headers={**CSRF_HEADERS, "Idempotency-Key": f"FIRST-XFER-{unique}"},
    )
    assert xfer.status_code == 200
    assert xfer.json()["status"] == "POSTED"

    stmt = new_cust.get(f"/api/v1/accounts/{new_acct}/statement").json()
    assert stmt["balance"] == "375.00"
    assert len(stmt["lines"]) == 2
