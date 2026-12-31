"""main.py - ApexLedger FastAPI gateway (v3.4 authenticated RBAC architecture).

All financial rules remain in PostgreSQL 16 stored procedures, triggers, and views.
Authentication uses signed HttpOnly session cookies (itsdangerous) with DB-backed
active-user and role resolution per request; CSRF requires X-Requested-With: ApexLedger.
"""
from __future__ import annotations

import os
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware

import db
from routers import accounts, audit, auth, dashboards, fraud, money


@asynccontextmanager
async def lifespan(app: FastAPI):
    await db.start()
    yield
    await db.stop()


app = FastAPI(title="ApexLedger API", version="3.4.0", lifespan=lifespan)

cors_origins = [
    o.strip()
    for o in os.environ.get("APEX_CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000").split(",")
    if o.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Idempotency-Key", "X-Requested-With"],
)


@app.middleware("http")
async def security_response_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("Cache-Control", "no-store")
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    return response


@app.get("/api/v1/health")
async def health():
    """Minimal unauthenticated liveness check without exposing DB internals."""
    if db.pool is None:
        raise HTTPException(503, detail={"code": "DB_UNAVAILABLE", "message": "Database unavailable"})
    try:
        async with db.pool.acquire() as c:
            ok = await c.fetchval("SELECT 1")
        if ok != 1:
            raise HTTPException(503, detail={"code": "DB_UNAVAILABLE", "message": "Database health check failed"})
        return {"status": "healthy"}
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(503, detail={"code": "DB_UNAVAILABLE", "message": "Database unavailable"})


app.include_router(auth.router)
app.include_router(accounts.router)
app.include_router(money.router)
app.include_router(fraud.router)
app.include_router(audit.router)
app.include_router(dashboards.router)