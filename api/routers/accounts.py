"""routers/accounts.py - User directory, role-scoped accounts, customer statements, masked lookup, and ADMIN status control."""
from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

import db
from dependencies import AuthenticatedUser, require_csrf, require_roles

router = APIRouter(prefix="/api/v1", tags=["accounts"])


class AccountStatusIn(BaseModel):
    status: str = Field(..., min_length=3, max_length=16)


def fmt_money(val: Decimal | int | str | None) -> str:
    if val is None:
        return "0.00"
    return f"{Decimal(str(val)).quantize(Decimal('0.01'))}"


def mask_name(full_name: str | None) -> str:
    if not full_name:
        return "Protected Holder"
    parts = full_name.strip().split()
    out = []
    for part in parts:
        if len(part) <= 1:
            out.append("*")
        elif len(part) == 2:
            out.append(f"{part[0]}*")
        else:
            out.append(f"{part[0]}{'*' * min(len(part) - 2, 4)}{part[-1]}")
    return " ".join(out)


def mask_email(email: str | None) -> str | None:
    if not email or "@" not in email:
        return None
    local, domain = email.split("@", 1)
    if len(local) <= 2:
        masked_local = f"{local[0]}*"
    else:
        masked_local = f"{local[0]}{'*' * min(len(local) - 2, 4)}{local[-1]}"
    return f"{masked_local}@{domain}"


@router.get("/users")
async def list_users(user: AuthenticatedUser = Depends(require_roles("ADMIN"))):
    try:
        async with db.pool.acquire() as c:
            rows = await c.fetch(
                """SELECT u.user_id, u.email, u.is_active, u.created_at,
                          coalesce(array_agg(r.role_name ORDER BY r.role_name) FILTER (WHERE r.role_name IS NOT NULL), ARRAY[]::varchar[]) AS roles,
                          c.full_name
                   FROM users u
                   LEFT JOIN user_roles ur ON ur.user_id = u.user_id
                   LEFT JOIN roles r ON r.role_id = ur.role_id
                   LEFT JOIN customers c ON c.user_id = u.user_id
                   GROUP BY u.user_id, u.email, u.is_active, u.created_at, c.full_name
                   ORDER BY u.email"""
            )
        return [
            {
                "user_id": str(r["user_id"]),
                "email": r["email"],
                "is_active": r["is_active"],
                "roles": list(r["roles"]),
                "full_name": r["full_name"],
                "created_at": r["created_at"].isoformat(),
            }
            for r in rows
        ]
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


@router.get("/accounts")
async def list_accounts(
    search: str | None = None,
    status: str | None = None,
    currency_code: str | None = None,
    limit: int = Query(200, ge=1, le=500),
    user: AuthenticatedUser = Depends(require_roles("CUSTOMER", "TELLER", "ADMIN", "COMPLIANCE_OFFICER")),
):
    is_staff_viewer = user.has_any("TELLER", "ADMIN", "COMPLIANCE_OFFICER")
    owner_filter = None if is_staff_viewer else user.user_id
    q_search = f"%{search.strip()}%" if search and search.strip() else None
    q_status = status.strip().upper() if status and status.strip() else None
    q_ccy = currency_code.strip().upper() if currency_code and currency_code.strip() else None

    try:
        async with db.pool.acquire() as c:
            rows = await c.fetch(
                """SELECT v.account_id, v.account_number, v.full_name, v.currency_code, v.status, v.balance,
                          v.single_transfer_limit, v.daily_transfer_limit,
                          a.account_type, a.created_at, c.kyc_status, c.risk_score, u.email AS owner_email
                   FROM v_account_balances v
                   JOIN accounts a ON a.account_id = v.account_id
                   JOIN customers c ON c.customer_id = v.customer_id
                   JOIN users u ON u.user_id = c.user_id
                   WHERE ($1::uuid IS NULL OR c.user_id = $1)
                     AND ($2::text IS NULL OR v.status = $2)
                     AND ($3::text IS NULL OR v.currency_code = $3)
                     AND ($4::text IS NULL OR (
                           v.account_number ILIKE $4
                        OR v.full_name ILIKE $4
                        OR u.email ILIKE $4
                     ))
                   ORDER BY v.account_number
                   LIMIT $5""",
                owner_filter,
                q_status,
                q_ccy,
                q_search,
                limit,
            )
        can_see_risk = user.has_any("ADMIN", "COMPLIANCE_OFFICER")
        can_see_full_pii = user.has_any("ADMIN", "COMPLIANCE_OFFICER") or not is_staff_viewer
        return [
            {
                "account_id": str(r["account_id"]),
                "account_number": r["account_number"],
                "full_name": r["full_name"] if can_see_full_pii else r["full_name"],
                "owner_email": r["owner_email"] if can_see_full_pii else mask_email(r["owner_email"]),
                "account_type": r["account_type"],
                "currency_code": r["currency_code"],
                "status": r["status"],
                "balance": fmt_money(r["balance"]),
                "single_transfer_limit": fmt_money(r["single_transfer_limit"]),
                "daily_transfer_limit": fmt_money(r["daily_transfer_limit"]),
                "kyc_status": r["kyc_status"],
                "risk_score": fmt_money(r["risk_score"]) if can_see_risk else None,
                "created_at": r["created_at"].isoformat(),
            }
            for r in rows
        ]
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


@router.get("/accounts/{number}")
async def get_account_detail(
    number: str,
    user: AuthenticatedUser = Depends(require_roles("CUSTOMER", "TELLER", "ADMIN", "COMPLIANCE_OFFICER")),
):
    is_staff_viewer = user.has_any("TELLER", "ADMIN", "COMPLIANCE_OFFICER")
    owner_filter = None if is_staff_viewer else user.user_id
    try:
        async with db.pool.acquire() as c:
            r = await c.fetchrow(
                """SELECT v.account_id, v.account_number, v.full_name, v.currency_code, v.status, v.balance,
                          v.single_transfer_limit, v.daily_transfer_limit,
                          a.account_type, a.created_at, c.kyc_status, c.risk_score, u.email AS owner_email
                   FROM v_account_balances v
                   JOIN accounts a ON a.account_id = v.account_id
                   JOIN customers c ON c.customer_id = v.customer_id
                   JOIN users u ON u.user_id = c.user_id
                   WHERE v.account_number = $1
                     AND ($2::uuid IS NULL OR c.user_id = $2)""",
                number,
                owner_filter,
            )
        if r is None:
            raise HTTPException(404, detail={"code": "ACCOUNT_NOT_FOUND", "message": number})
        can_see_risk = user.has_any("ADMIN", "COMPLIANCE_OFFICER")
        can_see_full_pii = user.has_any("ADMIN", "COMPLIANCE_OFFICER") or not is_staff_viewer
        return {
            "account_id": str(r["account_id"]),
            "account_number": r["account_number"],
            "full_name": r["full_name"],
            "owner_email": r["owner_email"] if can_see_full_pii else mask_email(r["owner_email"]),
            "account_type": r["account_type"],
            "currency_code": r["currency_code"],
            "status": r["status"],
            "balance": fmt_money(r["balance"]),
            "single_transfer_limit": fmt_money(r["single_transfer_limit"]),
            "daily_transfer_limit": fmt_money(r["daily_transfer_limit"]),
            "kyc_status": r["kyc_status"],
            "risk_score": fmt_money(r["risk_score"]) if can_see_risk else None,
            "created_at": r["created_at"].isoformat(),
        }
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


@router.get("/accounts/{number}/statement")
async def statement(
    number: str,
    days: int = Query(31, ge=1, le=366),
    start_date: date | None = None,
    end_date: date | None = None,
    user: AuthenticatedUser = Depends(require_roles("CUSTOMER")),
):
    """Customer-only statement endpoint enforcing SQL ownership (404 on unowned accounts)."""
    now_utc = datetime.now(timezone.utc)
    if start_date and end_date:
        if start_date > end_date:
            raise HTTPException(422, detail={"code": "INVALID_DATE_RANGE", "message": "start_date must be <= end_date"})
        start_dt = datetime.combine(start_date, time.min, tzinfo=timezone.utc)
        end_dt = datetime.combine(end_date + timedelta(days=1), time.min, tzinfo=timezone.utc)
    else:
        start_dt = now_utc - timedelta(days=days)
        end_dt = now_utc + timedelta(seconds=1)

    try:
        async with db.pool.acquire() as c:
            acct_row = await c.fetchrow(
                """SELECT a.account_id, a.account_number, la.currency_code, a.status
                   FROM accounts a
                   JOIN customers c USING (customer_id)
                   JOIN ledger_accounts la USING (ledger_account_id)
                   WHERE a.account_number = $1 AND c.user_id = $2""",
                number,
                user.user_id,
            )
            if acct_row is None:
                raise HTTPException(404, detail={"code": "ACCOUNT_NOT_FOUND", "message": number})

            aid = acct_row["account_id"]
            rows = await c.fetch(
                """SELECT je.entry_id, je.created_at, je.entry_type, je.amount,
                          t.transaction_type, t.status AS transaction_status, t.reference_code,
                          t.description, t.transaction_id
                   FROM journal_entries je
                   JOIN transactions t USING (transaction_id)
                   WHERE je.account_id = $1
                     AND je.created_at >= $2
                     AND je.created_at < $3
                   ORDER BY je.created_at DESC, je.entry_id DESC""",
                aid,
                start_dt,
                end_dt,
            )
            bal = await c.fetchval("SELECT fn_account_balance($1)", aid)
        return {
            "account_number": acct_row["account_number"],
            "currency_code": acct_row["currency_code"],
            "status": acct_row["status"],
            "balance": fmt_money(bal),
            "lines": [
                {
                    "entry_id": r["entry_id"],
                    "created_at": r["created_at"].isoformat(),
                    "entry_type": r["entry_type"],
                    "amount": fmt_money(r["amount"]),
                    "transaction_type": r["transaction_type"],
                    "transaction_status": r["transaction_status"],
                    "reference_code": r["reference_code"],
                    "description": r["description"],
                    "transaction_id": str(r["transaction_id"]),
                }
                for r in rows
            ],
        }
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


@router.get("/recipients/lookup")
async def masked_recipient_lookup(
    account_number: str = Query(..., min_length=3, max_length=32),
    user: AuthenticatedUser = Depends(require_roles("CUSTOMER", "TELLER")),
):
    target = account_number.strip().upper()
    try:
        async with db.pool.acquire() as c:
            row = await c.fetchrow(
                """SELECT a.account_number, a.status, la.currency_code, c.full_name
                   FROM accounts a
                   JOIN ledger_accounts la USING (ledger_account_id)
                   JOIN customers c USING (customer_id)
                   WHERE upper(a.account_number) = $1""",
                target,
            )
        if row is None:
            raise HTTPException(404, detail={"code": "ACCOUNT_NOT_FOUND", "message": target})
        return {
            "account_number": row["account_number"],
            "currency_code": row["currency_code"],
            "status": row["status"],
            "masked_owner_name": mask_name(row["full_name"]),
        }
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


@router.post("/accounts/{number}/status", dependencies=[Depends(require_csrf)])
async def set_account_status(
    number: str,
    body: AccountStatusIn,
    user: AuthenticatedUser = Depends(require_roles("ADMIN")),
):
    target_status = body.status.strip().upper()
    try:
        async with db.pool.acquire() as c:
            aid = await db.account_id(c, number)
            await c.execute("CALL sp_set_account_status($1, $2, $3)", aid, target_status, user.user_id)
            bal = await c.fetchval("SELECT fn_account_balance($1)", aid)
        return {"account_number": number, "status": target_status, "balance": fmt_money(bal)}
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)
