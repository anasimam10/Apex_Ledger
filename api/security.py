"""security.py - Cookie session signing (itsdangerous), CSRF verification, and login rate limiting.

No JWT is used. Session cookies store only {uid, iat, last} and never hold roles,
passwords, or database credentials. Roles and active status are queried from PostgreSQL
per authenticated request via fn_get_user_session_profile(uuid).
"""
from __future__ import annotations

import os
import secrets
import time
from collections import defaultdict, deque
from threading import Lock
from typing import Any

from fastapi import HTTPException, Request, Response
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer

SESSION_COOKIE_NAME = "apex_session"
CSRF_HEADER_NAME = "X-Requested-With"
CSRF_HEADER_VALUE = "ApexLedger"

IDLE_TIMEOUT_SECONDS = int(os.environ.get("APEX_SESSION_IDLE_SECONDS", 15 * 60))
ABSOLUTE_TIMEOUT_SECONDS = int(os.environ.get("APEX_SESSION_ABSOLUTE_SECONDS", 8 * 60 * 60))

LOGIN_WINDOW_SECONDS = int(os.environ.get("APEX_LOGIN_WINDOW_SECONDS", 60))
LOGIN_MAX_ATTEMPTS_PER_ACCOUNT = int(os.environ.get("APEX_LOGIN_MAX_ATTEMPTS_ACCOUNT", 5))
LOGIN_MAX_ATTEMPTS_PER_IP = int(os.environ.get("APEX_LOGIN_MAX_ATTEMPTS_IP", 20))

_TRUSTED_PROXY_IPS = {"127.0.0.1", "::1"}
_DEV_FALLBACK_SECRET = secrets.token_hex(32)


def _session_secret() -> str:
    secret = os.environ.get("APEX_SESSION_SECRET", "").strip()
    if secret:
        if len(secret) < 32 and os.environ.get("APEX_ENV", "development").lower() == "production":
            raise RuntimeError("APEX_SESSION_SECRET must be at least 32 characters in production")
        return secret
    if os.environ.get("APEX_ENV", "development").lower() == "production":
        raise RuntimeError("APEX_SESSION_SECRET must be set in production")
    return _DEV_FALLBACK_SECRET


def _serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(_session_secret(), salt="apexledger.session.v1")


def resolve_client_ip(request: Request) -> str:
    """Only trust forwarded headers from the known local Next.js loopback proxy."""
    peer = request.client.host if request.client else "unknown"
    if peer in _TRUSTED_PROXY_IPS and request.headers.get("x-apex-proxy") == "1":
        forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
        if forwarded:
            return forwarded[:64]
        real_ip = request.headers.get("x-real-ip", "").strip()
        if real_ip:
            return real_ip[:64]
    return peer


def is_https_request(request: Request) -> bool:
    if os.environ.get("APEX_COOKIE_SECURE", "").lower() in ("1", "true", "yes"):
        return True
    if request.url.scheme == "https":
        return True
    peer = request.client.host if request.client else ""
    if peer in _TRUSTED_PROXY_IPS and request.headers.get("x-apex-proxy") == "1":
        return request.headers.get("x-forwarded-proto", "").lower() == "https"
    return False


def create_session_token(user_id: str, now: int | None = None, iat: int | None = None) -> str:
    ts = int(time.time()) if now is None else int(now)
    issued_at = ts if iat is None else int(iat)
    payload = {"uid": str(user_id), "iat": issued_at, "last": ts}
    return _serializer().dumps(payload)


def decode_session_token(token: str, now: int | None = None) -> dict[str, Any]:
    if not token:
        raise HTTPException(401, detail={"code": "UNAUTHENTICATED", "message": "Authentication required"})
    try:
        data = _serializer().loads(token, max_age=ABSOLUTE_TIMEOUT_SECONDS)
    except (SignatureExpired, BadSignature):
        raise HTTPException(401, detail={"code": "SESSION_EXPIRED", "message": "Session is invalid or expired"})

    if not isinstance(data, dict) or not data.get("uid"):
        raise HTTPException(401, detail={"code": "SESSION_INVALID", "message": "Invalid session payload"})

    try:
        iat = int(data["iat"])
        last = int(data["last"])
    except (KeyError, TypeError, ValueError):
        raise HTTPException(401, detail={"code": "SESSION_INVALID", "message": "Invalid session timestamps"})

    ts = int(time.time()) if now is None else int(now)
    if iat > ts + 30 or last > ts + 30:
        raise HTTPException(401, detail={"code": "SESSION_INVALID", "message": "Invalid session clock"})
    if (ts - iat) > ABSOLUTE_TIMEOUT_SECONDS:
        raise HTTPException(401, detail={"code": "SESSION_EXPIRED", "message": "Maximum session lifetime exceeded"})
    if (ts - last) > IDLE_TIMEOUT_SECONDS:
        raise HTTPException(401, detail={"code": "SESSION_EXPIRED", "message": "Session timed out due to inactivity"})

    return {"uid": str(data["uid"]), "iat": iat, "last": last}


def set_session_cookie(response: Response, request: Request, token: str) -> None:
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        max_age=ABSOLUTE_TIMEOUT_SECONDS,
        httponly=True,
        samesite="strict",
        secure=is_https_request(request),
        path="/",
    )


def clear_session_cookie(response: Response, request: Request) -> None:
    response.delete_cookie(
        key=SESSION_COOKIE_NAME,
        httponly=True,
        samesite="strict",
        secure=is_https_request(request),
        path="/",
    )


def verify_csrf_header(request: Request) -> None:
    if request.method in ("GET", "HEAD", "OPTIONS"):
        return
    header_val = request.headers.get(CSRF_HEADER_NAME)
    if header_val != CSRF_HEADER_VALUE:
        raise HTTPException(
            403,
            detail={
                "code": "CSRF_REQUIRED",
                "message": f"Missing or invalid {CSRF_HEADER_NAME} header",
            },
        )


class LoginRateLimiter:
    """Thread-safe sliding-window in-memory rate limiter for failed logins."""

    def __init__(self) -> None:
        self._lock = Lock()
        self._account_failures: dict[str, deque[float]] = defaultdict(deque)
        self._ip_failures: dict[str, deque[float]] = defaultdict(deque)

    def _prune(self, dq: deque[float], cutoff: float) -> None:
        while dq and dq[0] < cutoff:
            dq.popleft()

    def check_allowed(self, client_ip: str, email: str) -> None:
        now = time.monotonic()
        cutoff = now - LOGIN_WINDOW_SECONDS
        acct_key = f"{client_ip}:{email.lower().strip()}"
        with self._lock:
            acct_dq = self._account_failures[acct_key]
            ip_dq = self._ip_failures[client_ip]
            self._prune(acct_dq, cutoff)
            self._prune(ip_dq, cutoff)
            if len(acct_dq) >= LOGIN_MAX_ATTEMPTS_PER_ACCOUNT or len(ip_dq) >= LOGIN_MAX_ATTEMPTS_PER_IP:
                raise HTTPException(
                    429,
                    detail={
                        "code": "RATE_LIMITED",
                        "message": "Too many failed login attempts. Please wait before trying again.",
                    },
                    headers={"Retry-After": str(LOGIN_WINDOW_SECONDS)},
                )

    def record_failure(self, client_ip: str, email: str) -> None:
        now = time.monotonic()
        cutoff = now - LOGIN_WINDOW_SECONDS
        acct_key = f"{client_ip}:{email.lower().strip()}"
        with self._lock:
            acct_dq = self._account_failures[acct_key]
            ip_dq = self._ip_failures[client_ip]
            self._prune(acct_dq, cutoff)
            self._prune(ip_dq, cutoff)
            acct_dq.append(now)
            ip_dq.append(now)

    def reset_account(self, client_ip: str, email: str) -> None:
        acct_key = f"{client_ip}:{email.lower().strip()}"
        with self._lock:
            self._account_failures.pop(acct_key, None)

    def clear_all(self) -> None:
        with self._lock:
            self._account_failures.clear()
            self._ip_failures.clear()


login_rate_limiter = LoginRateLimiter()
