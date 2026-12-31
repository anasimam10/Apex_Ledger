# ApexLedger — Secure Banking Database with Fraud Detection (v3.4)

**ApexLedger** is a database-first core banking operations and risk-control system built on **PostgreSQL 16**, **FastAPI**, and **Next.js 15 (App Router)**. Every financial invariant—double-entry ledger balancing, immutable journal entries, derived account balances, deadlock-safe ordered row locking, SHA-256 request idempotency, rule-based SQL fraud detection, configurable custom fraud rule builder & lifecycle management, and cryptographic audit hash chaining—is enforced directly inside PostgreSQL 16.

---

Team Members : Syed Anas Imam
               Hafsa Faizee
               Haroon Afzal
               Abiha Kashif
               Sandal 

## 1. Project Introduction & Main Objectives

Conventional CRUD applications that mutate an `accounts.balance` column in application memory are vulnerable to lost updates, concurrent overdraft races, deadlocks, duplicate payment retries, and silent tampering. ApexLedger eliminates these failure modes directly at the database tier:

1. **Strict 14-Logical-Table Schema:** Normalized (3NF/BCNF) relational design organized across five cohesive subsystems without schema bloat.
2. **Double-Entry Bookkeeping & Derived Balances:** Zero mutable balance column; balances are dynamically derived from immutable, month-partitioned `journal_entries` where `SUM(DEBIT) = SUM(CREDIT)` per currency at `COMMIT`.
3. **Concurrency & Idempotency:** Deterministic ascending UUID locking (`LEAST`/`GREATEST` `FOR UPDATE`) prevents circular-wait deadlocks and overdrafts, while SHA-256 payload-bound `idempotency_keys` prevent duplicate money movement on network retries.
4. **Compensating Reversals:** Mistakes and fraudulent transfers are never deleted; authorized roles post mirrored compensating `REVERSAL` transactions.
5. **Built-in & Custom SQL Fraud Detection:** Preserves deterministic window-function (`VELOCITY_BURST`) and recursive-CTE (`LAYERING_CHAIN`) algorithms alongside a visual **Admin Custom Fraud Rule Builder** (`sql/10_fraud_rule_builder.sql`) and **Rule Lifecycle & Dismissed-Alert Retention** (`sql/11_fraud_rule_lifecycle.sql`).
6. **Tamper-Evident SHA-256 Audit Trail:** Serialized (`pg_advisory_xact_lock(827364)`) cryptographic hash chain checked by two independent SQL verification routines.
7. **Server-Enforced Security & RBAC:** Signed `HttpOnly` session cookies (`itsdangerous`, no JWT), CSRF headers, least-privilege PostgreSQL roles, and SQL-level customer data isolation.

---

## 2. System Architecture & Technology Stack

The browser **never** communicates directly with PostgreSQL or FastAPI secrets. All browser API calls target the Next.js same-origin proxy:

```text
┌───────────────────────────┐      Same-Origin       ┌──────────────────────────────────┐
│   Browser (Next.js UI)    │ ─── /api/v1/[...path] ─▶│   Next.js 15 Proxy Route Handler │
│  Dark Fintech Console     │ ◀── Set-Cookie / JSON ─│  (ui/src/app/api/v1/[...path])   │
└───────────────────────────┘                        └────────────────┬─────────────────┘
                                                                      │ HTTP + Cookie + CSRF
                                                                      ▼
┌───────────────────────────┐    asyncpg Pool        ┌──────────────────────────────────┐
│      PostgreSQL 16        │◀──────────────────────▶│         FastAPI Gateway          │
│  14 Logical Tables        │   CALL sp_* / SELECT   │  api/security.py, api/routers/*  │
│  Triggers, Views, Hash    │   fn_*                 │  Session Cookie + RBAC + Decimal │
└───────────────────────────┘                        └──────────────────────────────────┘
```

| Layer | Technology Stack | Primary Responsibilities |
|---|---|---|
| **Database** | PostgreSQL 16 (`pgcrypto` extension, PL/pgSQL, declarative range partitioning) | 14 logical tables, `DEFERRABLE` double-entry balance checks, ordered `FOR UPDATE` locking, idempotency, fraud scanning, SHA-256 hash chaining, `SECURITY DEFINER` routines. |
| **Backend** | Python 3.11+, FastAPI, `asyncpg`, Pydantic `Decimal`, `itsdangerous` | Cookie signing/validation, CSRF verification (`X-Requested-With: ApexLedger`), in-memory login rate limiting, `require_roles(...)` RBAC, PostgreSQL error-to-HTTP mapping (`api/db.py`). |
| **Frontend** | Next.js 15 App Router, TypeScript, Tailwind CSS, TanStack Query, Zod, Recharts, Lucide React | Role-scoped dashboards, Zod forms, exact `BigInt` minor-unit arithmetic (`ui/src/lib/money.ts`), interactive `LayeringGraph`, same-origin proxy (`ui/src/app/api/v1/[...path]/route.ts`). |

---

## 3. Roles: Application Roles vs. PostgreSQL Database Roles

ApexLedger strictly separates **human application roles** (checked in FastAPI + `fn_has_role()`) from **PostgreSQL database connection roles** (enforced at the DBMS privilege boundary):

### 3.1 Five Application Roles (`roles.role_name`)

| Application Role | Scope & Core Capabilities | Restrictions |
|---|---|---|
| `CUSTOMER` | Self-registration (`/register`), view own accounts & CSV statements (`WHERE c.user_id = $uid`), masked recipient lookup, own transfers (`sp_execute_transfer`). | Accessing another customer's account/statement returns `404`; cannot deposit, freeze, reverse, manage/scan fraud, or audit. |
| `TELLER` | Search customer accounts, masked recipient lookup, counter deposits (`sp_deposit_funds`), view own recent teller deposits. | Cannot freeze accounts, reverse transactions, access fraud rules/Risk Monitor, or audit. |
| `ADMIN` | System-wide KPIs & user directory, freeze/activate/close accounts (`sp_set_account_status`), deposits, transaction reversals (`sp_reverse_transaction`), **Visual Fraud Rule Builder & Rule Soft-Deletion** (`/fraud-rules`), reports. | Cannot execute `fn_scan_fraud_rules()` (`POST /api/v1/fraud/scan`), triage fraud alerts, or access `/audit-trail`. |
| `COMPLIANCE_OFFICER` | Read-only account search & active fraud rules catalog, **Risk Monitor** (`/risk-monitor`), run `POST /api/v1/fraud/scan`, investigate `evidence_data` & `LayeringGraph`, triage alerts (`OPEN`/`CONFIRMED`/`DISMISSED`), reverse suspicious transactions, reports. | Cannot create, edit, toggle, or delete fraud rules; cannot freeze accounts or access `/audit-trail`. |
| `AUDITOR` | Read-only verification workspace (`/audit-trail`), run `fn_verify_audit_chain()` and `fn_verify_ledger_against_audit()`, inspect `fn_recent_audit_events()`. | Zero money-mutation, account-search, or fraud-scan access. |

### 3.2 Three PostgreSQL Database Roles (`sql/01_roles_db.sql`, `sql/06_security.sql`)

| PostgreSQL Role | Purpose & Privileges |
|---|---|
| `apex_owner` | Owns all 14 tables, partitions, triggers, views, and `SECURITY DEFINER` routines (`SET search_path = public, pg_temp`). |
| `apex_app_user` | FastAPI pool connection (`APEX_DSN`). Has column-restricted `SELECT` on `users` (no `password_hash`), **no direct** writes to `transactions`, `journal_entries`, `accounts`, `fraud_rules`, or `ledger_audit_log`, and `EXECUTE` on authorized `sp_*`/`fn_*` routines plus `UPDATE (alert_status, dismissed_at)` on `fraud_alerts`. |
| `apex_auditor` | Read-only verification role granted `SELECT` on `ledger_audit_log` and `EXECUTE` on audit verification functions; barred from `users.password_hash` and financial procedures. |

---

## 4. Database Architecture (Strictly 14 Logical Tables)

Every database migration preserves **exact parity at 14 logical base/partitioned tables** across 5 subsystems (`sql/02_schema.sql`):

1. **Identity & Access (4):** `users`, `roles`, `user_roles`, `customers`
2. **Accounts & Ledger (3):** `currencies`, `ledger_accounts` (`1000-PKR`, `2000-PKR`, `1000-USD`, `2000-USD`), `accounts` (with `single_transfer_limit` = `100,000.00`, `daily_transfer_limit` = `500,000.00`, **no mutable balance column**)
3. **Transaction Engine (4):** `transactions`, `journal_entries` (declarative `RANGE (created_at)` partitioned into 24 monthly tables `2026_01..2027_12` + `journal_entries_default`), `transaction_reversals`, `idempotency_keys`
4. **Fraud Detection (2):** `fraud_rules` (+ additive `rule_config JSONB` in Migration 10), `fraud_alerts` (+ additive `dismissed_at TIMESTAMPTZ` in Migration 11)
5. **Audit Trail (1):** `ledger_audit_log` (`BIGSERIAL` append-only SHA-256 hash chain)

Complete ERD, DFD (Level 0, 1, 2, 2A, 2B), and ANSI-SPARC 3-Level Abstraction diagrams and specifications are documented in [`docs/DFD_ERD.md`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/DFD_ERD.md) and [`docs/diagrams/`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/).

---

## 5. Accounting, Concurrency, Reversals & Idempotency

- **Double-Entry & Immutable Ledger:** Deposits (`sp_deposit_funds`) debit Vault Cash (`1000-*`, `account_id = NULL`) and credit the customer account (`2000-*`). Transfers (`sp_execute_transfer`) debit sender and credit receiver. `fn_block_mutation()` rejects `UPDATE`, `DELETE`, and `TRUNCATE` on `journal_entries` and `ledger_audit_log`, while `fn_guard_transaction()` restricts `transactions` updates solely to `POSTED -> REVERSED`.
- **Deferred Commit Verification:** `DEFERRABLE INITIALLY DEFERRED` triggers (`trg_balance_on_journal`, `trg_balance_on_transaction`) invoke `fn_verify_transaction_balance()` at `COMMIT` to guarantee `>= 2` lines and `SUM(DEBIT) = SUM(CREDIT)` per currency.
- **Derived Account Balances:** Computed on demand via `fn_account_balance(account_id)` and `v_account_balances` (`SUM(CREDIT) - SUM(DEBIT)`), accelerated by covering index `idx_journal_account_created`.
- **Concurrency & Deadlock Prevention:** `sp_execute_transfer` locks both involved accounts using `SELECT ... FROM accounts WHERE account_id = $id FOR UPDATE` in ascending UUID order (`LEAST(from, to)` then `GREATEST(from, to)`), preventing overdraft races and circular-wait deadlocks (`40P01`).
- **Idempotency (`fn_idempotency_begin`):** Both deposits and transfers require `Idempotency-Key` (`>= 8` chars) and compute a `SHA-256` payload fingerprint inside the database transaction. Exact retries return the original `transaction_id`; payload mismatches raise `409 IDEMPOTENCY_KEY_REUSED`.
- **Compensating Reversals (`sp_reverse_transaction`):** Executable by `ADMIN` or `COMPLIANCE_OFFICER` with a mandatory reason. Flips original transaction to `REVERSED`, inserts a new mirrored `REVERSAL` transaction, guards against negative balances (`REVERSAL_WOULD_OVERDRAW`), and links both in `transaction_reversals`.

---

## 6. Fraud Detection, Visual Rule Builder & Lifecycle (Migrations 10 & 11)

ApexLedger uses **deterministic, explainable SQL detection algorithms** (not AI/ML) reading exclusively from `v_transfer_edges` (`status = 'POSTED'` transfers only, automatically ignoring reversed transfers):

### 6.1 Built-In Seeded Rules (`sql/05_fraud_audit_fns.sql`, `sql/07_seed.sql`)
- **`VELOCITY_BURST` (MEDIUM):** Sliding PostgreSQL `RANGE` window (`min_count = 5` transfers from one sender within `window_seconds = 60`), alerting once when activity crosses the threshold.
- **`LAYERING_CHAIN` (HIGH):** Cycle-safe `WITH RECURSIVE` traversal tracing multi-hop chains (`3–5` hops, `amount >= 50,000`, strictly advancing timestamps within `86,400s`), storing `account_path` and `transaction_ids` in `evidence_data`.

### 6.2 Migration 10 — Visual Custom Fraud Rule Builder (`sql/10_fraud_rule_builder.sql`)
Adds `rule_config JSONB` directly onto `fraud_rules` (preserving **14 tables**) and adds `trg_audit_fraud_rules` so rule changes are SHA-256 audited:
- **Zero Arbitrary SQL:** `ADMIN` builds structured rules in `/fraud-rules` using `1–10` flat `AND`/`OR` conditions validated by `fn_validate_rule_config()` against whitelisted fields (`tx_amount`, `tx_count`, `total_amount`, `unique_recipients`) and operators (`>`, `<`, `>=`, `<=`, `=`, `!=`) with values `>= 0`.
- **Authorized Routines:** `sp_create_fraud_rule()`, `sp_update_fraud_rule()`, and `sp_set_fraud_rule_enabled()` enforce `ADMIN` authorization in PostgreSQL.
- **System-Wide Dynamic Evaluation:** `fn_scan_fraud_rules()` reads all currently enabled rules directly from `fraud_rules` on every scan (no app restart required), evaluates configurable rules per `(from_account, currency_code)` via `fn_eval_rule_condition()`, uses windowed `MAX(created_at) FILTER (WHERE matched IS TRUE)` to emit one alert per continuous matching window, and records up to `25` `window_transaction_ids` plus a snapshot of the rule conditions and measured values in `evidence_data`.

### 6.3 Migration 11 — Fraud Rule Lifecycle & Dismissed-Alert Retention (`sql/11_fraud_rule_lifecycle.sql`)
- **Soft Deletion of Custom Rules (`sp_delete_fraud_rule`):** Rejects deletion of built-in rules (`VELOCITY_BURST`, `LAYERING_CHAIN`). On custom rules, sets `is_enabled = FALSE` and merges `deleted`, `deleted_at`, `deleted_by_id`, `deleted_by` into `rule_config JSONB`. Future edits or re-enabling are blocked, scans skip deleted rules, and all historical `fraud_alerts` and audit log entries remain intact.
- **Dismissed-Alert Visibility Window (`fraud_alerts.dismissed_at TIMESTAMPTZ`):**
  - `PATCH /api/v1/fraud/alerts/{alert_id}` (with explicit `::varchar(10)` and `::bigint` PostgreSQL casts) sets `dismissed_at = now()` on `DISMISSED` and clears it to `NULL` on `OPEN`/`CONFIRMED`.
  - `GET /api/v1/fraud/alerts` hides expired dismissed alerts once `dismissed_at <= now() - make_interval(secs => retention)`, while `GET /api/v1/fraud/alerts/summary` preserves permanent historical counts and exposes `dismissed_retention_seconds` so the Next.js Risk Monitor timer stays synchronized.
  - **Retention Configuration (`APEX_DISMISSED_ALERT_RETENTION_SECONDS`):** [`.env.example`](file:///e:/Vs%20code%20work/Apex_Ledger/.env.example) sets `APEX_DISMISSED_ALERT_RETENTION_SECONDS=300` (5 minutes). In the current workspace code (`api/routers/fraud.py` line 20 and `ui/src/app/risk-monitor/page.tsx` line 67), the fallback when the variable is unset is `20` seconds for quick live demonstration; setting `APEX_DISMISSED_ALERT_RETENTION_SECONDS=300` (or `20`) updates backend filtering and frontend auto-removal immediately on FastAPI startup without any database migration.

---

## 7. SHA-256 Audit Chain, Authentication & Security

- **Hash Chain (`sql/03_triggers.sql`):** `fn_audit_row()` acquires `pg_advisory_xact_lock(827364)` and hashes `log_id | entity_name | record_id | action_type | previous_state | new_state | executed_by | recorded_at_utc | previous_hash` with SHA-256 (starting from genesis `'0'*64`). `fn_verify_audit_chain()` checks linkage and digests; `fn_verify_ledger_against_audit()` reconciles `journal_entries` against audit rows.
- **Session Cookies (`api/security.py`):** Signed via `itsdangerous.URLSafeTimedSerializer` with `APEX_SESSION_SECRET`, storing only `{uid, iat, last}` (never JWT, never roles or credentials). Cookie flags: `HttpOnly`, `SameSite=Strict`, `Path=/`, `Secure` under HTTPS, **15-minute idle timeout**, and **8-hour absolute limit**. Roles and `is_active` are re-queried from PostgreSQL on every request via `fn_get_user_session_profile(uid)`.
- **CSRF & Rate Limiting:** All mutating requests require `X-Requested-With: ApexLedger` (`verify_csrf_header`); failed logins are rate-limited (`5`/60s per IP+email, `20`/60s per IP).

---

## 8. Frontend Dashboards (`ui/`)

Every authenticated role loads a dedicated dashboard on `/`, backed exclusively by live PostgreSQL queries:
- **`/login` & `/register`:** Real sign-in + self-service customer onboarding (`fn_register_customer()` creates user, customer profile, and active account with derived 0.00 balance; redirects to `/login` with green success banner).
- **`/accounts`, `/transfers`, `/deposits`, `/transactions`:** Derived balances, CSV statements, masked recipient verification, confirmation modal with `Idempotency-Key`, teller/admin deposits, paginated journal detail modal (`TransactionDetailModal`), and admin freeze/activate + reversals.
- **`/fraud-rules` (`ADMIN`):** Visual Fraud Rule Builder, edit modal, enable/disable toggle, and soft-delete confirmation dialog for `CUSTOM_*` rules.
- **`/risk-monitor` (`COMPLIANCE_OFFICER`):** Active fraud rules summary (refreshed on open/focus/pre-scan), **Run Fraud Scan** trigger, alert investigation table, JSONB evidence + interactive `LayeringGraph`, alert triage, reversible TX workflow, historical summary counts, and auto-expiring dismissed alerts.
- **`/audit-trail` (`AUDITOR`), `/reports`, `/users`:** SHA-256 chain verifier, ledger parity audit table, operational reports, and admin user directory.

---

## 9. Installation, Database Migrations & Running Locally (Windows 11)

### Prerequisites
- PostgreSQL **16.x** (`psql`, `pg_dump`, `pg_restore`, `pgbench` on `PATH`)
- Python **3.11+** (tested with 3.13) & Node.js **20+ LTS**

### Step 1 — Fresh Isolated Database Build + Migrations 10 & 11
Protected databases (`apexledger_db`, `apexledger_test`) require `-ForceProtected` in `build.ps1` and `run_all.ps1`. Use an isolated database (e.g., `apexledger_v34_demo` or `apexledger_v34_test`):

```powershell
$env:PGHOST = "localhost"
$env:PGPORT = "5432"
$env:PGUSER = "postgres"
Set-ExecutionPolicy -Scope Process Bypass

# First-time passwordless setup (if needed)
.\setup_pgpass.ps1

# Base schema (01..07 + 09_auth)
.\build.ps1 -Db apexledger_v34_demo

# Apply Migration 10 (Custom Fraud Rule Builder) & Migration 11 (Lifecycle & Dismissal Retention)
psql -X -w -d apexledger_v34_demo -f sql\10_fraud_rule_builder.sql
psql -X -w -d apexledger_v34_demo -f sql\11_fraud_rule_lifecycle.sql

# Optional: populate repeatable Velocity + Layering fraud demo transfers (skips rebuild if already built)
.\scripts\setup_fraud_demo.ps1 -Db apexledger_v34_demo -RunScan
```

> **Note:** `scripts\setup_fraud_demo.ps1` calls `build.ps1`, so if running it on an already-migrated DB, apply `10_fraud_rule_builder.sql` and `11_fraud_rule_lifecycle.sql` **after** `setup_fraud_demo.ps1`. Both migrations are atomic (`BEGIN; ... COMMIT;`) and use `IF NOT EXISTS` so they are safe on existing populated databases.

### Step 2 — Start FastAPI Backend (`127.0.0.1:8000`)

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r api\requirements.txt

$env:APEX_DSN = "postgresql://apex_app_user:change_me_app@localhost:5432/apexledger_v34_demo"
$env:APEX_SESSION_SECRET = "replace-with-a-random-secret-at-least-32-characters-long"
# Optional: 300 (5 min, matching .env.example) or 20 (fast demo expiry; also current code fallback)
$env:APEX_DISMISSED_ALERT_RETENTION_SECONDS = "300"

.\.venv\Scripts\python.exe -m uvicorn main:app --app-dir api --host 127.0.0.1 --port 8000
```

Verify health: `Invoke-RestMethod http://127.0.0.1:8000/api/v1/health` → `{"status":"healthy"}`.

### Step 3 — Start Next.js Frontend (`http://localhost:3000`)

```powershell
Set-Location ui
npm install
$env:APEX_API_URL = "http://127.0.0.1:8000"
npm run dev
# Or production: npm run build ; npm run start -- -p 3000
```

Open `http://localhost:3000/login` (or `http://localhost:3000/register`).

### Seeded Demo Credentials (Password: `Password123!`)
- `admin@apex.test` (`ADMIN`)
- `compliance@apex.test` (`COMPLIANCE_OFFICER`)
- `auditor@apex.test` (`AUDITOR`)
- `teller@apex.test` (`TELLER`)
- `cust1@apex.test` .. `cust13@apex.test` (`CUSTOMER`; `ACC-0001..ACC-0012` PKR, `ACC-USD1` USD)

---

## 10. Testing Status & Known Limitations

### Latest Automated Test Results (Recorded Before Migrations 10 & 11)
- **PostgreSQL SQL, Concurrency & Backup Suite (`.\run_all.ps1 -Db apexledger_v34_test`):** `165 PASS, 0 FAIL`
- **FastAPI Smoke Tests (`api\smoke_test.py`):** `23/23 PASSED`
- **Auth & RBAC Isolation (`pytest api\test_auth.py api\test_rbac_isolation.py`):** `16 PASSED`
- **Extended API Suite (`api\test_api_extended.py`):** `13/13 PASSED`
- **Next.js Typecheck / Lint / Production Build + Playwright E2E:** `0 errors`, `6/6 PASSED`
- **Fraud Demo Dataset:** `1 VELOCITY_BURST` + `1 LAYERING_CHAIN` on `apexledger_v34_demo`

> **Important Disclosure:** Automated regression suites (`run_all.ps1`, `pytest`, `smoke_test.py`, `test_api_extended.py`, Playwright) were **not re-run** after Migrations 10 & 11 (`10_fraud_rule_builder.sql`, `11_fraud_rule_lifecycle.sql`, and lifecycle updates in `fraud.py` / `risk-monitor/page.tsx`) were added; those features were verified via targeted SQL inspection and manual workflow checks. Linux shell scripts (`build.sh`, `run_all.sh`) remain untested on Linux in this Windows environment.

### Known System Limitations
1. Preserving the strict **14-table constraint** means there is no server-side session revocation table (`logout` clears the browser cookie, and `is_active = FALSE` blocks users immediately, but an active user's stolen cookie remains valid until its 15m idle / 8h absolute expiry).
2. `LoginRateLimiter` stores attempt counters in Python process memory (resets on restart, single-process scope).
3. No MFA, password-reset flow, or PostgreSQL Row-Level Security (RLS) policies (isolation uses parameterized SQL predicates in FastAPI).
4. Audit integrity against a privileged `postgres`/`apex_owner` full-chain rewrite requires anchoring `head_hash` externally outside PostgreSQL.

Further reading:
- Full viva guide & system explanation: [`docs/PROJECT_EXPLANATION.md`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/PROJECT_EXPLANATION.md)
- Complete DFD, ERD & Abstraction specifications: [`docs/DFD_ERD.md`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/DFD_ERD.md)
- Previous v3.4 baseline notes: [`docs/ADDENDUM_v3.4.md`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/ADDENDUM_v3.4.md)
