"""routers/money.py - Deposits, transfers, reversals, and role-scoped transaction browsing."""
from __future__ import annotations

import json
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel, Field, field_validator

import db
from dependencies import AuthenticatedUser, require_csrf, require_roles
from routers.accounts import fmt_money

router = APIRouter(prefix="/api/v1", tags=["money"])

MAX_AMOUNT = Decimal("999999999999.99")


def _validate_money(v: Decimal) -> Decimal:
    if v <= 0 or v > MAX_AMOUNT:
        raise ValueError("amount must be between 0.01 and 999,999,999,999.99")
    exp = v.as_tuple().exponent
    if not isinstance(exp, int) or exp < -2:
        raise ValueError("amount cannot have more than 2 decimal places")
    return v.quantize(Decimal("0.01"))


class DepositIn(BaseModel):
    account_number: str = Field(..., min_length=3, max_length=32)
    amount: Decimal = Field(..., gt=0)
    description: str = Field(default="Cash deposit", max_length=255)

    @field_validator("amount")
    @classmethod
    def check_amount(cls, v: Decimal) -> Decimal:
        return _validate_money(v)


class TransferIn(BaseModel):
    sender_account: str = Field(..., min_length=3, max_length=32)
    receiver_account: str = Field(..., min_length=3, max_length=32)
    amount: Decimal = Field(..., gt=0)
    description: str = Field(default="", max_length=255)

    @field_validator("amount")
    @classmethod
    def check_amount(cls, v: Decimal) -> Decimal:
        return _validate_money(v)


class ReverseIn(BaseModel):
    reason: str = Field(..., min_length=3, max_length=500)

    @field_validator("reason")
    @classmethod
    def check_reason(cls, v: str) -> str:
        cleaned = v.strip()
        if len(cleaned) < 3:
            raise ValueError("reversal reason must be at least 3 characters")
        return cleaned


async def _current_status(c, tx_id) -> str:
    return await c.fetchval("SELECT status FROM transactions WHERE transaction_id = $1", tx_id)


@router.post("/deposits", status_code=201, dependencies=[Depends(require_csrf)])
async def deposit(
    body: DepositIn,
    idempotency_key: str = Header(..., alias="Idempotency-Key", min_length=8, max_length=128),
    user: AuthenticatedUser = Depends(require_roles("TELLER", "ADMIN")),
):
    async with db.pool.acquire() as c:
        try:
            r = await c.fetchrow(
                "CALL sp_deposit_funds($1, $2, $3, $4, $5, NULL)",
                await db.account_id(c, body.account_number.strip()),
                body.amount,
                user.user_id,
                idempotency_key,
                body.description.strip(),
            )
            tx = r["p_transaction_id"]
            return {"transaction_id": str(tx), "status": await _current_status(c, tx)}
        except Exception as e:
            if isinstance(e, HTTPException):
                raise
            raise db.to_http(e)


@router.get("/deposits/recent")
async def recent_deposits(
    limit: int = Query(25, ge=1, le=100),
    user: AuthenticatedUser = Depends(require_roles("TELLER", "ADMIN")),
):
    is_admin = user.has_role("ADMIN")
    created_by_filter = None if is_admin else user.user_id
    try:
        async with db.pool.acquire() as c:
            rows = await c.fetch(
                """SELECT t.transaction_id, t.reference_code, t.status, t.description, t.created_at,
                          u.email AS created_by_email,
                          a.account_number, c.full_name AS customer_name,
                          la.currency_code, je.amount
                   FROM transactions t
                   JOIN users u ON u.user_id = t.created_by
                   JOIN journal_entries je ON je.transaction_id = t.transaction_id AND je.account_id IS NOT NULL
                   JOIN accounts a ON a.account_id = je.account_id
                   JOIN customers c ON c.customer_id = a.customer_id
                   JOIN ledger_accounts la ON la.ledger_account_id = je.ledger_account_id
                   WHERE t.transaction_type = 'DEPOSIT'
                     AND ($1::uuid IS NULL OR t.created_by = $1)
                   ORDER BY t.created_at DESC, t.transaction_id DESC
                   LIMIT $2""",
                created_by_filter,
                limit,
            )
        return [
            {
                "transaction_id": str(r["transaction_id"]),
                "reference_code": r["reference_code"],
                "status": r["status"],
                "description": r["description"],
                "created_at": r["created_at"].isoformat(),
                "created_by_email": r["created_by_email"],
                "account_number": r["account_number"],
                "customer_name": r["customer_name"],
                "currency_code": r["currency_code"],
                "amount": fmt_money(r["amount"]),
            }
            for r in rows
        ]
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


@router.post("/transfers", dependencies=[Depends(require_csrf)])
async def transfer(
    body: TransferIn,
    idempotency_key: str = Header(..., alias="Idempotency-Key", min_length=8, max_length=128),
    user: AuthenticatedUser = Depends(require_roles("CUSTOMER")),
):
    sender_num = body.sender_account.strip()
    receiver_num = body.receiver_account.strip()
    async with db.pool.acquire() as c:
        try:
            # Verify sender ownership directly in SQL; return 404 to hide other customers' accounts
            sender_id = await c.fetchval(
                """SELECT a.account_id
                   FROM accounts a
                   JOIN customers c USING (customer_id)
                   WHERE a.account_number = $1 AND c.user_id = $2""",
                sender_num,
                user.user_id,
            )
            if sender_id is None:
                raise HTTPException(404, detail={"code": "ACCOUNT_NOT_FOUND", "message": sender_num})

            receiver_id = await db.account_id(c, receiver_num)
            r = await c.fetchrow(
                "CALL sp_execute_transfer($1, $2, $3, $4, $5, $6, NULL)",
                sender_id,
                receiver_id,
                body.amount,
                user.user_id,
                idempotency_key,
                body.description.strip(),
            )
            tx = r["p_transaction_id"]
            return {"transaction_id": str(tx), "status": await _current_status(c, tx)}
        except Exception as e:
            if isinstance(e, HTTPException):
                raise
            raise db.to_http(e)


@router.post("/transfers/{tx_id}/reverse", dependencies=[Depends(require_csrf)])
async def reverse(
    tx_id: UUID,
    body: ReverseIn,
    user: AuthenticatedUser = Depends(require_roles("ADMIN", "COMPLIANCE_OFFICER")),
):
    async with db.pool.acquire() as c:
        try:
            r = await c.fetchrow(
                "CALL sp_reverse_transaction($1, $2, $3, NULL)",
                tx_id,
                body.reason,
                user.user_id,
            )
        except Exception as e:
            if isinstance(e, HTTPException):
                raise
            raise db.to_http(e)
    return {"reversal_transaction_id": str(r["p_reversal_transaction_id"])}


@router.get("/transactions")
async def list_transactions(
    search: str | None = None,
    tx_type: str | None = None,
    status: str | None = None,
    account_number: str | None = None,
    currency_code: str | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
    sort_by: str = Query("created_at", pattern="^(created_at|amount|reference_code|status|transaction_type)$"),
    sort_dir: str = Query("desc", pattern="^(asc|desc)$"),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    user: AuthenticatedUser = Depends(require_roles("CUSTOMER", "TELLER", "ADMIN", "COMPLIANCE_OFFICER")),
):
    is_staff = user.has_any("TELLER", "ADMIN", "COMPLIANCE_OFFICER")
    owner_uid = None if is_staff else user.user_id
    can_see_fraud = user.has_role("COMPLIANCE_OFFICER")

    try:
        start_dt = datetime.combine(start_date, time.min, tzinfo=timezone.utc) if start_date else None
        end_dt = datetime.combine(end_date + timedelta(days=1), time.min, tzinfo=timezone.utc) if end_date else None
        if start_dt and end_dt and start_dt >= end_dt:
            raise HTTPException(422, detail={"code": "INVALID_DATE_RANGE", "message": "start_date must be <= end_date"})

        sort_col_map = {
            "created_at": "t.created_at",
            "amount": "t.amount",
            "reference_code": "t.reference_code",
            "status": "t.status",
            "transaction_type": "t.transaction_type",
        }
        order_expr = f"{sort_col_map[sort_by]} {'ASC' if sort_dir == 'asc' else 'DESC'}, t.transaction_id DESC"
        offset = (page - 1) * page_size
        q_search = f"%{search.strip()}%" if search and search.strip() else None

        # Customer ownership is pushed directly into SQL before pagination.
        base_cte = """
        WITH scoped_tx AS (
            SELECT DISTINCT t.transaction_id
            FROM transactions t
            LEFT JOIN journal_entries je_f ON je_f.transaction_id = t.transaction_id
            LEFT JOIN accounts a_f ON a_f.account_id = je_f.account_id
            LEFT JOIN customers c_f ON c_f.customer_id = a_f.customer_id
            WHERE ($8::uuid IS NULL OR c_f.user_id = $8)
        ),
        tx_agg AS (
            SELECT t.transaction_id,
                   t.reference_code,
                   t.transaction_type,
                   t.status,
                   t.description,
                   t.created_at,
                   u.email AS created_by_email,
                   coalesce(sum(je.amount) FILTER (WHERE je.entry_type = 'DEBIT'), 0)::numeric(15,2) AS amount,
                   min(la.currency_code) AS currency_code,
                   min(a.account_number) FILTER (WHERE je.entry_type = 'DEBIT' AND je.account_id IS NOT NULL) AS from_account,
                   min(a.account_number) FILTER (WHERE je.entry_type = 'CREDIT' AND je.account_id IS NOT NULL) AS to_account,
                   array_remove(array_agg(DISTINCT a.account_number), NULL) AS accounts_touched,
                   count(DISTINCT fa.alert_id) AS alert_count,
                   max(CASE fr.severity WHEN 'HIGH' THEN 3 WHEN 'MEDIUM' THEN 2 WHEN 'LOW' THEN 1 ELSE 0 END) AS max_sev_rank,
                   max(c.risk_score) AS max_customer_risk_score
            FROM scoped_tx s
            JOIN transactions t USING (transaction_id)
            JOIN users u ON u.user_id = t.created_by
            LEFT JOIN journal_entries je ON je.transaction_id = t.transaction_id
            LEFT JOIN ledger_accounts la ON la.ledger_account_id = je.ledger_account_id
            LEFT JOIN accounts a ON a.account_id = je.account_id
            LEFT JOIN customers c ON c.customer_id = a.customer_id
            LEFT JOIN fraud_alerts fa ON fa.transaction_id = t.transaction_id
            LEFT JOIN fraud_rules fr ON fr.rule_id = fa.rule_id
            GROUP BY t.transaction_id, t.reference_code, t.transaction_type, t.status, t.description, t.created_at, u.email
        )
        """
        where_clause = """
        WHERE ($1::text IS NULL OR transaction_type = $1)
          AND ($2::text IS NULL OR status = $2)
          AND ($3::text IS NULL OR currency_code = $3)
          AND ($4::text IS NULL OR $4 = ANY(accounts_touched))
          AND ($5::timestamptz IS NULL OR created_at >= $5)
          AND ($6::timestamptz IS NULL OR created_at < $6)
          AND ($7::text IS NULL OR (
                reference_code ILIKE $7
             OR transaction_id::text ILIKE $7
             OR coalesce(description, '') ILIKE $7
             OR coalesce(from_account, '') ILIKE $7
             OR coalesce(to_account, '') ILIKE $7
             OR ($8::uuid IS NULL AND created_by_email ILIKE $7)
          ))
        """
        async with db.pool.acquire() as c:
            total = await c.fetchval(
                f"{base_cte} SELECT count(*) FROM tx_agg {where_clause}",
                tx_type, status, currency_code, account_number, start_dt, end_dt, q_search, owner_uid,
            )
            rows = await c.fetch(
                f"""{base_cte}
                SELECT transaction_id, reference_code, transaction_type, status, description, created_at,
                       created_by_email, amount, currency_code, from_account, to_account, alert_count,
                       max_sev_rank, max_customer_risk_score
                FROM tx_agg t
                {where_clause}
                ORDER BY {order_expr}
                LIMIT $9 OFFSET $10""",
                tx_type, status, currency_code, account_number, start_dt, end_dt, q_search, owner_uid, page_size, offset,
            )
        sev_map = {3: "HIGH", 2: "MEDIUM", 1: "LOW"}
        return {
            "total": total,
            "page": page,
            "page_size": page_size,
            "items": [
                {
                    "transaction_id": str(r["transaction_id"]),
                    "reference_code": r["reference_code"],
                    "transaction_type": r["transaction_type"],
                    "status": r["status"],
                    "description": r["description"],
                    "created_at": r["created_at"].isoformat(),
                    "created_by_email": r["created_by_email"] if is_staff else None,
                    "amount": fmt_money(r["amount"]),
                    "currency_code": r["currency_code"],
                    "from_account": r["from_account"],
                    "to_account": r["to_account"],
                    "alert_count": r["alert_count"] if can_see_fraud else 0,
                    "alert_severity": sev_map.get(r["max_sev_rank"]) if can_see_fraud else None,
                    "customer_risk_score": fmt_money(r["max_customer_risk_score"]) if (can_see_fraud and r["max_customer_risk_score"] is not None) else None,
                }
                for r in rows
            ],
        }
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


@router.get("/transactions/{tx_id}")
async def transaction_detail(
    tx_id: UUID,
    user: AuthenticatedUser = Depends(require_roles("CUSTOMER", "TELLER", "ADMIN", "COMPLIANCE_OFFICER")),
):
    is_staff = user.has_any("TELLER", "ADMIN", "COMPLIANCE_OFFICER")
    owner_uid = None if is_staff else user.user_id
    can_see_fraud = user.has_role("COMPLIANCE_OFFICER")
    try:
        async with db.pool.acquire() as c:
            tx = await c.fetchrow(
                """SELECT t.transaction_id, t.reference_code, t.transaction_type, t.status, t.description,
                          t.created_at, u.email AS created_by_email
                   FROM transactions t
                   JOIN users u ON u.user_id = t.created_by
                   WHERE t.transaction_id = $1
                     AND ($2::uuid IS NULL OR EXISTS (
                         SELECT 1
                         FROM journal_entries je
                         JOIN accounts a ON a.account_id = je.account_id
                         JOIN customers cu ON cu.customer_id = a.customer_id
                         WHERE je.transaction_id = t.transaction_id AND cu.user_id = $2
                     ))""",
                tx_id,
                owner_uid,
            )
            if tx is None:
                raise HTTPException(404, detail={"code": "TRANSACTION_NOT_FOUND", "message": str(tx_id)})

            lines = await c.fetch(
                """SELECT je.entry_id, je.entry_type, je.amount, je.created_at,
                          la.account_code AS ledger_account_code, la.account_name AS ledger_account_name,
                          la.classification, la.currency_code,
                          a.account_number, cu.full_name AS customer_name, cu.user_id AS owner_user_id
                   FROM journal_entries je
                   JOIN ledger_accounts la ON la.ledger_account_id = je.ledger_account_id
                   LEFT JOIN accounts a ON a.account_id = je.account_id
                   LEFT JOIN customers cu ON cu.customer_id = a.customer_id
                   WHERE je.transaction_id = $1
                   ORDER BY je.entry_id""",
                tx_id,
            )
            rev = await c.fetchrow(
                """SELECT tr.reversal_id, tr.original_transaction_id, tr.reversal_transaction_id,
                          tr.reason, tr.reversed_at, u.email AS authorized_by_email
                   FROM transaction_reversals tr
                   JOIN users u ON u.user_id = tr.authorized_by
                   WHERE tr.original_transaction_id = $1 OR tr.reversal_transaction_id = $1""",
                tx_id,
            )
            alerts = []
            if can_see_fraud:
                alerts = await c.fetch(
                    """SELECT fa.alert_id, fr.rule_code, fr.rule_name, fr.severity,
                              ac.account_number, fa.alert_status, fa.evidence_data::text AS evidence, fa.detected_at
                       FROM fraud_alerts fa
                       JOIN fraud_rules fr USING (rule_id)
                       JOIN accounts ac USING (account_id)
                       WHERE fa.transaction_id = $1
                       ORDER BY fa.alert_id DESC""",
                    tx_id,
                )

        return {
            "transaction_id": str(tx["transaction_id"]),
            "reference_code": tx["reference_code"],
            "transaction_type": tx["transaction_type"],
            "status": tx["status"],
            "description": tx["description"],
            "created_at": tx["created_at"].isoformat(),
            "created_by_email": tx["created_by_email"] if is_staff else None,
            "journal_entries": [
                {
                    "entry_id": l["entry_id"],
                    "entry_type": l["entry_type"],
                    "amount": fmt_money(l["amount"]),
                    "currency_code": l["currency_code"],
                    "ledger_account_code": l["ledger_account_code"],
                    "ledger_account_name": l["ledger_account_name"],
                    "classification": l["classification"],
                    "account_number": l["account_number"],
                    "customer_name": (
                        l["customer_name"]
                        if (is_staff or l["owner_user_id"] == user.user_id or l["customer_name"] is None)
                        else "Counterparty Account"
                    ),
                    "created_at": l["created_at"].isoformat(),
                }
                for l in lines
            ],
            "reversal": {
                "reversal_id": rev["reversal_id"],
                "original_transaction_id": str(rev["original_transaction_id"]),
                "reversal_transaction_id": str(rev["reversal_transaction_id"]),
                "reason": rev["reason"],
                "authorized_by_email": rev["authorized_by_email"] if is_staff else "Compliance / Administration",
                "reversed_at": rev["reversed_at"].isoformat(),
            } if rev else None,
            "fraud_alerts": [
                {
                    "alert_id": a["alert_id"],
                    "rule_code": a["rule_code"],
                    "rule_name": a["rule_name"],
                    "severity": a["severity"],
                    "account_number": a["account_number"],
                    "alert_status": a["alert_status"],
                    "evidence": json.loads(a["evidence"]),
                    "detected_at": a["detected_at"].isoformat(),
                }
                for a in alerts
            ],
        }
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)
