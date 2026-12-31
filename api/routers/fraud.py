"""routers/fraud.py - Compliance-only fraud scanning, rule inspection, alert investigation, and triage."""
from __future__ import annotations

from decimal import Decimal
import json
import os
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

import db
from dependencies import AuthenticatedUser, require_csrf, require_roles
from routers.accounts import fmt_money

router = APIRouter(prefix="/api/v1/fraud", tags=["fraud"])


def _parse_dismissed_retention_seconds() -> int:
    raw = os.environ.get("APEX_DISMISSED_ALERT_RETENTION_SECONDS", "20").strip()
    try:
        val = int(raw)
    except ValueError as exc:
        raise RuntimeError(
            f"APEX_DISMISSED_ALERT_RETENTION_SECONDS must be a positive integer (got {raw!r})"
        ) from exc
    if val <= 0:
        raise RuntimeError(
            f"APEX_DISMISSED_ALERT_RETENTION_SECONDS must be > 0 (got {val})"
        )
    return val


DISMISSED_ALERT_RETENTION_SECONDS = _parse_dismissed_retention_seconds()


class AlertStatusIn(BaseModel):
    alert_status: str = Field(..., min_length=4, max_length=16)


class RuleConditionIn(BaseModel):
    field: Literal["tx_amount", "tx_count", "total_amount", "unique_recipients"]
    operator: Literal[">", "<", ">=", "<=", "=", "!="]
    value: Decimal = Field(..., ge=0)


class RuleCreateIn(BaseModel):
    rule_name: str = Field(..., min_length=3, max_length=100)
    description: str = Field(default="", max_length=300)
    severity: Literal["LOW", "MEDIUM", "HIGH"]
    window_seconds: int = Field(..., gt=0, le=2592000)
    is_enabled: bool = True
    logic: Literal["AND", "OR"] = "AND"
    conditions: list[RuleConditionIn] = Field(..., min_length=1, max_length=10)


class RuleUpdateIn(BaseModel):
    rule_name: str = Field(..., min_length=3, max_length=100)
    description: str | None = Field(default=None, max_length=300)
    severity: Literal["LOW", "MEDIUM", "HIGH"]
    window_seconds: int = Field(..., gt=0, le=2592000)
    min_count: int | None = Field(default=None, ge=2, le=1000)
    min_amount: Decimal | None = Field(default=None, ge=0)
    is_enabled: bool | None = None
    logic: Literal["AND", "OR"] | None = None
    conditions: list[RuleConditionIn] | None = None


class RuleStatusIn(BaseModel):
    is_enabled: bool


@router.post("/scan", dependencies=[Depends(require_csrf)])
async def fraud_scan(user: AuthenticatedUser = Depends(require_roles("COMPLIANCE_OFFICER"))):
    try:
        async with db.pool.acquire() as c:
            rows = await c.fetch("SELECT rule_code, alerts_recorded FROM fn_scan_fraud_rules()")
        return [dict(r) for r in rows]
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


def _serialize_rule(r) -> dict:
    raw_cfg = r["rule_config"]
    cfg = json.loads(raw_cfg) if isinstance(raw_cfg, str) else raw_cfg
    return {
        "rule_id": r["rule_id"],
        "rule_code": r["rule_code"],
        "rule_name": r["rule_name"],
        "min_count": r["min_count"],
        "min_amount": fmt_money(r["min_amount"]),
        "window_seconds": r["window_seconds"],
        "severity": r["severity"],
        "is_enabled": r["is_enabled"],
        "rule_config": cfg,
        "total_alerts": r["total_alerts"],
        "open_alerts": r["open_alerts"],
        "confirmed_alerts": r["confirmed_alerts"],
        "dismissed_alerts": r["dismissed_alerts"],
    }


async def _fetch_rule_by_id(c, rule_id: int) -> dict | None:
    row = await c.fetchrow(
        """SELECT fr.rule_id, fr.rule_code, fr.rule_name, fr.min_count, fr.min_amount,
                  fr.window_seconds, fr.severity, fr.is_enabled, fr.rule_config::text AS rule_config,
                  count(fa.alert_id) AS total_alerts,
                  count(fa.alert_id) FILTER (WHERE fa.alert_status = 'OPEN') AS open_alerts,
                  count(fa.alert_id) FILTER (WHERE fa.alert_status = 'CONFIRMED') AS confirmed_alerts,
                  count(fa.alert_id) FILTER (WHERE fa.alert_status = 'DISMISSED') AS dismissed_alerts
           FROM fraud_rules fr
           LEFT JOIN fraud_alerts fa USING (rule_id)
           WHERE fr.rule_id = $1
           GROUP BY fr.rule_id""",
        rule_id,
    )
    return _serialize_rule(row) if row else None


@router.get("/rules")
async def fraud_rules(user: AuthenticatedUser = Depends(require_roles("ADMIN", "COMPLIANCE_OFFICER"))):
    try:
        async with db.pool.acquire() as c:
            rows = await c.fetch(
                """SELECT fr.rule_id, fr.rule_code, fr.rule_name, fr.min_count, fr.min_amount,
                          fr.window_seconds, fr.severity, fr.is_enabled, fr.rule_config::text AS rule_config,
                          count(fa.alert_id) AS total_alerts,
                          count(fa.alert_id) FILTER (WHERE fa.alert_status = 'OPEN') AS open_alerts,
                          count(fa.alert_id) FILTER (WHERE fa.alert_status = 'CONFIRMED') AS confirmed_alerts,
                          count(fa.alert_id) FILTER (WHERE fa.alert_status = 'DISMISSED') AS dismissed_alerts
                   FROM fraud_rules fr
                   LEFT JOIN fraud_alerts fa USING (rule_id)
                   WHERE coalesce((fr.rule_config->>'deleted')::boolean, FALSE) IS FALSE
                   GROUP BY fr.rule_id
                   ORDER BY fr.rule_id"""
            )
        return [_serialize_rule(r) for r in rows]
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


@router.post("/rules", status_code=201, dependencies=[Depends(require_csrf)])
async def create_fraud_rule(
    body: RuleCreateIn,
    user: AuthenticatedUser = Depends(require_roles("ADMIN")),
):
    cfg = {
        "rule_type": "CONFIGURABLE",
        "description": body.description.strip(),
        "logic": body.logic,
        "conditions": [
            {"field": c.field, "operator": c.operator, "value": str(c.value)}
            for c in body.conditions
        ],
        "updated_by": user.email,
    }
    try:
        async with db.pool.acquire() as c:
            async with c.transaction():
                res = await c.fetchrow(
                    "CALL sp_create_fraud_rule($1, $2, $3, $4, $5, $6::jsonb, NULL)",
                    user.user_id,
                    body.rule_name.strip(),
                    body.severity,
                    body.window_seconds,
                    body.is_enabled,
                    json.dumps(cfg),
                )
                return await _fetch_rule_by_id(c, res["p_rule_id"])
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


@router.put("/rules/{rule_id}", dependencies=[Depends(require_csrf)])
async def update_fraud_rule(
    rule_id: int,
    body: RuleUpdateIn,
    user: AuthenticatedUser = Depends(require_roles("ADMIN")),
):
    try:
        async with db.pool.acquire() as c:
            existing = await _fetch_rule_by_id(c, rule_id)
            if existing is None:
                raise HTTPException(404, detail={"code": "RULE_NOT_FOUND", "message": str(rule_id)})

            is_builtin = existing["rule_code"] in ("VELOCITY_BURST", "LAYERING_CHAIN")
            old_cfg = existing.get("rule_config") or {}
            effective_enabled = body.is_enabled if body.is_enabled is not None else existing["is_enabled"]
            effective_min_count = body.min_count if body.min_count is not None else existing["min_count"]
            effective_min_amount = (
                body.min_amount if body.min_amount is not None else Decimal(str(existing["min_amount"]))
            )
            effective_desc = (
                body.description.strip() if body.description is not None else old_cfg.get("description", "")
            )
            cfg = None

            if is_builtin:
                cfg = {
                    "rule_type": "BUILTIN",
                    "description": effective_desc,
                    "updated_by": user.email,
                }
            else:
                if body.conditions is not None and len(body.conditions) == 0:
                    raise HTTPException(422, detail={"code": "INVALID_INPUT", "message": "conditions cannot be empty"})
                merged_logic = body.logic or old_cfg.get("logic") or "AND"
                merged_conditions = (
                    [{"field": cond.field, "operator": cond.operator, "value": str(cond.value)} for cond in body.conditions]
                    if body.conditions is not None
                    else old_cfg.get("conditions")
                )
                if not merged_conditions:
                    raise HTTPException(422, detail={"code": "INVALID_INPUT", "message": "conditions and logic are required for configurable rules"})
                cfg = {
                    "rule_type": "CONFIGURABLE",
                    "description": effective_desc,
                    "logic": merged_logic,
                    "conditions": merged_conditions,
                    "updated_by": user.email,
                }

            async with c.transaction():
                await c.execute(
                    "CALL sp_update_fraud_rule($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)",
                    user.user_id,
                    rule_id,
                    body.rule_name.strip(),
                    body.severity,
                    body.window_seconds,
                    effective_min_count,
                    effective_min_amount,
                    effective_enabled,
                    json.dumps(cfg) if cfg is not None else None,
                )
                row = await _fetch_rule_by_id(c, rule_id)
                return row
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


@router.patch("/rules/{rule_id}/status", dependencies=[Depends(require_csrf)])
async def toggle_fraud_rule(
    rule_id: int,
    body: RuleStatusIn,
    user: AuthenticatedUser = Depends(require_roles("ADMIN")),
):
    try:
        async with db.pool.acquire() as c:
            async with c.transaction():
                await c.execute(
                    "CALL sp_set_fraud_rule_enabled($1, $2, $3)",
                    user.user_id,
                    rule_id,
                    body.is_enabled,
                )
        return {"rule_id": rule_id, "is_enabled": body.is_enabled}
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


@router.delete("/rules/{rule_id}", dependencies=[Depends(require_csrf)])
async def delete_fraud_rule(
    rule_id: int,
    user: AuthenticatedUser = Depends(require_roles("ADMIN")),
):
    try:
        async with db.pool.acquire() as c:
            async with c.transaction():
                await c.execute(
                    "CALL sp_delete_fraud_rule($1, $2, $3)",
                    user.user_id,
                    rule_id,
                    user.email,
                )
        return {"rule_id": rule_id, "deleted": True}
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


@router.get("/alerts/summary")
async def fraud_alerts_summary(user: AuthenticatedUser = Depends(require_roles("COMPLIANCE_OFFICER"))):
    try:
        async with db.pool.acquire() as c:
            row = await c.fetchrow(
                """SELECT count(*) AS total_alerts,
                          count(*) FILTER (WHERE alert_status = 'OPEN') AS open_alerts,
                          count(*) FILTER (WHERE alert_status = 'CONFIRMED') AS confirmed_alerts,
                          count(*) FILTER (WHERE alert_status = 'DISMISSED') AS dismissed_alerts
                   FROM fraud_alerts"""
            )
        return {
            **dict(row),
            "dismissed_retention_seconds": DISMISSED_ALERT_RETENTION_SECONDS,
        }
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


@router.get("/alerts")
async def fraud_alerts(
    status: str | None = None,
    rule_code: str | None = None,
    search: str | None = None,
    limit: int = Query(200, ge=1, le=500),
    user: AuthenticatedUser = Depends(require_roles("COMPLIANCE_OFFICER")),
):
    q_status = status.strip().upper() if status and status.strip() else None
    q_rule = rule_code.strip().upper() if rule_code and rule_code.strip() else None
    q_search = f"%{search.strip()}%" if search and search.strip() else None
    try:
        async with db.pool.acquire() as c:
            rows = await c.fetch(
                """SELECT a.alert_id, r.rule_code, r.rule_name, r.severity,
                          ac.account_number, c.full_name AS customer_name,
                          a.transaction_id, t.reference_code, t.status AS transaction_status,
                          coalesce((
                              SELECT sum(je.amount) FILTER (WHERE je.entry_type = 'DEBIT')
                              FROM journal_entries je WHERE je.transaction_id = t.transaction_id
                          ), 0)::numeric(15,2) AS transaction_amount,
                          la.currency_code,
                          a.alert_status, a.dismissed_at, a.evidence_data::text AS evidence, a.detected_at
                   FROM fraud_alerts a
                   JOIN fraud_rules r USING (rule_id)
                   JOIN accounts ac USING (account_id)
                   JOIN customers c USING (customer_id)
                   JOIN ledger_accounts la ON la.ledger_account_id = ac.ledger_account_id
                   JOIN transactions t USING (transaction_id)
                   WHERE ($1::text IS NULL OR a.alert_status = $1)
                     AND ($2::text IS NULL OR r.rule_code = $2)
                     AND ($3::text IS NULL OR (
                           ac.account_number ILIKE $3
                        OR c.full_name ILIKE $3
                        OR t.reference_code ILIKE $3
                        OR a.transaction_id::text ILIKE $3
                     ))
                     AND NOT (
                           a.alert_status = 'DISMISSED'
                       AND a.dismissed_at IS NOT NULL
                       AND a.dismissed_at <= now() - make_interval(secs => $5)
                     )
                   ORDER BY a.alert_id DESC
                   LIMIT $4""",
                q_status,
                q_rule,
                q_search,
                limit,
                DISMISSED_ALERT_RETENTION_SECONDS,
            )
        return [
            {
                "alert_id": row["alert_id"],
                "rule_code": row["rule_code"],
                "rule_name": row["rule_name"],
                "severity": row["severity"],
                "account_number": row["account_number"],
                "customer_name": row["customer_name"],
                "transaction_id": str(row["transaction_id"]),
                "reference_code": row["reference_code"],
                "transaction_status": row["transaction_status"],
                "transaction_amount": fmt_money(row["transaction_amount"]),
                "currency_code": row["currency_code"],
                "alert_status": row["alert_status"],
                "dismissed_at": row["dismissed_at"].isoformat() if row["dismissed_at"] else None,
                "evidence": json.loads(row["evidence"]),
                "detected_at": row["detected_at"].isoformat(),
            }
            for row in rows
        ]
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


@router.patch("/alerts/{alert_id}", dependencies=[Depends(require_csrf)])
async def update_fraud_alert(
    alert_id: int,
    body: AlertStatusIn,
    user: AuthenticatedUser = Depends(require_roles("COMPLIANCE_OFFICER")),
):
    target_status = body.alert_status.strip().upper()
    if target_status not in ("OPEN", "DISMISSED", "CONFIRMED"):
        raise HTTPException(
            422,
            detail={"code": "INVALID_ALERT_STATUS", "message": "alert_status must be OPEN, DISMISSED, or CONFIRMED"},
        )
    try:
        async with db.pool.acquire() as c:
            row = await c.fetchrow(
                """UPDATE fraud_alerts
                   SET alert_status = $1::varchar(10),
                       dismissed_at = CASE WHEN $1::varchar(10) = 'DISMISSED' THEN now() ELSE NULL END
                   WHERE alert_id = $2::bigint
                   RETURNING alert_id, alert_status, dismissed_at""",
                target_status,
                alert_id,
            )
            if row is None:
                raise HTTPException(404, detail={"code": "ALERT_NOT_FOUND", "message": str(alert_id)})
        return {
            "alert_id": row["alert_id"],
            "alert_status": row["alert_status"],
            "dismissed_at": row["dismissed_at"].isoformat() if row["dismissed_at"] else None,
        }
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)