"""test_api_extended.py - Verifies ApexLedger v3.4 FastAPI endpoints with real authenticated sessions.
Refuses to run against protected apexledger_db or apexledger_test unless explicitly allowed.
"""
from __future__ import annotations

import os
from urllib.parse import urlparse

import httpx
from fastapi.testclient import TestClient

PROTECTED_DBS = {"apexledger_db", "apexledger_test"}
DEFAULT_DSN = "postgresql://apex_app_user:change_me_app@localhost:5432/apexledger_v34_test"
dsn = os.environ.get("APEX_DSN", DEFAULT_DSN)
if urlparse(dsn).path.lstrip("/") in PROTECTED_DBS and os.environ.get("ALLOW_PROTECTED_DB") != "1":
    raise SystemExit("REFUSED: test_api_extended.py will not target apexledger_db or apexledger_test.")
os.environ.setdefault("APEX_DSN", dsn)
os.environ.setdefault("APEX_SESSION_SECRET", "v34-extended-test-secret-key-at-least-32-chars")

from main import app  # noqa: E402

CSRF = {"X-Requested-With": "ApexLedger"}
results = []


def check(name, ok):
    results.append(ok)
    print(("PASS " if ok else "FAIL ") + name)


class SessionClient:
    def __init__(self, client: TestClient, email: str):
        self._c = client
        self.jar = httpx.Cookies()
        res = self.post("/api/v1/auth/login", json={"email": email, "password": "Password123!"}, headers=CSRF)
        assert res.status_code == 200, f"Login failed for {email}: {res.text}"

    def _req(self, method: str, url: str, **kw):
        self._c.cookies.clear()
        for cookie in self.jar.jar:
            self._c.cookies.jar.set_cookie(cookie)
        r = self._c.request(method, url, **kw)
        for cookie in self._c.cookies.jar:
            self.jar.jar.set_cookie(cookie)
        self._c.cookies.clear()
        return r

    def get(self, url: str, **kw):
        return self._req("GET", url, **kw)

    def post(self, url: str, **kw):
        return self._req("POST", url, **kw)

    def patch(self, url: str, **kw):
        return self._req("PATCH", url, **kw)


P = "/api/v1"
with TestClient(app) as base:
    admin = SessionClient(base, "admin@apex.test")
    comp = SessionClient(base, "compliance@apex.test")
    auditor = SessionClient(base, "auditor@apex.test")
    cust1 = SessionClient(base, "cust1@apex.test")

    r = admin.get(f"{P}/health")
    check("E1 GET /health returns minimal healthy status", r.status_code == 200 and r.json() == {"status": "healthy"})

    r = admin.get(f"{P}/users")
    u = r.json()
    check("E2 GET /users (ADMIN) returns seeded users without password_hash", r.status_code == 200 and len(u) >= 17 and all("password_hash" not in row and "roles" in row for row in u))

    r = admin.get(f"{P}/accounts")
    accts = r.json()
    check("E3 GET /accounts (ADMIN) returns accounts with limits & KYC metadata", r.status_code == 200 and len(accts) >= 13 and all("single_transfer_limit" in a and "daily_transfer_limit" in a for a in accts))

    r = admin.get(f"{P}/dashboard/overview?days=30")
    ov = r.json()
    check("E4 GET /dashboard/overview (ADMIN) returns KPIs, daily_activity, and distributions", r.status_code == 200 and "kpis" in ov and "daily_activity" in ov and "distributions" in ov and ov["kpis"]["ledger_integrity"]["is_valid"] is True)

    r = admin.get(f"{P}/transactions?page=1&page_size=10")
    txs = r.json()
    check("E5 GET /transactions (ADMIN) returns paginated items", r.status_code == 200 and txs["total"] >= 1 and len(txs["items"]) >= 1)

    first_tx_id = txs["items"][0]["transaction_id"]
    r = admin.get(f"{P}/transactions/{first_tx_id}")
    detail = r.json()
    check("E6 GET /transactions/{tx_id} returns double-entry journal_entries", r.status_code == 200 and len(detail["journal_entries"]) >= 2 and "fraud_alerts" in detail)

    r = comp.get(f"{P}/fraud/rules")
    rules = r.json()
    check("E7 GET /fraud/rules (COMPLIANCE_OFFICER) returns VELOCITY_BURST and LAYERING_CHAIN", r.status_code == 200 and {x["rule_code"] for x in rules} == {"VELOCITY_BURST", "LAYERING_CHAIN"})

    r = comp.get(f"{P}/fraud/alerts")
    check("E8 GET /fraud/alerts (COMPLIANCE_OFFICER) returns list", r.status_code == 200 and isinstance(r.json(), list))

    r = auditor.get(f"{P}/audit/verify")
    check("E9 GET /audit/verify (AUDITOR) returns intact chain", r.status_code == 200 and r.json()["chain"]["is_valid"] is True and r.json()["ledger_problems"] == [])

    r = auditor.get(f"{P}/audit/events?limit=20")
    ev = r.json()
    check("E10 GET /audit/events (AUDITOR) returns hash-chained audit records", r.status_code == 200 and len(ev) >= 1 and all("current_hash" in x and "previous_hash" in x for x in ev))

    r = admin.get(f"{P}/reports/summary?days=30")
    rep = r.json()
    check("E11 GET /reports/summary (ADMIN) returns balanced reconciliation per currency", r.status_code == 200 and len(rep["reconciliation"]) >= 1 and all(row["balanced"] is True for row in rep["reconciliation"]))

    r = cust1.patch(f"{P}/fraud/alerts/999999", json={"alert_status": "DISMISSED"}, headers=CSRF)
    check("E12 PATCH /fraud/alerts unauthorized customer -> 403", r.status_code == 403)

    r = cust1.post(f"{P}/accounts/ACC-0001/status", json={"status": "FROZEN"}, headers=CSRF)
    check("E13 POST /accounts/{number}/status unauthorized customer -> 403", r.status_code == 403)

print(f"{sum(results)}/{len(results)} passed")
if sum(results) != len(results):
    raise SystemExit(1)
