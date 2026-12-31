"""routers/dashboards.py - Role-specific dashboards and financial reports."""
from __future__ import annotations

import json
from datetime import date, datetime, time, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query

import db
from dependencies import AuthenticatedUser, require_roles
from routers.accounts import fmt_money

router = APIRouter(prefix="/api/v1", tags=["dashboards"])


def resolve_date_range(days: int, start_date: date | None, end_date: date | None) -> tuple[datetime, datetime]:
    now_utc = datetime.now(timezone.utc)
    if start_date and end_date:
        if start_date > end_date:
            raise HTTPException(422, detail={"code": "INVALID_DATE_RANGE", "message": "start_date must be <= end_date"})
        start_dt = datetime.combine(start_date, time.min, tzinfo=timezone.utc)
        end_dt = datetime.combine(end_date + timedelta(days=1), time.min, tzinfo=timezone.utc)
        return start_dt, end_dt
    start_dt = now_utc - timedelta(days=days)
    end_dt = now_utc + timedelta(seconds=1)
    return start_dt, end_dt


@router.get("/dashboard/customer")
async def customer_dashboard(
    days: int = Query(30, ge=1, le=366),
    start_date: date | None = None,
    end_date: date | None = None,
    user: AuthenticatedUser = Depends(require_roles("CUSTOMER")),
):
    start_dt, end_dt = resolve_date_range(days, start_date, end_date)
    try:
        async with db.pool.acquire() as c:
            accounts = await c.fetch(
                """SELECT v.account_id, v.account_number, v.currency_code, v.status, v.balance,
                          v.single_transfer_limit, v.daily_transfer_limit, a.account_type
                   FROM v_account_balances v
                   JOIN accounts a ON a.account_id = v.account_id
                   JOIN customers cu ON cu.customer_id = v.customer_id
                   WHERE cu.user_id = $1
                   ORDER BY v.account_number""",
                user.user_id,
            )
            totals_by_ccy = await c.fetch(
                """SELECT v.currency_code, count(*) AS account_count,
                          coalesce(sum(v.balance), 0)::numeric(15,2) AS total_balance
                   FROM v_account_balances v
                   JOIN customers cu USING (customer_id)
                   WHERE cu.user_id = $1
                   GROUP BY v.currency_code
                   ORDER BY v.currency_code""",
                user.user_id,
            )
            cashflow = await c.fetch(
                """SELECT la.currency_code,
                          coalesce(sum(je.amount) FILTER (WHERE je.entry_type = 'DEBIT'), 0)::numeric(15,2) AS sent_total,
                          coalesce(sum(je.amount) FILTER (WHERE je.entry_type = 'CREDIT'), 0)::numeric(15,2) AS received_total,
                          count(DISTINCT je.transaction_id) AS tx_count
                   FROM journal_entries je
                   JOIN accounts a ON a.account_id = je.account_id
                   JOIN customers cu ON cu.customer_id = a.customer_id
                   JOIN ledger_accounts la ON la.ledger_account_id = je.ledger_account_id
                   WHERE cu.user_id = $1
                     AND je.created_at >= $2
                     AND je.created_at < $3
                   GROUP BY la.currency_code
                   ORDER BY la.currency_code""",
                user.user_id,
                start_dt,
                end_dt,
            )
            daily_cashflow = await c.fetch(
                """SELECT date_trunc('day', je.created_at AT TIME ZONE 'UTC')::date AS day,
                          la.currency_code,
                          coalesce(sum(je.amount) FILTER (WHERE je.entry_type = 'DEBIT'), 0)::numeric(15,2) AS sent_amount,
                          coalesce(sum(je.amount) FILTER (WHERE je.entry_type = 'CREDIT'), 0)::numeric(15,2) AS received_amount,
                          count(DISTINCT je.transaction_id) AS tx_count
                   FROM journal_entries je
                   JOIN accounts a ON a.account_id = je.account_id
                   JOIN customers cu ON cu.customer_id = a.customer_id
                   JOIN ledger_accounts la ON la.ledger_account_id = je.ledger_account_id
                   WHERE cu.user_id = $1
                     AND je.created_at >= $2
                     AND je.created_at < $3
                   GROUP BY 1, 2
                   ORDER BY 1, 2""",
                user.user_id,
                start_dt,
                end_dt,
            )
            recent_tx = await c.fetch(
                """SELECT t.transaction_id, t.reference_code, t.transaction_type, t.status, t.description,
                          t.created_at, a.account_number, je.entry_type, je.amount, la.currency_code
                   FROM journal_entries je
                   JOIN transactions t USING (transaction_id)
                   JOIN accounts a ON a.account_id = je.account_id
                   JOIN customers cu ON cu.customer_id = a.customer_id
                   JOIN ledger_accounts la ON la.ledger_account_id = je.ledger_account_id
                   WHERE cu.user_id = $1
                   ORDER BY je.created_at DESC, je.entry_id DESC
                   LIMIT 12""",
                user.user_id,
            )
        return {
            "range": {"start": start_dt.isoformat(), "end": end_dt.isoformat(), "days": days},
            "owned_accounts_count": len(accounts),
            "balances_by_currency": [
                {
                    "currency_code": r["currency_code"],
                    "account_count": r["account_count"],
                    "total_balance": fmt_money(r["total_balance"]),
                }
                for r in totals_by_ccy
            ],
            "accounts": [
                {
                    "account_id": str(r["account_id"]),
                    "account_number": r["account_number"],
                    "account_type": r["account_type"],
                    "currency_code": r["currency_code"],
                    "status": r["status"],
                    "balance": fmt_money(r["balance"]),
                    "single_transfer_limit": fmt_money(r["single_transfer_limit"]),
                    "daily_transfer_limit": fmt_money(r["daily_transfer_limit"]),
                }
                for r in accounts
            ],
            "period_cashflow": [
                {
                    "currency_code": r["currency_code"],
                    "sent_total": fmt_money(r["sent_total"]),
                    "received_total": fmt_money(r["received_total"]),
                    "tx_count": r["tx_count"],
                }
                for r in cashflow
            ],
            "daily_cashflow": [
                {
                    "day": r["day"].isoformat(),
                    "currency_code": r["currency_code"],
                    "sent_amount": fmt_money(r["sent_amount"]),
                    "received_amount": fmt_money(r["received_amount"]),
                    "tx_count": r["tx_count"],
                }
                for r in daily_cashflow
            ],
            "recent_activity": [
                {
                    "transaction_id": str(r["transaction_id"]),
                    "reference_code": r["reference_code"],
                    "transaction_type": r["transaction_type"],
                    "status": r["status"],
                    "description": r["description"],
                    "created_at": r["created_at"].isoformat(),
                    "account_number": r["account_number"],
                    "entry_type": r["entry_type"],
                    "amount": fmt_money(r["amount"]),
                    "currency_code": r["currency_code"],
                }
                for r in recent_tx
            ],
        }
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


@router.get("/dashboard/teller")
async def teller_dashboard(
    days: int = Query(30, ge=1, le=366),
    start_date: date | None = None,
    end_date: date | None = None,
    user: AuthenticatedUser = Depends(require_roles("TELLER")),
):
    start_dt, end_dt = resolve_date_range(days, start_date, end_date)
    try:
        async with db.pool.acquire() as c:
            summary_by_ccy = await c.fetch(
                """SELECT la.currency_code,
                          count(DISTINCT t.transaction_id) AS deposit_count,
                          coalesce(sum(je.amount), 0)::numeric(15,2) AS deposit_volume
                   FROM transactions t
                   JOIN journal_entries je ON je.transaction_id = t.transaction_id AND je.account_id IS NOT NULL
                   JOIN ledger_accounts la ON la.ledger_account_id = je.ledger_account_id
                   WHERE t.transaction_type = 'DEPOSIT'
                     AND t.created_by = $1
                     AND t.created_at >= $2
                     AND t.created_at < $3
                   GROUP BY la.currency_code
                   ORDER BY la.currency_code""",
                user.user_id,
                start_dt,
                end_dt,
            )
            acct_counts = await c.fetchrow(
                """SELECT count(*) AS total_accounts,
                          count(*) FILTER (WHERE status = 'ACTIVE') AS active_accounts,
                          count(*) FILTER (WHERE status = 'FROZEN') AS frozen_accounts
                   FROM accounts"""
            )
            daily_deposits = await c.fetch(
                """SELECT date_trunc('day', t.created_at AT TIME ZONE 'UTC')::date AS day,
                          la.currency_code,
                          count(DISTINCT t.transaction_id) AS deposit_count,
                          coalesce(sum(je.amount), 0)::numeric(15,2) AS deposit_volume
                   FROM transactions t
                   JOIN journal_entries je ON je.transaction_id = t.transaction_id AND je.account_id IS NOT NULL
                   JOIN ledger_accounts la ON la.ledger_account_id = je.ledger_account_id
                   WHERE t.transaction_type = 'DEPOSIT'
                     AND t.created_by = $1
                     AND t.created_at >= $2
                     AND t.created_at < $3
                   GROUP BY 1, 2
                   ORDER BY 1, 2""",
                user.user_id,
                start_dt,
                end_dt,
            )
            recent_deposits = await c.fetch(
                """SELECT t.transaction_id, t.reference_code, t.status, t.description, t.created_at,
                          a.account_number, cu.full_name AS customer_name,
                          la.currency_code, je.amount
                   FROM transactions t
                   JOIN journal_entries je ON je.transaction_id = t.transaction_id AND je.account_id IS NOT NULL
                   JOIN accounts a ON a.account_id = je.account_id
                   JOIN customers cu ON cu.customer_id = a.customer_id
                   JOIN ledger_accounts la ON la.ledger_account_id = je.ledger_account_id
                   WHERE t.transaction_type = 'DEPOSIT'
                     AND t.created_by = $1
                   ORDER BY t.created_at DESC, t.transaction_id DESC
                   LIMIT 15""",
                user.user_id,
            )
        return {
            "range": {"start": start_dt.isoformat(), "end": end_dt.isoformat(), "days": days},
            "accounts": dict(acct_counts),
            "deposit_summary_by_currency": [
                {
                    "currency_code": r["currency_code"],
                    "deposit_count": r["deposit_count"],
                    "deposit_volume": fmt_money(r["deposit_volume"]),
                }
                for r in summary_by_ccy
            ],
            "daily_deposits": [
                {
                    "day": r["day"].isoformat(),
                    "currency_code": r["currency_code"],
                    "deposit_count": r["deposit_count"],
                    "deposit_volume": fmt_money(r["deposit_volume"]),
                }
                for r in daily_deposits
            ],
            "recent_deposits": [
                {
                    "transaction_id": str(r["transaction_id"]),
                    "reference_code": r["reference_code"],
                    "status": r["status"],
                    "description": r["description"],
                    "created_at": r["created_at"].isoformat(),
                    "account_number": r["account_number"],
                    "customer_name": r["customer_name"],
                    "currency_code": r["currency_code"],
                    "amount": fmt_money(r["amount"]),
                }
                for r in recent_deposits
            ],
        }
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


async def _build_admin_overview(days: int, start_date: date | None, end_date: date | None) -> dict:
    start_dt, end_dt = resolve_date_range(days, start_date, end_date)
    async with db.pool.acquire() as c:
        tx_summary = await c.fetchrow(
            """SELECT count(*) AS total_transactions,
                      count(*) FILTER (WHERE status = 'POSTED') AS posted_count,
                      count(*) FILTER (WHERE status = 'REVERSED') AS reversed_count
               FROM transactions
               WHERE created_at >= $1 AND created_at < $2""",
            start_dt,
            end_dt,
        )
        vol_by_ccy = await c.fetch(
            """SELECT la.currency_code,
                      coalesce(sum(je.amount) FILTER (WHERE je.entry_type = 'DEBIT'), 0)::numeric(15,2) AS volume,
                      count(DISTINCT je.transaction_id) AS tx_count
               FROM journal_entries je
               JOIN ledger_accounts la USING (ledger_account_id)
               WHERE je.created_at >= $1 AND je.created_at < $2
               GROUP BY la.currency_code
               ORDER BY la.currency_code""",
            start_dt,
            end_dt,
        )
        acct_summary = await c.fetchrow(
            """SELECT count(*) AS total_accounts,
                      count(*) FILTER (WHERE status = 'ACTIVE') AS active_accounts,
                      count(*) FILTER (WHERE status = 'FROZEN') AS frozen_accounts,
                      count(*) FILTER (WHERE status = 'CLOSED') AS closed_accounts
               FROM accounts"""
        )
        chain = await c.fetchrow(
            "SELECT is_valid, total_records FROM fn_verify_audit_chain()"
        )
        ledger_problem_count = await c.fetchval("SELECT count(*) FROM fn_verify_ledger_against_audit()")
        open_alerts = await c.fetchval("SELECT count(*) FROM fraud_alerts WHERE alert_status = 'OPEN'")
        daily_rows = await c.fetch(
            """SELECT date_trunc('day', je.created_at AT TIME ZONE 'UTC')::date AS day,
                      la.currency_code,
                      count(DISTINCT je.transaction_id) AS tx_count,
                      coalesce(sum(je.amount) FILTER (WHERE je.entry_type = 'DEBIT'), 0)::numeric(15,2) AS volume,
                      coalesce(sum(je.amount) FILTER (WHERE je.entry_type = 'DEBIT' AND t.transaction_type = 'TRANSFER'), 0)::numeric(15,2) AS transfer_volume,
                      coalesce(sum(je.amount) FILTER (WHERE je.entry_type = 'DEBIT' AND t.transaction_type = 'DEPOSIT'), 0)::numeric(15,2) AS deposit_volume
               FROM journal_entries je
               JOIN transactions t USING (transaction_id)
               JOIN ledger_accounts la USING (ledger_account_id)
               WHERE je.created_at >= $1 AND je.created_at < $2
               GROUP BY 1, 2
               ORDER BY 1, 2""",
            start_dt,
            end_dt,
        )
        status_dist = await c.fetch(
            """SELECT status, count(*) AS count
               FROM transactions
               WHERE created_at >= $1 AND created_at < $2
               GROUP BY status ORDER BY status""",
            start_dt,
            end_dt,
        )
        type_dist = await c.fetch(
            """SELECT transaction_type, count(*) AS count
               FROM transactions
               WHERE created_at >= $1 AND created_at < $2
               GROUP BY transaction_type ORDER BY transaction_type""",
            start_dt,
            end_dt,
        )
        entry_dist = await c.fetch(
            """SELECT je.entry_type, la.currency_code, count(*) AS count, sum(je.amount)::numeric(15,2) AS total
               FROM journal_entries je
               JOIN ledger_accounts la USING (ledger_account_id)
               WHERE je.created_at >= $1 AND je.created_at < $2
               GROUP BY je.entry_type, la.currency_code
               ORDER BY la.currency_code, je.entry_type""",
            start_dt,
            end_dt,
        )
        recent_reversals = await c.fetchval(
            "SELECT count(*) FROM transaction_reversals WHERE reversed_at >= $1 AND reversed_at < $2",
            start_dt,
            end_dt,
        )

    total_tx = tx_summary["total_transactions"] or 0
    posted_tx = tx_summary["posted_count"] or 0
    success_rate = f"{((posted_tx / total_tx) * 100):.2f}" if total_tx > 0 else "100.00"

    return {
        "range": {"start": start_dt.isoformat(), "end": end_dt.isoformat(), "days": days},
        "kpis": {
            "total_transactions": total_tx,
            "posted_transactions": posted_tx,
            "reversed_transactions": tx_summary["reversed_count"] or 0,
            "success_rate_pct": success_rate,
            "volume_by_currency": [
                {"currency_code": r["currency_code"], "volume": fmt_money(r["volume"]), "tx_count": r["tx_count"]}
                for r in vol_by_ccy
            ],
            "accounts": dict(acct_summary),
            "open_alerts": open_alerts,
            "recent_reversals": recent_reversals,
            "ledger_integrity": {
                "is_valid": bool(chain["is_valid"]) and ledger_problem_count == 0,
                "chain_valid": bool(chain["is_valid"]),
                "ledger_problems": ledger_problem_count,
                "audit_records": chain["total_records"],
            },
        },
        "daily_activity": [
            {
                "day": r["day"].isoformat(),
                "currency_code": r["currency_code"],
                "tx_count": r["tx_count"],
                "volume": fmt_money(r["volume"]),
                "transfer_volume": fmt_money(r["transfer_volume"]),
                "deposit_volume": fmt_money(r["deposit_volume"]),
            }
            for r in daily_rows
        ],
        "distributions": {
            "by_status": [dict(r) for r in status_dist],
            "by_type": [dict(r) for r in type_dist],
            "by_entry_type": [
                {
                    "entry_type": r["entry_type"],
                    "currency_code": r["currency_code"],
                    "count": r["count"],
                    "total": fmt_money(r["total"]),
                }
                for r in entry_dist
            ],
        },
    }


@router.get("/dashboard/admin")
async def admin_dashboard(
    days: int = Query(30, ge=1, le=366),
    start_date: date | None = None,
    end_date: date | None = None,
    user: AuthenticatedUser = Depends(require_roles("ADMIN")),
):
    try:
        return await _build_admin_overview(days, start_date, end_date)
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


@router.get("/dashboard/overview")
async def dashboard_overview(
    days: int = Query(30, ge=1, le=366),
    start_date: date | None = None,
    end_date: date | None = None,
    user: AuthenticatedUser = Depends(require_roles("ADMIN")),
):
    try:
        return await _build_admin_overview(days, start_date, end_date)
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


@router.get("/dashboard/compliance")
async def compliance_dashboard(
    days: int = Query(30, ge=1, le=366),
    start_date: date | None = None,
    end_date: date | None = None,
    user: AuthenticatedUser = Depends(require_roles("COMPLIANCE_OFFICER")),
):
    start_dt, end_dt = resolve_date_range(days, start_date, end_date)
    try:
        async with db.pool.acquire() as c:
            summary = await c.fetchrow(
                """SELECT count(*) AS total_alerts,
                          count(*) FILTER (WHERE alert_status = 'OPEN') AS open_alerts,
                          count(*) FILTER (WHERE alert_status = 'DISMISSED') AS dismissed_alerts,
                          count(*) FILTER (WHERE alert_status = 'CONFIRMED') AS confirmed_alerts,
                          max(detected_at) AS last_detected_at
                   FROM fraud_alerts"""
            )
            by_rule = await c.fetch(
                """SELECT fr.rule_code, fr.rule_name, fr.severity, fr.is_enabled,
                          count(fa.alert_id) AS total_alerts,
                          count(fa.alert_id) FILTER (WHERE fa.alert_status = 'OPEN') AS open_alerts,
                          count(fa.alert_id) FILTER (WHERE fa.alert_status = 'CONFIRMED') AS confirmed_alerts,
                          count(fa.alert_id) FILTER (WHERE fa.alert_status = 'DISMISSED') AS dismissed_alerts
                   FROM fraud_rules fr
                   LEFT JOIN fraud_alerts fa USING (rule_id)
                   GROUP BY fr.rule_id
                   ORDER BY fr.rule_id"""
            )
            flagged_accounts = await c.fetch(
                """SELECT a.account_number, c.full_name, la.currency_code, a.status AS account_status,
                          c.risk_score,
                          count(fa.alert_id) AS total_alerts,
                          count(fa.alert_id) FILTER (WHERE fa.alert_status = 'OPEN') AS open_alerts,
                          max(fa.detected_at) AS latest_alert_at
                   FROM fraud_alerts fa
                   JOIN accounts a USING (account_id)
                   JOIN customers c USING (customer_id)
                   JOIN ledger_accounts la USING (ledger_account_id)
                   GROUP BY a.account_id, a.account_number, c.full_name, la.currency_code, a.status, c.risk_score
                   ORDER BY open_alerts DESC, latest_alert_at DESC
                   LIMIT 10"""
            )
            recent_detections = await c.fetch(
                """SELECT fa.alert_id, fr.rule_code, fr.rule_name, fr.severity,
                          a.account_number, c.full_name AS customer_name,
                          fa.transaction_id, t.reference_code, t.status AS transaction_status,
                          fa.alert_status, fa.detected_at
                   FROM fraud_alerts fa
                   JOIN fraud_rules fr USING (rule_id)
                   JOIN accounts a USING (account_id)
                   JOIN customers c USING (customer_id)
                   JOIN transactions t USING (transaction_id)
                   ORDER BY fa.alert_id DESC
                   LIMIT 10"""
            )
            daily_detections = await c.fetch(
                """SELECT date_trunc('day', fa.detected_at AT TIME ZONE 'UTC')::date AS day,
                          count(*) AS total_alerts,
                          count(*) FILTER (WHERE fr.rule_code = 'VELOCITY_BURST') AS velocity_alerts,
                          count(*) FILTER (WHERE fr.rule_code = 'LAYERING_CHAIN') AS layering_alerts
                   FROM fraud_alerts fa
                   JOIN fraud_rules fr USING (rule_id)
                   WHERE fa.detected_at >= $1 AND fa.detected_at < $2
                   GROUP BY 1
                   ORDER BY 1""",
                start_dt,
                end_dt,
            )
        return {
            "range": {"start": start_dt.isoformat(), "end": end_dt.isoformat(), "days": days},
            "summary": {
                "total_alerts": summary["total_alerts"],
                "open_alerts": summary["open_alerts"],
                "dismissed_alerts": summary["dismissed_alerts"],
                "confirmed_alerts": summary["confirmed_alerts"],
                "accounts_requiring_investigation": sum(1 for r in flagged_accounts if r["open_alerts"] > 0),
                "last_detected_at": summary["last_detected_at"].isoformat() if summary["last_detected_at"] else None,
            },
            "alerts_by_rule": [dict(r) for r in by_rule],
            "flagged_accounts": [
                {
                    "account_number": r["account_number"],
                    "full_name": r["full_name"],
                    "currency_code": r["currency_code"],
                    "account_status": r["account_status"],
                    "risk_score": fmt_money(r["risk_score"]),
                    "total_alerts": r["total_alerts"],
                    "open_alerts": r["open_alerts"],
                    "latest_alert_at": r["latest_alert_at"].isoformat(),
                }
                for r in flagged_accounts
            ],
            "recent_detections": [
                {
                    "alert_id": r["alert_id"],
                    "rule_code": r["rule_code"],
                    "rule_name": r["rule_name"],
                    "severity": r["severity"],
                    "account_number": r["account_number"],
                    "customer_name": r["customer_name"],
                    "transaction_id": str(r["transaction_id"]),
                    "reference_code": r["reference_code"],
                    "transaction_status": r["transaction_status"],
                    "alert_status": r["alert_status"],
                    "detected_at": r["detected_at"].isoformat(),
                }
                for r in recent_detections
            ],
            "daily_detections": [
                {
                    "day": r["day"].isoformat(),
                    "total_alerts": r["total_alerts"],
                    "velocity_alerts": r["velocity_alerts"],
                    "layering_alerts": r["layering_alerts"],
                }
                for r in daily_detections
            ],
        }
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


@router.get("/dashboard/auditor")
async def auditor_dashboard(user: AuthenticatedUser = Depends(require_roles("AUDITOR"))):
    try:
        async with db.pool.acquire() as c:
            chain = await c.fetchrow(
                "SELECT is_valid, total_records, broken_log_id, error_message, head_hash FROM fn_verify_audit_chain()"
            )
            ledger_problems = await c.fetch("SELECT entry_id, problem FROM fn_verify_ledger_against_audit() LIMIT 100")
            events = await c.fetch(
                """SELECT log_id, entity_name, record_id, action_type,
                          previous_state::text AS previous_state, new_state::text AS new_state,
                          executed_by, recorded_at, previous_hash, current_hash
                   FROM fn_recent_audit_events(20, NULL)"""
            )
        return {
            "chain": dict(chain),
            "ledger_problems": [dict(r) for r in ledger_problems],
            "recent_events": [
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
                for r in events
            ],
        }
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


@router.get("/reports/summary")
async def reports_summary(
    days: int = Query(30, ge=1, le=366),
    user: AuthenticatedUser = Depends(require_roles("ADMIN", "COMPLIANCE_OFFICER")),
):
    can_see_alerts = user.has_role("COMPLIANCE_OFFICER")
    try:
        async with db.pool.acquire() as c:
            reconciliation = await c.fetch(
                """WITH vault AS (
                       SELECT la.currency_code,
                              coalesce(sum(CASE je.entry_type WHEN 'DEBIT' THEN je.amount ELSE -je.amount END), 0)::numeric(15,2) AS vault_net_debits
                       FROM journal_entries je
                       JOIN ledger_accounts la USING (ledger_account_id)
                       WHERE la.account_code LIKE '1000-%'
                       GROUP BY la.currency_code
                   ),
                   cust AS (
                       SELECT currency_code,
                              count(*) AS account_count,
                              coalesce(sum(balance), 0)::numeric(15,2) AS customer_liabilities
                       FROM v_account_balances
                       GROUP BY currency_code
                   )
                   SELECT c.currency_code, c.account_count, c.customer_liabilities,
                          coalesce(v.vault_net_debits, 0)::numeric(15,2) AS vault_cash_assets,
                          (c.customer_liabilities - coalesce(v.vault_net_debits, 0))::numeric(15,2) AS variance
                   FROM cust c
                   LEFT JOIN vault v USING (currency_code)
                   ORDER BY c.currency_code"""
            )
            tx_breakdown = await c.fetch(
                """SELECT t.transaction_type, t.status, la.currency_code,
                          count(DISTINCT t.transaction_id) AS tx_count,
                          coalesce(sum(je.amount) FILTER (WHERE je.entry_type = 'DEBIT'), 0)::numeric(15,2) AS total_amount
                   FROM transactions t
                   JOIN journal_entries je USING (transaction_id)
                   JOIN ledger_accounts la USING (ledger_account_id)
                   WHERE t.created_at >= now() - make_interval(days => $1)
                   GROUP BY t.transaction_type, t.status, la.currency_code
                   ORDER BY la.currency_code, t.transaction_type, t.status""",
                days,
            )
            top_accounts = await c.fetch(
                """SELECT account_number, full_name, currency_code, status, balance,
                          single_transfer_limit, daily_transfer_limit
                   FROM v_account_balances
                   ORDER BY balance DESC, account_number
                   LIMIT 15"""
            )
            alert_breakdown = []
            if can_see_alerts:
                alert_breakdown = await c.fetch(
                    """SELECT fr.rule_code, fr.severity, fa.alert_status, count(*) AS count
                       FROM fraud_alerts fa
                       JOIN fraud_rules fr USING (rule_id)
                       GROUP BY fr.rule_code, fr.severity, fa.alert_status
                       ORDER BY fr.rule_code, fa.alert_status"""
                )
        return {
            "days": days,
            "reconciliation": [
                {
                    "currency_code": r["currency_code"],
                    "account_count": r["account_count"],
                    "customer_liabilities": fmt_money(r["customer_liabilities"]),
                    "vault_cash_assets": fmt_money(r["vault_cash_assets"]),
                    "variance": fmt_money(r["variance"]),
                    "balanced": r["variance"] == 0,
                }
                for r in reconciliation
            ],
            "transaction_breakdown": [
                {
                    "transaction_type": r["transaction_type"],
                    "status": r["status"],
                    "currency_code": r["currency_code"],
                    "tx_count": r["tx_count"],
                    "total_amount": fmt_money(r["total_amount"]),
                }
                for r in tx_breakdown
            ],
            "top_accounts": [
                {
                    "account_number": r["account_number"],
                    "full_name": r["full_name"],
                    "currency_code": r["currency_code"],
                    "status": r["status"],
                    "balance": fmt_money(r["balance"]),
                    "single_transfer_limit": fmt_money(r["single_transfer_limit"]),
                    "daily_transfer_limit": fmt_money(r["daily_transfer_limit"]),
                }
                for r in top_accounts
            ],
            "alert_breakdown": [dict(r) for r in alert_breakdown],
        }
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)
