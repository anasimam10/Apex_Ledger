"""routers/auth.py - Cookie-backed session authentication endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field

import db
from dependencies import AuthenticatedUser, get_current_user, require_csrf
from security import (
    clear_session_cookie,
    create_session_token,
    login_rate_limiter,
    resolve_client_ip,
    set_session_cookie,
)

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])


class LoginIn(BaseModel):
    email: str = Field(..., min_length=3, max_length=255)
    password: str = Field(..., min_length=1, max_length=256)


class RegisterIn(BaseModel):
    email: str = Field(..., min_length=5, max_length=255)
    password: str = Field(..., min_length=8, max_length=256)
    full_name: str = Field(..., min_length=2, max_length=150)
    national_id: str = Field(..., min_length=4, max_length=30)
    currency_code: str = Field(default="PKR", pattern="^(PKR|USD)$")
    account_type: str = Field(default="CHECKING", pattern="^(CHECKING|SAVINGS)$")


def _serialize_user(user_id, email: str, full_name: str | None, roles: list[str] | tuple[str, ...]) -> dict:
    return {
        "user_id": str(user_id),
        "email": email,
        "full_name": full_name,
        "roles": list(roles),
    }


@router.post("/register", status_code=201, dependencies=[Depends(require_csrf)])
async def register(body: RegisterIn):
    if db.pool is None:
        raise HTTPException(503, detail={"code": "DB_UNAVAILABLE", "message": "Database pool not initialized"})
    try:
        async with db.pool.acquire() as c:
            async with c.transaction():
                row = await c.fetchrow(
                    "SELECT user_id, email, full_name, account_number, currency_code, account_status "
                    "FROM fn_register_customer($1, $2, $3, $4, $5, $6)",
                    body.email.strip().lower(),
                    body.password,
                    body.full_name.strip(),
                    body.national_id.strip(),
                    body.currency_code.upper(),
                    body.account_type.upper(),
                )
        return {
            "user_id": str(row["user_id"]),
            "email": row["email"],
            "full_name": row["full_name"],
            "account_number": row["account_number"],
            "currency_code": row["currency_code"],
            "account_status": row["account_status"],
        }
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        raise db.to_http(e)


@router.post("/login", dependencies=[Depends(require_csrf)])
async def login(body: LoginIn, request: Request, response: Response):
    if db.pool is None:
        raise HTTPException(503, detail={"code": "DB_UNAVAILABLE", "message": "Database pool not initialized"})

    client_ip = resolve_client_ip(request)
    normalized_email = body.email.strip().lower()
    login_rate_limiter.check_allowed(client_ip, normalized_email)

    async with db.pool.acquire() as c:
        row = await c.fetchrow(
            "SELECT user_id, email, is_active, full_name, roles FROM fn_authenticate_user($1, $2)",
            normalized_email,
            body.password,
        )

    if row is None or not row["is_active"]:
        login_rate_limiter.record_failure(client_ip, normalized_email)
        raise HTTPException(
            401,
            detail={"code": "INVALID_CREDENTIALS", "message": "Invalid email or password."},
        )

    login_rate_limiter.reset_account(client_ip, normalized_email)
    token = create_session_token(str(row["user_id"]))
    set_session_cookie(response, request, token)
    response.headers["Cache-Control"] = "no-store"
    return _serialize_user(row["user_id"], row["email"], row["full_name"], list(row["roles"] or []))


@router.post("/logout", dependencies=[Depends(require_csrf)])
async def logout(request: Request, response: Response):
    clear_session_cookie(response, request)
    response.headers["Cache-Control"] = "no-store"
    return {"status": "logged_out"}


@router.get("/me")
async def me(response: Response, user: AuthenticatedUser = Depends(get_current_user)):
    response.headers["Cache-Control"] = "no-store"
    return _serialize_user(user.user_id, user.email, user.full_name, user.roles)
