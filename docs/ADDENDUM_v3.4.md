# ApexLedger v3.4 Technical Addendum — Authentication, Role-Based Isolation & Modernized Operations UI

## 1. Scope & Mandatory Constraints Preserved

Version 3.4 upgrades ApexLedger from an unauthenticated acting-context prototype to a session-authenticated, role-isolated banking operations platform while preserving **every** core PostgreSQL 16 architectural invariant from Version 3.3:

- **Exactly 14 logical database tables** (`accounts`, `currencies`, `customers`, `fraud_alerts`, `fraud_rules`, `idempotency_keys`, `journal_entries` [24 monthly partitions + 1 default], `ledger_accounts`, `ledger_audit_log`, `roles`, `transaction_reversals`, `transactions`, `user_roles`, `users`) — verified on both `apexledger_db` and `apexledger_v34_test`.
- **No additional tables, columns, or PostgreSQL extensions.**
- **No JWT and no PostgreSQL RLS.**
- **Double-entry accounting, immutable journal rows, derived balances (`fn_account_balance`, `v_account_balances`), ordered row locking (`LEAST`/`GREATEST`), SHA-256 idempotency, SQL fraud detection (`VELOCITY_BURST`, `LAYERING_CHAIN`), and SHA-256 audit hash chaining** remain intact inside PostgreSQL 16.
- **Exact decimal money representation:** Decimal strings (`<= 2` decimal places) between frontend and FastAPI, Python `Decimal` / PostgreSQL `NUMERIC(15,2)`, and `BigInt` minor-unit arithmetic (`ui/src/lib/money.ts`) on the frontend with zero IEEE-754 float math.

---

## 2. Authentication & Session Security (`Phase A`)

### Database Layer (`sql/09_auth.sql`)
Because `apex_app_user` is blocked from reading `users.password_hash` directly (preserving test `T10d`), authentication and session checks execute through two `SECURITY DEFINER` PostgreSQL functions:
- `fn_authenticate_user(p_email VARCHAR, p_password TEXT)`: verifies `is_active = TRUE` and `password_hash = crypt(p_password, password_hash)` via `pgcrypto`, returning `(user_id, email, is_active, full_name, roles)`.
- `fn_get_user_session_profile(p_user_id UUID)`: resolves live `is_active` and `roles[]` from PostgreSQL on every authenticated request.

### Cookie & CSRF Design (`api/security.py`, `api/dependencies.py`, `api/routers/auth.py`)
- **Signed cookie (`apex_session`):** `itsdangerous.URLSafeTimedSerializer` (`salt="apexledger.session.v1"`), signed with `APEX_SESSION_SECRET`.
- **Payload:** `{uid, iat, last}` only — **no** role claims, password hashes, or database credentials are stored in the cookie.
- **Cookie flags:** `HttpOnly`, `SameSite=Strict`, `Path=/`, `Secure` when HTTPS or trusted local proxy HTTPS is active.
- **Lifetimes:** `15 minutes` sliding idle expiration (`IDLE_TIMEOUT_SECONDS = 900`) and `8 hours` hard absolute lifetime (`ABSOLUTE_TIMEOUT_SECONDS = 28800`).
- **CSRF protection:** All state-changing API requests (`POST`, `PUT`, `PATCH`, `DELETE`, including `/auth/login` and `/auth/logout`) require `X-Requested-With: ApexLedger`.
- **Rate limiting:** Thread-safe sliding-window in-memory limiter (`5` failed attempts per 60s per IP+email, `20` per IP) returning HTTP `429` + `Retry-After`. Forwarded headers are only trusted from loopback peers presenting `X-Apex-Proxy: 1`.
- **Auth endpoints:** `POST /api/v1/auth/login`, `POST /api/v1/auth/logout`, `GET /api/v1/auth/me` (with `Cache-Control: no-store`).

---

## 3. Authorization Matrix & Data Isolation (`Phase B`)

All client-supplied `acting_user_email` fields and identity-switching mechanisms were removed. Every protected endpoint uses `require_roles(...)` (`api/dependencies.py`) with DB-resolved roles.

| Capability | `CUSTOMER` | `TELLER` | `ADMIN` | `COMPLIANCE_OFFICER` | `AUDITOR` |
|---|---|---|---|---|---|
| Own accounts & statements | Yes (`404` on unowned) | No (`403`) | No (`403`) | No (`403`) | No (`403`) |
| Transfer from own account | Yes (`404` on unowned) | No (`403`) | No (`403`) | No (`403`) | No (`403`) |
| Masked recipient lookup | Yes | Yes | No (`403`) | No (`403`) | No (`403`) |
| Search customer accounts | Own only (`WHERE user_id`) | Yes | Yes | Yes (read-only) | No (`403`) |
| Deposit money (`sp_deposit_funds`) | No (`403`) | Yes | Yes | No (`403`) | No (`403`) |
| Freeze / activate accounts (`sp_set_account_status`) | No (`403`) | No (`403`) | **Yes (ADMIN-only)** | No (`403`) | No (`403`) |
| Reverse transactions (`sp_reverse_transaction`) | No (`403`) | No (`403`) | Yes | Yes | No (`403`) |
| Run fraud scans / view & triage alerts | No (`403`) | No (`403`) | No (`403`) | **Yes** | No (`403`) |
| Verify audit integrity & browse audit log | No (`403`) | No (`403`) | No (`403`) | No (`403`) | **Yes** |
| System administration KPIs & user directory | No (`403`) | No (`403`) | Yes | No (`403`) | No (`403`) |

### Database Policy Correction (`sp_set_account_status`)
Updated in `sql/04_routines.sql` and `sql/09_auth.sql` so only users holding the `ADMIN` role may freeze, activate, or close accounts (`NOT_AUTHORIZED` otherwise). Verified in `tests/10_auth.sql` (`AUTH02a`–`AUTH02f`).

---

## 4. Next.js Proxy, Security Headers & Dark Fintech UI (`Phase C` & `Phase D`)

- **Next.js Proxy (`ui/src/app/api/v1/[...path]/route.ts`):** Validates path segments, forwards `Cookie`, `Content-Type`, `Idempotency-Key`, and `X-Requested-With`, sets `X-Apex-Proxy: 1`, forwards all `Set-Cookie` headers via `getSetCookie()`, enforces `Cache-Control: no-store`, and never exposes `APEX_API_URL` or `APEX_SESSION_SECRET` to browser bundles.
- **Security Headers (`ui/next.config.ts`):** `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`.
- **Frontend Auth & Cache Isolation (`ui/src/components/layout/auth-context.tsx`, `ui/src/app/login/page.tsx`):** TanStack Query session state (`/auth/me`), Zod validation, lockout messaging, dev-only collapsible email directory (no passwords in production), and full `queryClient.clear()` on logout / 401 / user change.
- **Role-Specific Dashboards & Pages (`ui/src/app/*`):**
  - Dark fintech palette (`#080B16` canvas, `#101426` cards, `#151B32` elevated surfaces, `#4169FF` blue, `#876BFF` violet, `#45D4D9` cyan, `#16C784` emerald, `#F5A623` amber, `#E45B68` red).
  - Dedicated dashboards for `CUSTOMER`, `TELLER`, `ADMIN`, `COMPLIANCE_OFFICER`, and `AUDITOR`.
  - Dedicated `/accounts`, `/transfers`, `/deposits`, `/transactions`, `/risk-monitor` (with connected-node `LayeringGraph` rendering persisted `account_path` and `transaction_ids`), `/audit-trail`, `/reports`, and `/users`.

---

## 5. Isolated Fraud Demonstration & Database Protection

- `build.ps1`, `build.sh`, `run_all.ps1`, `run_all.sh`, `tests/07_concurrency.*`, and `tests/09_backup_restore.*` were refactored to accept explicit database names and refuse destructive operations on protected `apexledger_db` and `apexledger_test` unless explicitly authorized (`-ForceProtected` / `ALLOW_PROTECTED_DB=1`).
- `scripts/setup_fraud_demo.ps1` builds a disposable `apexledger_v34_demo` database and executes real `sp_deposit_funds` and `sp_execute_transfer` calls triggering both `VELOCITY_BURST` (5 rapid transfers) and `LAYERING_CHAIN` (3 qualifying hops `>= 50,000 PKR` with strictly advancing timestamps).

---

## 6. Executed Verification Results (Windows 11, PostgreSQL 16.16)

| Suite | Environment | Command | Result |
|---|---|---|---|
| **SQL, Concurrency (`pgbench`), Backup/Restore & Auth DB** | Windows 11 / PostgreSQL 16.16 (`apexledger_v34_test`) | `.\run_all.ps1 -Db apexledger_v34_test` | **161 PASS, 0 FAIL** (includes `01_structure`..`06_audit`, `10_auth`, `07_concurrency`, `09_backup_restore`) |
| **API Smoke Suite** | Windows 11 (`apexledger_v34_test`) | `python api\smoke_test.py` | **23/23 PASSED** |
| **API Auth & RBAC Isolation (`pytest`)** | Windows 11 (`apexledger_v34_test`) | `python -m pytest api\test_auth.py api\test_rbac_isolation.py -v` | **15 PASSED, 0 FAILED** |
| **API Extended Endpoints** | Windows 11 (`apexledger_v34_test`) | `python api\test_api_extended.py` | **13/13 PASSED** |
| **Frontend Typecheck, Lint, Build** | Windows 11 / Node 20.17 | `npm run typecheck && npm run lint && npm run build` | **0 TS errors, 0 ESLint warnings/errors, production build succeeded** |
| **Playwright End-to-End Suite** | Windows 11 / Chrome (`apexledger_v34_demo`) | `npx playwright test` | **5/5 PASSED** (Customer, Teller, Admin, Compliance, Auditor, cache isolation, `360px`/`768px`/`1280px` viewports) |
| **Linux Shell Scripts (`build.sh`, `run_all.sh`)** | Linux | — | **Not executed** in this Windows environment (updated in sync via static review) |

---

## 7. Security Review & Known Limitations

1. **Stateless Cookie Revocation Limitation:** To preserve the mandatory 14-table schema without adding a 15th `sessions` table, `apex_session` uses signed `itsdangerous` cookies with a 15-minute idle / 8-hour absolute window. Signing out clears the browser cookie, and deactivating a user in PostgreSQL (`is_active = FALSE`) blocks all requests immediately via `fn_get_user_session_profile()`, but an un-expired stolen cookie for an active user cannot be individually revoked server-side prior to expiration.
2. **In-Memory Login Rate Limiter:** `LoginRateLimiter` in `api/security.py` is process-local in-memory (`5` failures / 60s per account+IP). Multi-worker or multi-instance deployments would need a shared rate-limit store.
3. **Seeded Development Passwords:** All seeded test identities (`*.test`) share `Password123!` via `sql/07_seed.sql` for local development/evaluation only and must be rotated before any real deployment.
