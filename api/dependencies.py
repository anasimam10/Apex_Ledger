"""dependencies.py - Session authentication, CSRF enforcement, and RBAC dependencies."""
from __future__ import annotations

import time
from dataclasses import dataclass
from uuid import UUID

from fastapi import Depends, HTTPException, Request, Response

import db
from security import (
    SESSION_COOKIE_NAME,
    clear_session_cookie,
    create_session_token,
    decode_session_token,
    set_session_cookie,
    verify_csrf_header,
)


@dataclass(frozen=True)
class AuthenticatedUser:
    user_id: UUID
    email: str
    full_name: str | None
    roles: tuple[str, ...]
    is_active: bool

    def has_role(self, role: str) -> bool:
        return role in self.roles

    def has_any(self, *roles: str) -> bool:
        return any(r in self.roles for r in roles)


async def require_csrf(request: Request) -> None:
    verify_csrf_header(request)


async def get_current_user(request: Request, response: Response) -> AuthenticatedUser:
    if db.pool is None:
        raise HTTPException(503, detail={"code": "DB_UNAVAILABLE", "message": "Database pool not initialized"})

    token = request.cookies.get(SESSION_COOKIE_NAME)
    if not token:
        raise HTTPException(401, detail={"code": "UNAUTHENTICATED", "message": "Authentication required"})

    decoded = decode_session_token(token)
    try:
        uid = UUID(decoded["uid"])
    except ValueError:
        clear_session_cookie(response, request)
        raise HTTPException(401, detail={"code": "SESSION_INVALID", "message": "Invalid session subject"})

    async with db.pool.acquire() as c:
        row = await c.fetchrow(
            "SELECT user_id, email, is_active, full_name, roles FROM fn_get_user_session_profile($1)",
            uid,
        )

    if row is None or not row["is_active"]:
        clear_session_cookie(response, request)
        raise HTTPException(401, detail={"code": "UNAUTHENTICATED", "message": "Account inactive or unavailable"})

    # Refresh sliding idle timestamp without changing original issued-at (iat)
    now = int(time.time())
    if (now - decoded["last"]) >= 1 and not request.url.path.endswith("/auth/logout"):
        refreshed = create_session_token(str(row["user_id"]), now=now, iat=decoded["iat"])
        set_session_cookie(response, request, refreshed)

    response.headers["Cache-Control"] = "no-store"

    return AuthenticatedUser(
        user_id=row["user_id"],
        email=row["email"],
        full_name=row["full_name"],
        roles=tuple(row["roles"] or ()),
        is_active=bool(row["is_active"]),
    )


def require_roles(*allowed_roles: str):
    allowed = set(allowed_roles)

    async def _guard(user: AuthenticatedUser = Depends(get_current_user)) -> AuthenticatedUser:
        if not (set(user.roles) & allowed):
            raise HTTPException(
                403,
                detail={"code": "NOT_AUTHORIZED", "message": "You are not authorized to perform this action"},
            )
        return user

    return _guard
