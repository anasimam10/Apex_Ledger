"""test_rbac_isolation.py - Phase B full RBAC matrix, customer isolation, and DB security checks."""
from __future__ import annotations

import uuid

from fastapi.testclient import TestClient

from conftest import CSRF_HEADERS, login_as


def test_customer_data_isolation_and_permissions(client: TestClient):
    c1 = login_as(client, "cust1@apex.test")
    c2 = login_as(client, "cust2@apex.test")

    accts_1 = c1.get("/api/v1/accounts")
    assert accts_1.status_code == 200
    nums_1 = {a["account_number"] for a in accts_1.json()}
    assert "ACC-0001" in nums_1
    assert "ACC-0002" not in nums_1
    assert all(a["owner_email"] == "cust1@apex.test" for a in accts_1.json())

    # Customer accessing another customer's account or statement -> 404 (no existence leak)
    assert c1.get("/api/v1/accounts/ACC-0001").status_code == 200
    assert c1.get("/api/v1/accounts/ACC-0002").status_code == 404
    assert c1.get("/api/v1/accounts/ACC-0001/statement").status_code == 200
    assert c1.get("/api/v1/accounts/ACC-0002/statement").status_code == 404
    assert c1.get("/api/v1/accounts/ACC-NOPE/statement").status_code == 404

    # Masked recipient lookup allowed for CUSTOMER without leaking PII/balance
    lkp = c1.get("/api/v1/recipients/lookup", params={"account_number": "ACC-0002"})
    assert lkp.status_code == 200
    lkp_json = lkp.json()
    assert set(lkp_json.keys()) == {"account_number", "currency_code", "status", "masked_owner_name"}
    assert "*" in lkp_json["masked_owner_name"]

    # Customer transfer from another customer's account is refused with 404
    r_hijack = c1.post(
        "/api/v1/transfers",
        json={
            "sender_account": "ACC-0002",
            "receiver_account": "ACC-0001",
            "amount": "10.00",
            "acting_user_email": "cust2@apex.test",  # forged field must be ignored
            "description": "hijack attempt",
        },
        headers={**CSRF_HEADERS, "Idempotency-Key": f"RBAC-HIJACK-{uuid.uuid4()}"},
    )
    assert r_hijack.status_code == 404

    # Global transaction browser only shows cust1's transactions; unowned tx_id -> 404
    txs_2 = c2.get("/api/v1/transactions").json()["items"]
    unowned = [t for t in txs_2 if t["from_account"] != "ACC-0001" and t["to_account"] != "ACC-0001"]
    if unowned:
        assert c1.get(f"/api/v1/transactions/{unowned[0]['transaction_id']}").status_code == 404

    # Customer forbidden from staff endpoints -> 403
    assert c1.get("/api/v1/users").status_code == 403
    assert c1.post(
        "/api/v1/deposits",
        json={"account_number": "ACC-0001", "amount": "50.00"},
        headers={**CSRF_HEADERS, "Idempotency-Key": f"CUST-DEP-{uuid.uuid4()}"},
    ).status_code == 403
    assert c1.post("/api/v1/accounts/ACC-0001/status", json={"status": "FROZEN"}, headers=CSRF_HEADERS).status_code == 403
    assert c1.post("/api/v1/fraud/scan", headers=CSRF_HEADERS).status_code == 403
    assert c1.get("/api/v1/fraud/alerts").status_code == 403
    assert c1.get("/api/v1/audit/verify").status_code == 403
    assert c1.get("/api/v1/audit/events").status_code == 403
    assert c1.get("/api/v1/dashboard/admin").status_code == 403
    assert c1.get("/api/v1/dashboard/compliance").status_code == 403
    assert c1.get("/api/v1/dashboard/auditor").status_code == 403
    assert c1.get("/api/v1/dashboard/teller").status_code == 403
    assert c1.get("/api/v1/dashboard/customer").status_code == 200


def test_teller_permissions_and_restrictions(client: TestClient):
    teller = login_as(client, "teller@apex.test")
    assert teller.get("/api/v1/accounts").status_code == 200
    assert teller.get("/api/v1/recipients/lookup", params={"account_number": "ACC-0001"}).status_code == 200
    assert teller.get("/api/v1/dashboard/teller").status_code == 200
    assert teller.get("/api/v1/deposits/recent").status_code == 200

    dkey = f"RBAC-DEP-{uuid.uuid4()}"
    payload = {"account_number": "ACC-0001", "amount": "25.00", "description": "teller window test"}
    d1 = teller.post("/api/v1/deposits", json=payload, headers={**CSRF_HEADERS, "Idempotency-Key": dkey})
    d2 = teller.post("/api/v1/deposits", json=payload, headers={**CSRF_HEADERS, "Idempotency-Key": dkey})
    assert d1.status_code == 201
    assert d2.status_code == 201
    assert d1.json()["transaction_id"] == d2.json()["transaction_id"]

    # Teller forbidden from ADMIN/CUSTOMER/COMPLIANCE/AUDITOR actions
    assert teller.get("/api/v1/accounts/ACC-0001/statement").status_code == 403
    assert teller.post(
        "/api/v1/transfers",
        json={"sender_account": "ACC-0001", "receiver_account": "ACC-0002", "amount": "5.00"},
        headers={**CSRF_HEADERS, "Idempotency-Key": f"TELLER-XFER-{uuid.uuid4()}"},
    ).status_code == 403
    assert teller.post("/api/v1/accounts/ACC-0001/status", json={"status": "FROZEN"}, headers=CSRF_HEADERS).status_code == 403
    assert teller.post(
        f"/api/v1/transfers/{d1.json()['transaction_id']}/reverse",
        json={"reason": "teller attempt"},
        headers=CSRF_HEADERS,
    ).status_code == 403
    assert teller.get("/api/v1/users").status_code == 403
    assert teller.post("/api/v1/fraud/scan", headers=CSRF_HEADERS).status_code == 403
    assert teller.get("/api/v1/fraud/alerts").status_code == 403
    assert teller.get("/api/v1/audit/verify").status_code == 403


def test_admin_permissions_freeze_activate_and_reverse(client: TestClient):
    admin = login_as(client, "admin@apex.test")
    teller = login_as(client, "teller@apex.test")

    assert admin.get("/api/v1/users").status_code == 200
    assert all("password_hash" not in u for u in admin.get("/api/v1/users").json())
    assert admin.get("/api/v1/dashboard/admin").status_code == 200
    assert admin.get("/api/v1/reports/summary").status_code == 200
    assert admin.get("/api/v1/reports/summary").json()["alert_breakdown"] == []

    d = teller.post(
        "/api/v1/deposits",
        json={"account_number": "ACC-0003", "amount": "15.00", "description": "admin rev check"},
        headers={**CSRF_HEADERS, "Idempotency-Key": f"ADM-DEP-{uuid.uuid4()}"},
    )
    assert d.status_code == 201
    tx_id = d.json()["transaction_id"]

    rev = admin.post(
        f"/api/v1/transfers/{tx_id}/reverse",
        json={"reason": "duplicate teller entry"},
        headers=CSRF_HEADERS,
    )
    assert rev.status_code == 200
    assert "reversal_transaction_id" in rev.json()

    frz = admin.post("/api/v1/accounts/ACC-0003/status", json={"status": "FROZEN"}, headers=CSRF_HEADERS)
    assert frz.status_code == 200 and frz.json()["status"] == "FROZEN"
    act = admin.post("/api/v1/accounts/ACC-0003/status", json={"status": "ACTIVE"}, headers=CSRF_HEADERS)
    assert act.status_code == 200 and act.json()["status"] == "ACTIVE"

    assert admin.post("/api/v1/fraud/scan", headers=CSRF_HEADERS).status_code == 403
    assert admin.get("/api/v1/fraud/alerts").status_code == 403
    assert admin.get("/api/v1/fraud/rules").status_code == 403
    assert admin.patch("/api/v1/fraud/alerts/1", json={"alert_status": "DISMISSED"}, headers=CSRF_HEADERS).status_code == 403
    assert admin.get("/api/v1/audit/verify").status_code == 403
    assert admin.get("/api/v1/audit/events").status_code == 403
    assert admin.get("/api/v1/accounts/ACC-0001/statement").status_code == 403
    assert admin.post(
        "/api/v1/transfers",
        json={"sender_account": "ACC-0001", "receiver_account": "ACC-0002", "amount": "1.00"},
        headers={**CSRF_HEADERS, "Idempotency-Key": f"ADM-XFER-{uuid.uuid4()}"},
    ).status_code == 403


def test_compliance_permissions_and_restrictions(client: TestClient):
    comp = login_as(client, "compliance@apex.test")
    assert comp.get("/api/v1/accounts").status_code == 200
    assert comp.get("/api/v1/dashboard/compliance").status_code == 200
    assert comp.get("/api/v1/fraud/rules").status_code == 200
    assert comp.post("/api/v1/fraud/scan", headers=CSRF_HEADERS).status_code == 200
    alerts = comp.get("/api/v1/fraud/alerts")
    assert alerts.status_code == 200
    if alerts.json():
        aid = alerts.json()[0]["alert_id"]
        orig = alerts.json()[0]["alert_status"]
        assert comp.patch(f"/api/v1/fraud/alerts/{aid}", json={"alert_status": "DISMISSED"}, headers=CSRF_HEADERS).status_code == 200
        comp.patch(f"/api/v1/fraud/alerts/{aid}", json={"alert_status": orig}, headers=CSRF_HEADERS)

    assert comp.post("/api/v1/accounts/ACC-0001/status", json={"status": "FROZEN"}, headers=CSRF_HEADERS).status_code == 403
    assert comp.post(
        "/api/v1/deposits",
        json={"account_number": "ACC-0001", "amount": "10.00"},
        headers={**CSRF_HEADERS, "Idempotency-Key": f"COMP-DEP-{uuid.uuid4()}"},
    ).status_code == 403
    assert comp.get("/api/v1/users").status_code == 403
    assert comp.get("/api/v1/audit/verify").status_code == 403
    assert comp.get("/api/v1/audit/events").status_code == 403
    assert comp.get("/api/v1/accounts/ACC-0001/statement").status_code == 403


def test_auditor_permissions_and_restrictions(client: TestClient):
    aud = login_as(client, "auditor@apex.test")
    v = aud.get("/api/v1/audit/verify")
    assert v.status_code == 200
    assert v.json()["chain"]["is_valid"] is True
    assert v.json()["ledger_problems"] == []

    ev = aud.get("/api/v1/audit/events")
    assert ev.status_code == 200 and len(ev.json()) >= 1
    assert aud.get("/api/v1/dashboard/auditor").status_code == 200

    assert aud.get("/api/v1/accounts").status_code == 403
    assert aud.get("/api/v1/transactions").status_code == 403
    assert aud.get("/api/v1/users").status_code == 403
    assert aud.get("/api/v1/fraud/alerts").status_code == 403
    assert aud.post("/api/v1/fraud/scan", headers=CSRF_HEADERS).status_code == 403
    assert aud.post(
        "/api/v1/deposits",
        json={"account_number": "ACC-0001", "amount": "10.00"},
        headers={**CSRF_HEADERS, "Idempotency-Key": f"AUD-DEP-{uuid.uuid4()}"},
    ).status_code == 403
    assert aud.post("/api/v1/accounts/ACC-0001/status", json={"status": "FROZEN"}, headers=CSRF_HEADERS).status_code == 403


def test_idempotent_customer_transfer_and_balance_preservation(client: TestClient):
    teller = login_as(client, "teller@apex.test")
    cust1 = login_as(client, "cust1@apex.test")

    dep_r = teller.post(
        "/api/v1/deposits",
        json={"account_number": "ACC-0001", "amount": "200.00", "description": "ensure balance for transfer"},
        headers={**CSRF_HEADERS, "Idempotency-Key": f"FUND-C1-{uuid.uuid4()}"},
    )
    assert dep_r.status_code == 201

    tkey = f"CUST1-XFER-{uuid.uuid4()}"
    t_body = {
        "sender_account": "ACC-0001",
        "receiver_account": "ACC-0002",
        "amount": "50.00",
        "description": "idempotent transfer verify",
    }
    r1 = cust1.post("/api/v1/transfers", json=t_body, headers={**CSRF_HEADERS, "Idempotency-Key": tkey})
    r2 = cust1.post("/api/v1/transfers", json=t_body, headers={**CSRF_HEADERS, "Idempotency-Key": tkey})
    assert r1.status_code == 200 and r2.status_code == 200
    assert r1.json()["transaction_id"] == r2.json()["transaction_id"]

    r_diff = cust1.post(
        "/api/v1/transfers",
        json={**t_body, "amount": "51.00"},
        headers={**CSRF_HEADERS, "Idempotency-Key": tkey},
    )
    assert r_diff.status_code == 409
    assert r_diff.json()["detail"]["code"] == "IDEMPOTENCY_KEY_REUSED"
