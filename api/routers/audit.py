"""routers/audit.py - Auditor-only SHA-256 hash-chain verification and audit event inspection."""
from __future__ import annotations

import json

from fastapi import APIRouter, Depends, HTTPException, Query

import db
from dependencies import AuthenticatedUser, require_roles

router = APIRouter(prefix="/api/v1/audit", tags=["audit"])


@router.get("/verify")
async def audit_verify(user: AuthenticatedUser = Depends(require_roles("AUDITOR"))):
    try:
        async with db.pool.acquire() as c:
            chain = await c.fetchrow(
                "SELECT is_valid, total_records, broken_log_id, error_message, head_hash FROM fn_verify_audit_chain()"
            )
            ledger = await c.fetch("SELECT entry_id, problem FROM fn_verify_ledger_against_audit() LIMIT 100")
        return {"chain": dict(chain), "ledger_problems": [dict(r) for r in ledger]}
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


@router.get("/events")
async def audit_events(
    limit: int = Query(50, ge=1, le=200),
    entity: str | None = None,
    user: AuthenticatedUser = Depends(require_roles("AUDITOR")),
):
    try:
        async with db.pool.acquire() as c:
            rows = await c.fetch(
                """SELECT log_id, entity_name, record_id, action_type,
                          previous_state::text AS previous_state, new_state::text AS new_state,
                          executed_by, recorded_at, previous_hash, current_hash
                   FROM fn_recent_audit_events($1, $2)""",
                limit,
                entity,
            )
        return [
            {
                "log_id": r["log_id"],
                "entity_name": r["entity_name"],
                "record_id": r["record_id"],
                "action_type": r["action_type"],
                "previous_state": json.loads(r["previous_state"]) if r["previous_state"] else None,
                "new_state": json.loads(r["new_state"]) if r["new_state"] else None,
                "executed_by": r["executed_by"],
                "recorded_at": r["recorded_at"].isoformat(),
                "previous_hash": r["previous_hash"],
                "current_hash": r["current_hash"],
            }
            for r in rows
        ]
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)
