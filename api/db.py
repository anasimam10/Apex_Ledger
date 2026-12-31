"""db.py - connection pool and error mapping. The API holds NO financial logic: it only calls stored procedures."""
import os
import asyncpg
from fastapi import HTTPException

DSN = os.environ.get("APEX_DSN", "postgresql://apex_app_user:change_me_app@localhost:5432/apexledger_db")
pool: asyncpg.Pool | None = None

# business-error code (text before ':' in the RAISE message) -> HTTP status
HTTP_STATUS = {
    "INVALID_AMOUNT": 422, "SELF_TRANSFER": 422, "CURRENCY_MISMATCH": 422, "IDEMPOTENCY_KEY_REQUIRED": 422,
    "INVALID_ALERT_STATUS": 422, "INVALID_INPUT": 422,
    "NOT_AUTHORIZED": 403,
    "ACCOUNT_NOT_FOUND": 404, "TRANSACTION_NOT_FOUND": 404, "ALERT_NOT_FOUND": 404, "RULE_NOT_FOUND": 404,
    "ACCOUNT_NOT_ACTIVE": 409, "INSUFFICIENT_FUNDS": 409, "LIMIT_EXCEEDED": 409, "IDEMPOTENCY_KEY_REUSED": 409,
    "NOT_REVERSIBLE": 409, "REVERSAL_WOULD_OVERDRAW": 409, "INVALID_STATE_CHANGE": 409, "LEDGER_IMBALANCE": 409,
    "EMAIL_EXISTS": 409, "NATIONAL_ID_EXISTS": 409,
}


async def start():
    global pool
    pool = await asyncpg.create_pool(DSN, min_size=1, max_size=10)


async def stop():
    if pool:
        await pool.close()


def to_http(exc: Exception) -> HTTPException:
    """Translate a database exception into an HTTP error."""
    if isinstance(exc, asyncpg.exceptions.RaiseError):          # our RAISE EXCEPTION 'CODE: text'
        code, _, text = str(exc).partition(":")
        return HTTPException(HTTP_STATUS.get(code, 400), detail={"code": code, "message": text.strip()})
    if isinstance(exc, (asyncpg.exceptions.DeadlockDetectedError, asyncpg.exceptions.SerializationError)):
        return HTTPException(503, detail={"code": "RETRY", "message": "conflict detected by PostgreSQL; retry the request"})
    return HTTPException(500, detail={"code": "DB_ERROR", "message": exc.__class__.__name__})


async def user_id(conn, email: str):
    uid = await conn.fetchval("SELECT user_id FROM users WHERE email = $1", email)
    if uid is None:
        raise HTTPException(404, detail={"code": "USER_NOT_FOUND", "message": email})
    return uid


async def account_id(conn, number: str):
    aid = await conn.fetchval("SELECT account_id FROM accounts WHERE account_number = $1", number)
    if aid is None:
        raise HTTPException(404, detail={"code": "ACCOUNT_NOT_FOUND", "message": number})
    return aid
