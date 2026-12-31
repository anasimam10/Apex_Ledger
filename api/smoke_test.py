"""smoke_test.py - 23 authenticated end-to-end checks against a freshly built apexledger_v34_test.
Refuses to run against protected apexledger_db or apexledger_test without ALLOW_PROTECTED_DB=1.
"""
from __future__ import annotations

import os
import uuid
from urllib.parse import urlparse

import httpx
from fastapi.testclient import TestClient

PROTECTED_DBS = {"apexledger_db", "apexledger_test"}
DEFAULT_DSN = "postgresql://apex_app_user:change_me_app@localhost:5432/apexledger_v34_test"
dsn = os.environ.get("APEX_DSN", DEFAULT_DSN)
if urlparse(dsn).path.lstrip("/") in PROTECTED_DBS and os.environ.get("ALLOW_PROTECTED_DB") != "1":
    raise SystemExit("REFUSED: smoke_test.py mutates data and will not run against apexledger_db or apexledger_test.")
os.environ.setdefault("APEX_DSN", dsn)
os.environ.setdefault("APEX_SESSION_SECRET", "v34-smoke-test-secret-key-at-least-32-chars")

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


P = "/api/v1"
with TestClient(app) as base:
    teller = SessionClient(base, "teller@apex.test")
    cust1 = SessionClient(base, "cust1@apex.test")
    admin = SessionClient(base, "admin@apex.test")
    comp = SessionClient(base, "compliance@apex.test")
    auditor = SessionClient(base, "auditor@apex.test")

    r = teller.get(f"{P}/accounts")
    check("A1 teller lists accounts (>= 13 seeded)", r.status_code == 200 and len(r.json()) >= 13)

    dkey = str(uuid.uuid4())
    dbody = {"account_number": "ACC-0001", "amount": "1000.00"}
    r = teller.post(f"{P}/deposits", json=dbody, headers={**CSRF, "Idempotency-Key": dkey})
    check("A2 teller deposits 1000", r.status_code == 201 and "transaction_id" in r.json() and r.json()["status"] == "POSTED")
    dep_tx = r.json()["transaction_id"]

    r = cust1.post(f"{P}/deposits", json={"account_number": "ACC-0001", "amount": "5.00"}, headers={**CSRF, "Idempotency-Key": str(uuid.uuid4())})
    check("A3 customer deposit -> 403 NOT_AUTHORIZED", r.status_code == 403 and r.json()["detail"]["code"] == "NOT_AUTHORIZED")

    key = str(uuid.uuid4())
    body = {"sender_account": "ACC-0001", "receiver_account": "ACC-0002", "amount": "300.00", "description": "rent"}
    r1 = cust1.post(f"{P}/transfers", json=body, headers={**CSRF, "Idempotency-Key": key})
    check("A4 transfer 300 -> 200", r1.status_code == 200 and r1.json()["status"] == "POSTED")
    r2 = cust1.post(f"{P}/transfers", json=body, headers={**CSRF, "Idempotency-Key": key})
    check("A5 retry with same key returns the SAME transaction id", r2.status_code == 200 and r2.json()["transaction_id"] == r1.json()["transaction_id"])

    r = cust1.post(f"{P}/transfers", json={**body, "amount": "301.00"}, headers={**CSRF, "Idempotency-Key": key})
    check("A6 same key, different payload -> 409 IDEMPOTENCY_KEY_REUSED", r.status_code == 409 and r.json()["detail"]["code"] == "IDEMPOTENCY_KEY_REUSED")

    r = cust1.post(f"{P}/transfers", json=body, headers=CSRF)
    check("A7 missing Idempotency-Key header -> 422", r.status_code == 422)

    r = cust1.post(f"{P}/transfers", json={**body, "amount": "5000.00"}, headers={**CSRF, "Idempotency-Key": str(uuid.uuid4())})
    check("A8 insufficient funds -> 409", r.status_code == 409 and r.json()["detail"]["code"] == "INSUFFICIENT_FUNDS")

    r = cust1.post(f"{P}/transfers", json={**body, "receiver_account": "ACC-USD1"}, headers={**CSRF, "Idempotency-Key": str(uuid.uuid4())})
    check("A9 currency mismatch -> 422", r.status_code == 422 and r.json()["detail"]["code"] == "CURRENCY_MISMATCH")

    r = cust1.get(f"{P}/accounts/ACC-0001/statement")
    check("A10 statement shows balance 700.00 and 2 lines", r.status_code == 200 and r.json()["balance"] == "700.00" and len(r.json()["lines"]) == 2)

    r = cust1.post(f"{P}/transfers/{r1.json()['transaction_id']}/reverse", json={"reason": "dispute"}, headers=CSRF)
    check("A11 customer may not reverse -> 403", r.status_code == 403)

    r = admin.post(f"{P}/transfers/{r1.json()['transaction_id']}/reverse", json={"reason": "dispute"}, headers=CSRF)
    check("A12 admin reverses -> 200", r.status_code == 200 and "reversal_transaction_id" in r.json())

    r = comp.post(f"{P}/fraud/scan", headers=CSRF)
    check("A13 compliance runs fraud scan", r.status_code == 200 and {x["rule_code"] for x in r.json()} == {"VELOCITY_BURST", "LAYERING_CHAIN"})

    r = comp.get(f"{P}/fraud/alerts")
    check("A14 alerts endpoint answers for compliance", r.status_code == 200 and isinstance(r.json(), list))

    r = auditor.get(f"{P}/audit/verify")
    check("A15 auditor verifies audit: chain intact, no ledger problems", r.status_code == 200 and r.json()["chain"]["is_valid"] and r.json()["ledger_problems"] == [])

    r = teller.post(f"{P}/deposits", json=dbody, headers={**CSRF, "Idempotency-Key": dkey})
    check("A16 deposit replay (same key, same payload) -> 201, SAME transaction id", r.status_code == 201 and r.json()["transaction_id"] == dep_tx)

    r = cust1.get(f"{P}/accounts/ACC-0001/statement")
    check("A17 replayed deposit posted once (1000.00, 3 lines)", r.json()["balance"] == "1000.00" and len(r.json()["lines"]) == 3)

    r = teller.post(f"{P}/deposits", json={**dbody, "amount": "1001.00"}, headers={**CSRF, "Idempotency-Key": dkey})
    check("A18 deposit: same key, different payload -> 409 IDEMPOTENCY_KEY_REUSED", r.status_code == 409 and r.json()["detail"]["code"] == "IDEMPOTENCY_KEY_REUSED")

    r = teller.post(f"{P}/deposits", json=dbody, headers=CSRF)
    check("A19 deposit without Idempotency-Key header -> 422", r.status_code == 422)

    r = cust1.post(f"{P}/transfers", json=body, headers={**CSRF, "Idempotency-Key": key})
    check("A20 transfer replay AFTER reversal returns same id with status REVERSED", r.status_code == 200 and r.json()["transaction_id"] == r1.json()["transaction_id"] and r.json()["status"] == "REVERSED")

    r = teller.post(f"{P}/transfers", json=body, headers={**CSRF, "Idempotency-Key": dkey})
    check("A21 teller cannot invoke customer-only /transfers -> 403", r.status_code == 403)

    r = teller.post(f"{P}/deposits", json=dbody, headers={**CSRF, "Idempotency-Key": "short"})
    check("A22 deposit with a key shorter than 8 characters -> 422", r.status_code == 422)

    r = comp.get(f"{P}/fraud/alerts")
    check("A23 every alert row carries its transaction's current status", r.status_code == 200 and all(a["transaction_status"] in ("POSTED", "REVERSED") for a in r.json()))

print(f"{sum(results)}/{len(results)} passed")
if sum(results) != len(results):
    raise SystemExit(1)
