# ApexLedger v3.4 — Complete Technical Explanation & Viva Preparation Guide

> **Purpose of This Guide:** This document teaches the complete **ApexLedger: Secure Banking Database with Fraud Detection (v3.4)** platform from first principles to line-level SQL, FastAPI, and Next.js implementation details—including customer self-registration, the **Visual Custom Fraud Rule Builder (Migration 10)**, and **Fraud Rule Lifecycle & Dismissed-Alert Retention (Migration 11)**—so every team member can demonstrate and defend the system confidently in an instructor evaluation or viva.

---

## 1. Project Introduction

**ApexLedger** is a core banking operations, transaction-processing, and fraud-monitoring system built with **PostgreSQL 16**, **FastAPI (Python)**, and **Next.js 15 (TypeScript)**. Unlike conventional CRUD web apps that store a mutable `balance` integer/float in an `accounts` table and adjust numbers in application memory, ApexLedger pushes financial correctness, concurrency locking, idempotency, rule-based fraud analytics, and cryptographic auditability **inside PostgreSQL 16**.

---

## 2. Problem Statement

Simplified banking software frequently fails under real operational stress due to six classic flaws:
1. **Unbalanced books & lost funds:** Executing `UPDATE accounts SET balance = balance - 500` without double-entry journal lines makes it impossible to reconcile total bank vault assets against customer deposit liabilities.
2. **Concurrent overdraft races:** Two parallel API requests can both read `balance = 1000` before either writes, overdrawing an account below zero.
3. **Database deadlocks:** Concurrent bidirectional transfers (`ACC-A → ACC-B` and `ACC-B → ACC-A`) locking rows in opposite order cause PostgreSQL `40P01` deadlock aborts.
4. **Duplicate execution on retries:** Network timeouts or user double-clicks can process the same transfer or cash deposit twice without transactional idempotency keys.
5. **Silent ledger tampering & missing fraud rules:** Direct `UPDATE`/`DELETE` statements can erase financial mistakes, while hardcoded fraud checks force code deployments whenever compliance thresholds change.
6. **Privilege leaks & client spoofing:** Backends that trust `acting_user_email` submitted by the browser or rely on hiding frontend sidebar buttons allow trivial impersonation and cross-customer data leaks.

---

## 3. Objectives

1. Maintain strictly **14 logical database tables** organized into five 3NF/BCNF subsystems across all migrations.
2. Enforce **double-entry bookkeeping** with an append-only, monthly range-partitioned `journal_entries` ledger and **derived account balances** (`SUM(CREDIT) - SUM(DEBIT)`).
3. Eliminate concurrent overdrafts and bidirectional deadlocks using ordered `SELECT ... FOR UPDATE` (`LEAST`/`GREATEST`) row locks and `DEFERRABLE INITIALLY DEFERRED` balance triggers.
4. Provide **SHA-256 request idempotency** (`idempotency_keys`) and **compensating reversals** (`sp_reverse_transaction`).
5. Combine built-in deterministic SQL fraud detection (`VELOCITY_BURST`, `LAYERING_CHAIN`) with an Admin-managed **Visual Custom Fraud Rule Builder** (`sql/10_fraud_rule_builder.sql`) and **soft-delete / dismissed-alert lifecycle** (`sql/11_fraud_rule_lifecycle.sql`).
6. Maintain a linear **SHA-256 audit hash chain** (`ledger_audit_log`) verified by two independent SQL verification routines.
7. Secure the system end to end with signed `HttpOnly` cookies (`itsdangerous`), CSRF headers, 5-role application RBAC, 3 least-privilege PostgreSQL roles, and SQL customer isolation.

---

## 4. Complete System Architecture

ApexLedger enforces a **strict three-tier security boundary**: the browser talks **only** to Next.js on the same origin (`http://localhost:3000`); Next.js forwards API calls server-to-server to FastAPI (`http://127.0.0.1:8000`); and FastAPI executes queries/stored procedures inside PostgreSQL (`127.0.0.1:5432`) as `apex_app_user`.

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

The browser never receives `APEX_DSN`, PostgreSQL credentials, `APEX_API_URL`, or `APEX_SESSION_SECRET`.

---

## 5. Frontend Architecture

The frontend (`ui/`) uses **Next.js 15 (App Router)**, **React**, **TypeScript**, **Tailwind CSS**, **TanStack Query**, **Zod**, **Recharts**, and **Lucide React**:
- **Dark Fintech Design Tokens:** `#080B16` background canvas, `#101426` cards, `#4169FF` accent blue, `#16C784` emerald success, `#F5A623` amber caution, and `#E45B68` red alerts.
- **Exact Money Handling (`ui/src/lib/money.ts`):** Monetary values cross JSON strictly as decimal strings (`"5000.00"`). TypeScript parses values into `BigInt` minor units (`cents`/`paisas`) so IEEE-754 floating-point rounding bugs (`0.1 + 0.2`) never occur.
- **Same-Origin Proxy (`ui/src/app/api/v1/[...path]/route.ts`):** Validates path segments against traversal (`SAFE_SEGMENT`), forwards `Cookie`, `Content-Type`, `Idempotency-Key`, and `X-Requested-With`, injects `X-Apex-Proxy: 1`, preserves all `Set-Cookie` headers (`getSetCookie()`), and forces `Cache-Control: no-store`.
- **Pages & Role Views:**
  - `/login` & `/register`: Authentication and customer self-onboarding.
  - `/` (`Overview`): Dynamically switches dashboard layout per authenticated role (`Customer`, `Teller`, `Admin`, `Compliance Officer`, `Auditor`).
  - `/accounts`, `/transfers`, `/deposits`, `/transactions`, `/fraud-rules` (`ADMIN`), `/risk-monitor` (`COMPLIANCE_OFFICER`), `/audit-trail` (`AUDITOR`), `/reports`, `/users` (`ADMIN`).
- **Real Data Sync:** On login/logout, `logout()` clears the TanStack Query cache (`queryClient.clear()`) so one user's financial state can never flash to the next user.

---

## 6. FastAPI Backend Architecture

The Python gateway (`api/`) is intentionally thin on accounting logic and strict on security:
- `api/main.py`: Configures `asyncpg` lifespan pool, strict CORS origins, security response headers (`Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`), and minimal `/api/v1/health` probe.
- `api/db.py`: Holds the `asyncpg` connection pool (`APEX_DSN`) and translates PL/pgSQL `RAISE EXCEPTION 'CODE: msg'` codes (`INSUFFICIENT_FUNDS` → `409`, `NOT_AUTHORIZED` → `403`, `ACCOUNT_NOT_FOUND` → `404`, `INVALID_INPUT` → `422`, `DeadlockDetectedError` → `503 RETRY`) into clean HTTP JSON errors.
- `api/security.py` & `api/dependencies.py`: Implement signed `HttpOnly` cookie serialization, sliding/absolute timeouts, CSRF validation, in-memory login rate limiting, and `require_roles(...)`.
- **Six Modular Routers:** `auth.py`, `accounts.py`, `money.py`, `fraud.py`, `audit.py`, `dashboards.py`.

---

## 7. PostgreSQL Database Architecture

PostgreSQL 16 (`sql/01_roles_db.sql` .. `sql/11_fraud_rule_lifecycle.sql`) serves as the **single source of truth**:
- Extensions required: **`pgcrypto` only** (for `crypt()`/`gen_salt('bf')` password hashing and `digest(..., 'sha256')` audit/idempotency hashing).
- All database timestamps run in **`UTC`** (`ALTER DATABASE ... SET timezone TO 'UTC'`).
- Business operations execute via **`SECURITY DEFINER`** procedures/functions owned by `apex_owner` with pinned `SET search_path = public, pg_temp`.

---

## 8. All 14 Logical Tables

Checking `pg_class` (`relkind IN ('r','p')` excluding child partitions) confirms **exactly 14 logical tables**:

| # | Subsystem | Table | Primary Key | Purpose & Key Columns (`02_schema.sql` + Migrations 10 & 11) |
|---|---|---|---|---|
| 1 | Identity & Access | `users` | `user_id` (`UUID`) | Login credentials (`email UNIQUE`, `password_hash`, `is_active`, `created_at`). |
| 2 | Identity & Access | `roles` | `role_id` (`INT`) | Fixed 5 roles (`role_name UNIQUE CHECK`: `ADMIN`, `COMPLIANCE_OFFICER`, `TELLER`, `AUDITOR`, `CUSTOMER`), `description`. |
| 3 | Identity & Access | `user_roles` | `(user_id, role_id)` | M:N mapping between `users` and `roles`, `assigned_at`. |
| 4 | Identity & Access | `customers` | `customer_id` (`UUID`) | Customer profile (`user_id UNIQUE FK`, `national_id UNIQUE`, `full_name`, `kyc_status`, `risk_score`). |
| 5 | Accounts & Ledger | `currencies` | `currency_code` (`CHAR(3)`) | Supported currencies (`PKR`, `USD`), `decimal_places` (`CHECK = 2`), `is_active`. |
| 6 | Accounts & Ledger | `ledger_accounts` | `ledger_account_id` (`UUID`) | Chart of accounts (`account_code UNIQUE`: `1000-PKR`, `2000-PKR`, `1000-USD`, `2000-USD`; `classification`, `currency_code`). |
| 7 | Accounts & Ledger | `accounts` | `account_id` (`UUID`) | Customer sub-ledgers (`account_number UNIQUE`, `account_type`, `status`, `single_transfer_limit`, `daily_transfer_limit`, `UNIQUE(account_id, ledger_account_id)`). **Zero `balance` column.** |
| 8 | Transaction Engine | `transactions` | `transaction_id` (`UUID`) | Immutable business event header (`reference_code UNIQUE`, `transaction_type`, `status`, `description`, `created_by`). |
| 9 | Transaction Engine | `journal_entries` | `(entry_id, created_at)` | **Partitioned by `RANGE (created_at)`.** Double-entry legs (`transaction_id`, `ledger_account_id`, nullable `account_id`, `entry_type`, `amount > 0`). |
| 10 | Transaction Engine | `transaction_reversals` | `reversal_id` (`BIGINT`) | Links `original_transaction_id` (`UNIQUE`) to `reversal_transaction_id` (`UNIQUE`), `reason`, `authorized_by`. |
| 11 | Transaction Engine | `idempotency_keys` | `(user_id, idempotency_key)` | Deduplicates retries (`request_hash CHAR(64)`, `response_status`, `response_body JSONB`). |
| 12 | Fraud Detection | `fraud_rules` | `rule_id` (`INT`) | Built-in & custom rules (`rule_code UNIQUE`, `rule_name`, `min_count`, `min_amount`, `window_seconds`, `severity`, `is_enabled`, **`+ [M10] rule_config JSONB`**). |
| 13 | Fraud Detection | `fraud_alerts` | `alert_id` (`BIGINT`) | Alert findings (`UNIQUE(rule_id, account_id, transaction_id)`, `alert_status`, `evidence_data JSONB`, `detected_at`, **`+ [M11] dismissed_at TIMESTAMPTZ`**). |
| 14 | Audit Trail | `ledger_audit_log` | `log_id` (`BIGSERIAL`) | Append-only SHA-256 hash chain (`entity_name`, `record_id`, `action_type`, `previous_state`, `new_state`, `executed_by`, `previous_hash`, `current_hash`). |

---

## 9. Entity Relationships

```mermaid
erDiagram
    users ||--o{ user_roles : "has"
    roles ||--o{ user_roles : "assigned"
    users ||--o| customers : "profile"
    users ||--o{ idempotency_keys : "reserves"
    users ||--o{ transactions : "creates"
    users ||--o{ transaction_reversals : "authorizes"

    customers ||--o{ accounts : "owns"
    currencies ||--o{ ledger_accounts : "denominates"
    ledger_accounts ||--o{ accounts : "classifies"
    ledger_accounts ||--o{ journal_entries : "posts_to"
    accounts ||--o{ journal_entries : "subledger"

    transactions ||--o{ journal_entries : "contains"
    transactions ||--o| transaction_reversals : "original_or_reversal"

    fraud_rules ||--o{ fraud_alerts : "triggers"
    accounts ||--o{ fraud_alerts : "flagged"
    transactions ||--o{ fraud_alerts : "evidenced_by"
```

- **Why `UNIQUE (account_id, ledger_account_id)` on `accounts`?** `journal_entries` carries a composite foreign key `(account_id, ledger_account_id)` referencing `accounts`. This makes it structurally impossible to post a USD journal line onto a PKR customer account, while allowing `account_id IS NULL` for bank-level Vault Cash (`1000-PKR` / `1000-USD`) legs because PostgreSQL skips composite FK checks when any referenced column is `NULL` (`MATCH SIMPLE`).

---

## 10. Database Normalization and Constraints

The schema satisfies **3NF and BCNF**:
- Every non-key column depends solely on the whole primary key (`user_roles`, `idempotency_keys`, `journal_entries` use composite keys cleanly; `currencies` and `ledger_accounts` eliminate transitive currency-name repetition from `accounts`).
- **Declarative Domain Constraints:** `CHECK` constraints verify positive amounts (`amount > 0`), valid statuses (`ACTIVE`/`FROZEN`/`CLOSED`, `POSTED`/`REVERSED`, `OPEN`/`DISMISSED`/`CONFIRMED`), valid severities (`LOW`/`MEDIUM`/`HIGH`), exact 2 decimal places (`decimal_places = 2`), minimum idempotency length (`>= 8`), and `original_transaction_id <> reversal_transaction_id`.
- **Intentional Denormalized Snapshots:** `fraud_alerts.evidence_data JSONB` and `ledger_audit_log.previous_state`/`new_state JSONB` store immutable point-in-time historical snapshots—not operational master state—so editing a rule later never falsifies past alerts or past audit records.

---

## 11. Double-Entry Accounting

In banking double-entry accounting, **Vault Cash (`1000-*`) is an Asset** (`ASSET`) and **Customer Deposits (`2000-*`) are a Liability** (`LIABILITY`—money the bank owes back to customers).
- For any customer account: **`Derived Balance = SUM(CREDIT) - SUM(DEBIT)`**.
  - A **`CREDIT`** increases a customer's account balance.
  - A **`DEBIT`** decreases a customer's account balance.
- **Fundamental Equation:** Every `transaction` must contain at least 2 journal rows and satisfy **`SUM(DEBIT) - SUM(CREDIT) = 0.00`** grouped by currency.

### Step-by-Step Numerical Lifecycle (PKR 5,000 Transfer)
Assume `ACC-0001` starts at `PKR 0.00` and receives a `PKR 10,000.00` cash deposit, then sends `PKR 5,000.00` to `ACC-0002`:
1. **Cash Deposit (`sp_deposit_funds`):**
   - `DEBIT` Vault Cash (`1000-PKR`, `account_id = NULL`): `10,000.00`
   - `CREDIT` `ACC-0001` (`2000-PKR`): `10,000.00`
   - Balance check at `COMMIT`: `10,000 - 10,000 = 0.00`. `ACC-0001 = 10,000.00`.
2. **Transfer (`sp_execute_transfer`):**
   - Locks `ACC-0001` & `ACC-0002` in sorted UUID order, validates `ACTIVE`, `PKR`, limits (`<= 100,000` single, `<= 500,000` daily), and `fn_account_balance(ACC-0001) = 10,000.00 >= 5,000.00`.
   - Posts `transactions` (`TRANSFER`, `POSTED`) and two `journal_entries`:
     - `DEBIT` `ACC-0001` (`2000-PKR`): `5,000.00`
     - `CREDIT` `ACC-0002` (`2000-PKR`): `5,000.00`
   - Resulting balances: `ACC-0001 = 5,000.00`, `ACC-0002 = 5,000.00`. Bank liability (`10,000.00`) equals Vault Cash (`10,000.00`).

---

## 12. Journal Entries and Derived Balances

- **Why no `balance` column on `accounts`?** Storing balance separately creates synchronization bugs if partial writes or race conditions occur. Deriving balance via `fn_account_balance()` and `v_account_balances` guarantees the UI and ledger can **never** disagree.
- **Monthly `RANGE` Partitioning (`sql/02_schema.sql`):** `journal_entries` is partitioned by `RANGE (created_at)` into **24 monthly partitions** (`2026-01` .. `2027-12`) via `fn_create_journal_partition(DATE)` plus `journal_entries_default`. Date-bounded statements prune irrelevant partitions.
- **Covering Index:** `idx_journal_account_created ON journal_entries (account_id, created_at DESC) INCLUDE (entry_type, amount)` allows PostgreSQL to compute balances via Index-Only Scans.

---

## 13. Stored Procedures and Functions

| File | Routine Signature / Name | Role | Responsibility |
|---|---|---|---|
| `04_routines` | `fn_has_role(p_user_id, p_role)` | Internal | Checks active role membership (`users.is_active` + `user_roles`). |
| `04_routines` | `fn_account_balance(p_account_id)` | Read | Returns `COALESCE(SUM(CREDIT) - SUM(DEBIT), 0)::numeric(15,2)`. |
| `04_routines` | `fn_idempotency_begin(...)` | Internal | Computes payload SHA-256 and reserves/replays `idempotency_keys`. |
| `04_routines` | `sp_deposit_funds(...)` | `TELLER`, `ADMIN` | Atomic idempotent cash deposit (`1000-*` Debit, customer Credit). |
| `04_routines` | `sp_execute_transfer(...)` | `CUSTOMER` (owner) | Ordered-locked, limit-checked, idempotent account-to-account transfer. |
| `04_routines` | `sp_reverse_transaction(...)` | `ADMIN`, `COMPLIANCE_OFFICER` | Compensating reversal with overdraft safety check. |
| `09_auth` | `sp_set_account_status(...)` | `ADMIN` | Updates `accounts.status` (`ACTIVE`/`FROZEN`/`CLOSED`); revokes prior Teller permission. |
| `09_auth` | `fn_authenticate_user(email, pw)` | Public Auth | Verifies active login + bcrypt `crypt()`, returns roles without exposing `password_hash`. |
| `09_auth` | `fn_get_user_session_profile(uid)` | Auth | Live active + role lookup per request. |
| `09_auth` | `fn_register_customer(...)` | Public Reg | Creates `users` + `CUSTOMER` role + `customers` + `ACTIVE` account (`0.00` balance). |
| `10_builder` | `fn_validate_rule_config(p_config)` | Internal | Validates whitelisted fields, operators, `AND`/`OR`, and `1–10` conditions. |
| `10_builder` | `fn_eval_rule_condition(...)` | Internal | Deterministic non-dynamic SQL condition evaluator (`CASE` on field & op). |
| `10_builder` | `sp_create_fraud_rule(...)` | `ADMIN` | Validates & creates `CUSTOM_*` configurable rule (`INOUT p_rule_id`). |
| `11_lifecycle` | `sp_update_fraud_rule(...)` | `ADMIN` | Updates built-in thresholds or custom rule config; blocks deleted rules. |
| `11_lifecycle` | `sp_set_fraud_rule_enabled(...)` | `ADMIN` | Toggles `is_enabled` & stamps `updated_by_id`; blocks deleted rules. |
| `11_lifecycle` | `sp_delete_fraud_rule(uid, rid, email)` | `ADMIN` | Soft-deletes custom rules (`deleted: true` in `rule_config`); blocks built-in rules. |
| `11_lifecycle` | `fn_scan_fraud_rules()` | `COMPLIANCE_OFFICER` | Runs `VELOCITY_BURST`, `LAYERING_CHAIN`, and active non-deleted custom rules. |
| `05_fraud_audit` | `fn_verify_audit_chain()` | `AUDITOR` | Recomputes SHA-256 chain from `log_id = 1` to tip. |
| `05_fraud_audit` | `fn_verify_ledger_against_audit()` | `AUDITOR` | Cross-verifies every `journal_entries` row against `ledger_audit_log`. |
| `05_fraud_audit` | `fn_recent_audit_events(limit, entity)` | `AUDITOR` | Returns latest decrypted/JSON audit records. |

---

## 14. Database Triggers

Defined in `sql/03_triggers.sql` and extended in `sql/10_fraud_rule_builder.sql`:
1. **`trg_balance_on_journal` & `trg_balance_on_transaction` (`DEFERRABLE INITIALLY DEFERRED`):** Fire at `COMMIT` to verify each transaction has `>= 2` journal entries and balances to `0.00` per currency—necessary because inserting Line 1 (`DEBIT`) temporarily unbalances a transaction until Line 2 (`CREDIT`) is inserted in the same `COMMIT`.
2. **`trg_journal_immutable` & `trg_audit_immutable` (`BEFORE UPDATE OR DELETE`) + `*_no_truncate`:** Execute `fn_block_mutation()`, refusing any direct edits, deletes, or truncates on `journal_entries` and `ledger_audit_log`.
3. **`trg_guard_transaction` (`BEFORE UPDATE OR DELETE` on `transactions`):** Executes `fn_guard_transaction()`, permitting only `status: POSTED → REVERSED` while freezing all other fields.
4. **`trg_audit_journal`, `trg_audit_transactions`, `trg_audit_accounts`, and `trg_audit_fraud_rules` (`M10`):** Execute `fn_audit_row()`, capturing `OLD`/`NEW` JSONB snapshots into `ledger_audit_log`.

---

## 15. Transaction Processing

Every financial API request runs inside an explicit PostgreSQL transaction block (`async with c.transaction():`):
1. Reserves or replays the `idempotency_keys` record.
2. Locks relevant `accounts` rows (`FOR UPDATE`).
3. Inserts `transactions` (`POSTED`) and balanced `journal_entries` rows (routed automatically to the matching `journal_entries_YYYY_MM` partition).
4. Audit triggers append SHA-256 audit rows under `pg_advisory_xact_lock(827364)`.
5. At `COMMIT`, deferred constraint triggers verify `SUM(DEBIT) = SUM(CREDIT)`. If any step fails, PostgreSQL rolls back the entire transaction—including the idempotency lock—so the client can safely retry.

---

## 16. ACID Properties

- **Atomicity:** Transaction headers, both journal legs, idempotency response state, and audit chain rows commit or abort as one unit.
- **Consistency:** Deferred double-entry checks, `CHECK (amount > 0)`, currency equality, and daily limits prevent invalid states.
- **Isolation:** `SELECT ... FOR UPDATE` serializes conflicting balance reads on the same account without blocking unrelated accounts.
- **Durability:** Committed PostgreSQL WAL transactions persist across restarts and are verified via `pg_dump`/`pg_restore` backup testing (`09_backup_restore.ps1`).

---

## 17. Concurrency and Deadlock Prevention

Suppose `ACC-0001` holds `PKR 1,000.00` and 8 parallel clients attempt to withdraw `PKR 300.00` simultaneously:
- **Without locking:** All 8 read `1,000 >= 300` before any write commits, resulting in negative balances (proven in concurrency test `C2`).
- **With `SELECT ... FOR UPDATE` (`sp_execute_transfer`):** Only 1 session locks `ACC-0001` at a time. The first 3 succeed (`100.00` remaining) and the remaining 5 see `< 300.00` and fail cleanly with `INSUFFICIENT_FUNDS` (verified in test `C1`).
- **Eliminating Deadlocks (`LEAST`/`GREATEST`):** If TX1 sends `A → B` while TX2 sends `B → A`, locking in sender-first order causes a circular wait deadlock. `sp_execute_transfer` computes:
  ```sql
  v_first  := LEAST(p_from_account_id, p_to_account_id);
  v_second := GREATEST(p_from_account_id, p_to_account_id);
  ```
  Every transaction locks accounts in identical ascending UUID order, making circular-wait deadlocks mathematically impossible (`0` deadlocks across 400 concurrent bidirectional transfers in test `C3`).

---

## 18. Idempotency

Both `POST /api/v1/deposits` and `POST /api/v1/transfers` require an `Idempotency-Key` header (`>= 8` characters). Inside `fn_idempotency_begin()`:
- PostgreSQL hashes the operation and request fields (`SHA-256`) and attempts `INSERT INTO idempotency_keys ... ON CONFLICT (user_id, idempotency_key) DO NOTHING`.
- **Duplicate network retry (same user + same key + same hash):** Returns the originally stored `transaction_id` without posting duplicate journal lines.
- **Key collision (same user + same key + different payload/amount/recipient):** Raises `IDEMPOTENCY_KEY_REUSED` (`409 Conflict`).

---

## 19. Reversal Mechanism

Under double-entry rules, posted transactions are **never deleted**. Instead, an `ADMIN` or `COMPLIANCE_OFFICER` calls `POST /api/v1/transfers/{tx_id}/reverse` with a mandatory `reason` (`sp_reverse_transaction`):
1. Locks `transactions` (`FOR UPDATE`) and checks `status = 'POSTED'`.
2. Checks whether subtracting previously credited amounts would push any recipient below `0.00` (`REVERSAL_WOULD_OVERDRAW`, `409 Conflict`).
3. Transitions the original transaction `status` from `POSTED` to `REVERSED`.
4. Posts a **new** transaction (`transaction_type = 'REVERSAL'`, `status = 'POSTED'`) containing mirrored `DEBIT`/`CREDIT` lines for every original journal line.
5. Inserts a link row in `transaction_reversals`.

---

## 20. Built-in Fraud Detection

> **Academic & Technical Honesty:** ApexLedger's fraud detection rules are **deterministic, rule-based SQL analytics** inside `fn_scan_fraud_rules()`, **not** machine-learning or neural-network models.

Both built-in rules operate on `v_transfer_edges`, which reads only `POSTED` `TRANSFER` transactions (reversed transfers drop out automatically):

### 20.1 `VELOCITY_BURST` (SQL Sliding Window Functions)
- **Seeded Config:** `min_count = 5`, `min_amount = 0`, `window_seconds = 60`, `severity = 'MEDIUM'`.
- **Mechanism:** Uses `WINDOW win AS (PARTITION BY e.from_account ORDER BY e.created_at RANGE BETWEEN make_interval(secs => r.window_seconds) PRECEDING AND CURRENT ROW)` to count outgoing transfers (`n_in_window`) and sum volume (`total_in_window`). `LAG(n_in_window)` detects the exact edge where `n_in_window` crosses from `< 5` to `>= 5`, preventing alert spam on a 6th/7th burst transfer.

### 20.2 `LAYERING_CHAIN` (Cycle-Safe Recursive CTE)
- **Seeded Config:** `min_count = 3` hops, `min_amount = 50000`, `window_seconds = 86400` (24 hours), `severity = 'HIGH'`.
- **Three-Hop Demonstration (`scripts/setup_fraud_demo.ps1`):**
  ```text
  ACC-0003 ──(PKR 60,000)──▶ ACC-0004 ──(PKR 58,000)──▶ ACC-0005 ──(PKR 55,000)──▶ ACC-0006
  ```
- **Mechanism:** `WITH RECURSIVE chain`:
  1. Anchors on qualifying large transfers (`>= min_amount`) whose sender did **not** already receive a qualifying transfer inside the window (suppresses partial sub-chain duplicate alerts).
  2. Recurses forward across edges (`e.from_account = c.tip`) with strictly advancing timestamps (`e.created_at > c.last_at`), total elapsed time `<= 86400s`, cycle guard `NOT (e.to_account = ANY(c.path))`, and maximum depth `c.hops < 5`.
  3. Emits the longest chain (`hops >= 3`) per starting transfer via `DISTINCT ON (first_tx)`.

---

## 21. Visual Custom Fraud Rule Builder (Migration 10)

Migration 10 (`sql/10_fraud_rule_builder.sql`) empowers an **`ADMIN`** to define new fraud detection rules visually in `/fraud-rules` without writing SQL, restarting FastAPI, or breaking the 14-table constraint:
1. **Admin UI Form (`/fraud-rules`):** Configures `rule_name` (`>= 3` chars), `severity` (`LOW`/`MEDIUM`/`HIGH`), `window_seconds` (`> 0`), `is_enabled`, flat `logic` (`AND` or `OR`), and **`1 to 10` conditions** (nested expressions and custom SQL are intentionally excluded).
2. **Supported Fields & Operators:**
   - **Fields:** `tx_amount` (individual transfer amount), `tx_count` (outgoing transfers in window), `total_amount` (sum of outgoing transfers in window), `unique_recipients` (distinct receivers in window).
   - **Operators:** `>`, `<`, `>=`, `<=`, `=`, `!=` against numeric thresholds `>= 0`.
3. **FastAPI Security & Validation (`api/routers/fraud.py`):** Verifies `apex_session` cookie, enforces `require_roles("ADMIN")`, checks `X-Requested-With: ApexLedger` CSRF header, validates Pydantic `RuleCreateIn` / `RuleUpdateIn` with `Decimal` thresholds, and calls `sp_create_fraud_rule()` / `sp_update_fraud_rule()` / `sp_set_fraud_rule_enabled()`.
4. **PostgreSQL Storage & Validation (`fraud_rules.rule_config JSONB`):** Calls `fn_validate_rule_config()` to strictly verify `rule_type = 'CONFIGURABLE'`, valid fields/operators, and `1–10` conditions, generates a unique `CUSTOM_XXXXXXXX` `rule_code`, writes `rule_config JSONB`, and fires `trg_audit_fraud_rules` into `ledger_audit_log`.

### Two Practical Custom Rule Examples
- **Example A — High Single Transfer Monitor:**
  - Config: `tx_amount >= 50000`, `window_seconds = 3600`, `logic = AND`, `severity = HIGH`.
  - Execution: When a customer transfers `PKR 60,000.00`, `fn_eval_rule_condition('tx_amount', '>=', 50000, 60000, ...)` evaluates to `TRUE` in the `PKR` partition for that sender account, triggering a `HIGH` alert. If another `PKR 60,000.00` transfer happens 90 minutes later (after `3600s` expires), window-edge logic (`w.created_at > w.prev_match_at + interval '3600 seconds'`) triggers a fresh alert for the new activity window.
- **Example B — Rapid Multi-Recipient Transfers:**
  - Config: `tx_count >= 5 AND unique_recipients >= 3`, `window_seconds = 300`, `severity = HIGH`.
  - Execution Semantics: For each outgoing `POSTED` transfer row `b`, PostgreSQL evaluates the sliding lookback window `[b.created_at - 300s, b.created_at]` grouped by `(b.from_account, b.currency_code)`. It counts outgoing transfers (`tx_count`) and distinct `to_account` recipients (`unique_recipients`) inside that 5-minute window up to row `b`. Both conditions must hold simultaneously (`bool_and(...)`) for row `b` to match. Because currency partitioning separates `PKR` and `USD`, thresholds never mix different currencies.

Once committed by `ADMIN`, `/risk-monitor` displays the newly enabled rule to the `COMPLIANCE_OFFICER` (refreshed on mount, browser focus, and pre-scan), and the very next **Run Fraud Scan** evaluates it live.

---

## 22. Custom Rule Evaluation in PostgreSQL

Inside `fn_scan_fraud_rules()` (`10_fraud_rule_builder.sql` / `11_fraud_rule_lifecycle.sql`), configurable rules execute without dynamic SQL (`EXECUTE`)—eliminating SQL injection:
1. **Per-Currency Partitioning:** Evaluates `v_transfer_edges` joined with `accounts` and `ledger_accounts` inside `PARTITION BY b.from_account, b.currency_code ORDER BY b.created_at` (`RANGE BETWEEN make_interval(secs => r.window_seconds) PRECEDING AND CURRENT ROW`).
2. **Non-Dynamic Evaluator (`fn_eval_rule_condition`):** Uses strict `CASE` branches over whitelisted field names and comparison operators—zero string concatenation.
3. **Time-Aware Window-Edge Alerting:** Computes:
   ```sql
   max(ev.created_at) FILTER (WHERE ev.matched IS TRUE) OVER (
       PARTITION BY ev.from_account, ev.currency_code
       ORDER BY ev.created_at, ev.transaction_id
       ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
   ) AS prev_match_at
   ```
   Emits an alert **only** when `w.matched IS TRUE` AND (`w.prev_match_at IS NULL` OR `w.created_at > w.prev_match_at + make_interval(secs => r.window_seconds)`). Intervening non-matching transfers inside an active alert window do **not** spuriously trigger extra alerts, while activity after the window expires opens a new alert cleanly.

---

## 23. Fraud Rule Lifecycle Management (Migration 11)

While Migration 10 introduced configurable custom rule creation and dynamic scanning, **Migration 11 (`sql/11_fraud_rule_lifecycle.sql`)** governs end-of-life rules and dismissed alert visibility—without adding tables:
1. **Soft Deletion Only (`sp_delete_fraud_rule`):** Physically deleting `fraud_rules` rows would break foreign keys from historical `fraud_alerts` and erase audit history. Instead, `ADMIN` calls `DELETE /api/v1/fraud/rules/{rule_id}`, invoking `sp_delete_fraud_rule(user_id, rule_id, email)`:
   - Rejects attempts to delete built-in rules (`VELOCITY_BURST`, `LAYERING_CHAIN`).
   - Sets `is_enabled = FALSE` and merges `{"deleted": true, "deleted_at": "...", "deleted_by_id": "...", "deleted_by": "..."}` inside `fraud_rules.rule_config JSONB`.
   - Fires `trg_audit_fraud_rules` into the SHA-256 `ledger_audit_log`.
2. **Post-Deletion Guards:** Updated `sp_update_fraud_rule` and `sp_set_fraud_rule_enabled` block any edits or re-enabling of soft-deleted rules; `GET /api/v1/fraud/rules` and `fn_scan_fraud_rules()` filter out `deleted = true` rules, while all historical `fraud_alerts` retain their rule name and evidence untouched.

---

## 24. Alert Investigation and Retention

- **Alert Triage (`PATCH /api/v1/fraud/alerts/{alert_id}`):** Exclusive to `COMPLIANCE_OFFICER`. Validates status in `('OPEN', 'DISMISSED', 'CONFIRMED')` and runs with explicit PostgreSQL parameter casts (`$1::varchar(10)`, `$2::bigint`—fixing an `asyncpg` `AmbiguousParameterError` caused by reusing `$1` in a `CASE` expression):
  - `DISMISSED` sets `dismissed_at = now()`.
  - `OPEN` or `CONFIRMED` resets `dismissed_at = NULL`.
- **Configurable Retention (`APEX_DISMISSED_ALERT_RETENTION_SECONDS`):**
  - `GET /api/v1/fraud/alerts` keeps `DISMISSED` alerts visible until `dismissed_at <= now() - make_interval(secs => retention)`, then excludes them from the active queue—even across status filters, page refreshes, or re-logins (enforced in SQL, not just a client timer).
  - **Environment vs. Fallback Note:** [`.env.example`](file:///e:/Vs%20code%20work/Apex_Ledger/.env.example) sets `APEX_DISMISSED_ALERT_RETENTION_SECONDS=300` (5 minutes). In the current workspace code (`api/routers/fraud.py` line 20 and `ui/src/app/risk-monitor/page.tsx` line 67), the fallback when unset is `20` seconds for rapid demo testing. Setting `APEX_DISMISSED_ALERT_RETENTION_SECONDS` on FastAPI startup dynamically controls both SQL filtering and the frontend auto-removal timer (via `dismissed_retention_seconds` returned by `GET /api/v1/fraud/alerts/summary`) without any database migration.
  - **Permanent Historical Storage:** Expired dismissed alerts are **never** deleted from `fraud_alerts`, and `GET /api/v1/fraud/alerts/summary` (`total_alerts`, `open_alerts`, `confirmed_alerts`, `dismissed_alerts`) counts every row in PostgreSQL.

---

## 25. Fraud Evidence and JSONB

Every alert writes structured, self-contained `evidence_data JSONB` so compliance officers can explain why it fired even if the Admin edits the rule later:
- **`VELOCITY_BURST`:** `rule`, `transfers_in_window`, `total_amount`, `window_seconds`, `threshold`, `window_start`, `window_end`.
- **`LAYERING_CHAIN`:** `rule`, `hops`, `account_path`, `transaction_ids`, `min_amount`, `window_seconds`, `started_at`, `last_hop_at` (rendered visually by `LayeringGraph` in `/risk-monitor`).
- **`CONFIGURABLE` Custom Rules:** `rule`, `rule_id`, `rule_name`, `severity`, `logic`, `window_seconds`, `currency_code`, `conditions` (exact snapshot at scan time), `measured` (`tx_amount`, `tx_count`, `total_amount`, `unique_recipients`, `window_start`, `window_end`), `window_tx_count`, `window_transaction_ids_capped` (`tx_count > 25`), and `window_transaction_ids` (up to `25` outgoing transfers in the window, avoiding oversized JSONB payloads).

---

## 26. Authentication and Sessions

- **Login & Registration (`api/routers/auth.py`):** `fn_authenticate_user` verifies `is_active = TRUE` and bcrypt `crypt()`. `fn_register_customer` self-onboards new customers (`CUSTOMER` role, verified customer row, and active `PKR`/`USD` account with `0.00` derived balance).
- **Signed `HttpOnly` Cookies (`api/security.py`):** Cookie `apex_session` uses `itsdangerous.URLSafeTimedSerializer` carrying `{uid, iat, last}` with `HttpOnly`, `SameSite=Strict`, `Path=/`, `Secure` under HTTPS, **15-minute sliding idle timeout**, and **8-hour absolute limit**.
- **Why not JWT?** Avoiding JWT keeps role state out of browser tokens: every request queries `fn_get_user_session_profile(uid)` in PostgreSQL, so disabling a user (`is_active = FALSE`) blocks access immediately.
- **CSRF & Rate Limiting:** Mutating routes require `X-Requested-With: ApexLedger` (`verify_csrf_header`); failed logins are rate-limited (`5`/60s per IP+email, `20`/60s per IP).

---

## 27. Application RBAC

Every route uses FastAPI `require_roles(...)`. Hiding UI links is purely visual; authorization is enforced server-side and in SQL:

| Capability | `CUSTOMER` | `TELLER` | `ADMIN` | `COMPLIANCE_OFFICER` | `AUDITOR` |
|---|---|---|---|---|---|
| Self-register (`/auth/register`) | Public | — | — | — | — |
| Own accounts & CSV statements | Yes (`404` other) | `403` | `403` | `403` | `403` |
| Transfer from own account | Yes (`404` other) | `403` | `403` | `403` | `403` |
| Masked recipient lookup | Yes | Yes | `403` | `403` | `403` |
| Search customer accounts | Own only (SQL) | Yes | Yes | Yes (read-only) | `403` |
| Cash deposits (`/deposits`) | `403` | Yes | Yes | `403` | `403` |
| Freeze / activate accounts | `403` | `403` | **Yes** | `403` | `403` |
| Reverse transactions | `403` | `403` | Yes | Yes | `403` |
| View active fraud rules | `403` | `403` | Yes | Yes (read-only) | `403` |
| Create / edit / toggle / soft-delete rules | `403` | `403` | **Yes** | `403` | `403` |
| Fraud scan & alert triage | `403` | `403` | `403` | **Yes** | `403` |
| Audit verify & audit events | `403` | `403` | `403` | `403` | **Yes** |
| System KPIs, user directory | `403` | `403` | **Yes** | `403` | `403` |

---

## 28. PostgreSQL Privileges

Application roles (who the user is in the bank) sit **above** PostgreSQL database roles (what FastAPI is allowed to touch):
- **`apex_owner`:** Owns tables, triggers, views, and `SECURITY DEFINER` routines.
- **`apex_app_user`:** Used by FastAPI's `asyncpg` pool. Explicitly **denied** `SELECT` on `users.password_hash`, `ledger_audit_log`, and `idempotency_keys`, and denied direct `INSERT`/`UPDATE`/`DELETE` on `transactions`, `journal_entries`, `accounts`, and `fraud_rules`. Migration 11 granted `UPDATE (alert_status, dismissed_at) ON fraud_alerts`.
- **`apex_auditor`:** Read-only verifier role (`ledger_audit_log` + audit functions only).

---

## 29. SHA-256 Audit Chain

Every change on `journal_entries`, `transactions`, `accounts`, and `fraud_rules` (via `trg_audit_fraud_rules`) fires `fn_audit_row()`:
1. Acquires `pg_advisory_xact_lock(827364)` so parallel commits cannot read the same tip hash and fork the chain (`0` forks verified in `C5`).
2. Reads latest `current_hash` (or genesis `repeat('0', 64)`).
3. Computes `SHA-256(log_id | entity_name | record_id | action_type | previous_state | new_state | executed_by | recorded_at_utc | previous_hash)`.
4. `fn_verify_audit_chain()` checks hash links (`LINK_BROKEN`) and recomputes SHA-256 (`HASH_MISMATCH`); `fn_verify_ledger_against_audit()` cross-checks `journal_entries` rows (`ROW_DIFFERS_FROM_AUDIT`, `LEDGER_ROW_MISSING`, `NO_AUDIT_RECORD`).

---

## 30. Database Abstraction Levels

Documented with diagrams in [`docs/DFD_ERD.md`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/DFD_ERD.md):
- **External Level (`DB_Abstraction_01`):** 5 role-scoped UI/API workspaces plus 2 PostgreSQL read views (`v_account_balances`, `v_transfer_edges`).
- **Conceptual Level (`DB_Abstraction_02`):** Strictly 14 logical tables in 5 subsystems + Migrations 10 & 11 columns (`rule_config`, `dismissed_at`).
- **Internal Level (`DB_Abstraction_03`):** 24 monthly `journal_entries` partitions + default, 3 B-Tree indexes (`idx_journal_account_created` covering index), triggers, advisory locks, and 3 PostgreSQL roles.

---

## 31. DFD Explanation

Full DFD specifications and quality audits appear in [`docs/DFD_ERD.md`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/DFD_ERD.md):
- **Level 0 (`DFD_00`):** Process `0.0 ApexLedger v3.4 Platform` exchanging requests/responses with `Customer`, `Teller`, `Administrator`, `Compliance Officer`, and `Auditor`.
- **Level 1 (`DFD_01`):** Six core processes (`1.0 Auth/Onboarding`, `2.0 Accounts`, `3.0 Money Posting`, `4.0 Fraud Rules & Risk Monitor`, `5.0 Audit Trail`, `6.0 Dashboards/Reports`) mapped to `D1–D14`.
- **Level 2 (`DFD_02`), 2A (`DFD_02A`), & 2B (`DFD_02B`):** Decompose money posting (idempotency → ordered locking → double entry → deferred check / reversals → SHA-256 audit) and fraud lifecycle (custom rule CRUD & soft deletion → dynamic multi-currency scanning → alert triage, configurable retention & reversal-aware rescanning).

---

## 32. ERD Explanation

Six modular ERDs (`ERD_00`..`ERD_05`) in [`docs/diagrams/`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/) map every primary key, unique constraint, foreign key, cardinality (`1:0..1`, `1:0..N`, `1:2..N`, `M:N`), partitioning rule, and Migrations 10/11 column extension across all 14 logical tables.

---

## 33. API Request Lifecycle

Tracing `POST /api/v1/transfers`:
1. User confirms transfer in `/transfers`; React generates UUID `Idempotency-Key` and calls same-origin `fetch("/api/v1/transfers")` with `X-Requested-With: ApexLedger`.
2. Next.js `[...path]/route.ts` forwards cookies, CSRF, `Idempotency-Key`, and `X-Apex-Proxy: 1` to FastAPI `:8000`.
3. FastAPI verifies CSRF (`require_csrf`), verifies `apex_session` signature/expiry (`itsdangerous`), queries PostgreSQL `fn_get_user_session_profile`, checks `require_roles("CUSTOMER")`, validates Pydantic `Decimal` amount (`<= 2` decimals), and checks ownership (`WHERE c.user_id = $uid`).
4. Inside `async with c.transaction():`, FastAPI runs `CALL sp_execute_transfer(...)` as `apex_app_user`.
5. PostgreSQL executes idempotency check, `LEAST`/`GREATEST` locks, balance/limit validation, `transactions` + `journal_entries` inserts, audit triggers, and deferred balance check at `COMMIT`.
6. FastAPI refreshes sliding cookie if needed and returns JSON; Next.js proxies it back, and TanStack Query invalidates stale account/transaction queries.

---

## 34. Complete Demo Workflow

1. **Customer Registration & Sign-In:** Register a new customer on `/register`, verify redirect to `/login` with the green success notification, sign in, and observe active `0.00` account with guidance requiring a teller/admin deposit first.
2. **Teller Deposit (`teller@apex.test`):** Search the new customer or `ACC-0001` in `/deposits` and deposit `PKR 25,000.00`.
3. **Customer Transfer & Isolation (`cust1@apex.test`):** In `/transfers`, click **Verify Recipient** for `ACC-0002` (masked name only), transfer `PKR 5,000.00`, inspect double-entry lines in `/transactions`, and verify `403`/`404` protection against unauthorized routes/accounts.
4. **Admin Account Controls & Visual Rule Builder (`admin@apex.test`):** Freeze & re-activate an account in `/accounts`; open `/fraud-rules` → create a custom rule (e.g., `High Single Transfer Monitor`, `tx_amount >= 50000`, `HIGH`) → edit or toggle → verify soft deletion (`CUSTOM_*` only; built-in rules protected).
5. **Compliance Fraud Scan, Evidence, Retention & Reversal (`compliance@apex.test`):** Open `/risk-monitor`, confirm newly active custom rule is listed, click **Run Fraud Scan** on `apexledger_v34_demo` (detects `VELOCITY_BURST`, `LAYERING_CHAIN`, and matching custom alerts), inspect `LayeringGraph` and `evidence_data`, dismiss an alert to demonstrate timed removal via `APEX_DISMISSED_ALERT_RETENTION_SECONDS` while historical summary counts remain accurate, and reverse a suspicious transfer to demonstrate reversal-aware rescanning.
6. **Auditor Integrity Verification (`auditor@apex.test`):** Open `/audit-trail`, click **Run Verification**, confirm `CHAIN INTACT`, `0` ledger discrepancies, and `fraud_rules` audit events recorded in the SHA-256 chain.

---

## 35. Testing and Results

### Latest Executed Automated Verification (Recorded Prior to Migrations 10 & 11)
| Suite | Target | Verified Result |
|---|---|---|
| `.\run_all.ps1 -Db apexledger_v34_test` (SQL, `pgbench` concurrency, `pg_dump`/`pg_restore`) | `apexledger_v34_test` | **`165 PASS, 0 FAIL`** |
| `api\smoke_test.py` (Core API money/fraud/audit flows) | `apexledger_v34_test` | **`23/23 PASSED`** |
| `pytest api\test_auth.py api\test_rbac_isolation.py` | `apexledger_v34_test` | **`16 PASSED, 0 FAILED`** |
| `api\test_api_extended.py` (Read endpoints, parity, policies) | `apexledger_v34_test` | **`13/13 PASSED`** |
| `ui/` (`typecheck`, `lint`, `build`) + Playwright E2E | `apexledger_v34_demo` | **`0 errors`, `6/6 PASSED`** |
| `.\scripts\setup_fraud_demo.ps1 -Db apexledger_v34_demo -RunScan` | `apexledger_v34_demo` | **`VELOCITY_BURST`: 1, `LAYERING_CHAIN`: 1** |

- **Explicit Note on Earlier vs. Latest Totals:** Earlier baseline reports cited `167` SQL checks and `31` auth checks on Linux PostgreSQL 16.15, followed by `161` SQL checks and `15` pytest checks at initial v3.4 sign-off, and `165` SQL / `16` pytest / `6/6` Playwright after customer registration was added. Those represent different suite revisions and must not be assumed line-for-line identical.
- **Post-Migration Status:** Automated suites (`run_all.ps1`, `pytest`, `smoke_test.py`, `test_api_extended.py`, Playwright) were **not re-executed** after Migrations 10 & 11 (`10_fraud_rule_builder.sql`, `11_fraud_rule_lifecycle.sql`) were implemented; Migrations 10 & 11 were verified via source audit and targeted manual demonstrations. Linux `.sh` scripts remain untested in this Windows environment.

---

## 36. Limitations

1. **No Server-Side Cookie Revocation Table:** Strictly preserving **14 logical tables** prevented adding a 15th `sessions` table. Logout clears the browser cookie and DB deactivation (`is_active = FALSE`) blocks requests immediately, but a stolen cookie for an active user stays valid until its 15m idle or 8h absolute expiry.
2. **In-Memory Rate Limiting:** `LoginRateLimiter` resets on FastAPI restart and is per-worker.
3. **No MFA, Password Reset, or PostgreSQL RLS:** Customer isolation relies on parameterized SQL predicates in FastAPI rather than PostgreSQL RLS policies.
4. **No External Hash Anchoring:** A privileged `postgres`/`apex_owner` attacker rewriting the entire `ledger_audit_log` chain from row 1 would pass internal SQL verifiers without an external `head_hash` anchor.
5. **Custom Rule Evaluation Scope:** Visual rules intentionally support flat `AND`/`OR` (`1–10` conditions across 4 metrics) rather than nested parentheses or recursive multi-hop traversal (which remains exclusive to `LAYERING_CHAIN`).

---

## 37. Future Improvements

- Externalize session revocation and rate limiting via Redis (zero new SQL tables).
- Export periodic `head_hash` checkpoints to immutable external WORM storage/syslog.
- Add TOTP MFA, self-service password reset, and automated test coverage specifically exercising `10_fraud_rule_builder.sql` and `11_fraud_rule_lifecycle.sql` inside `run_all.ps1` and CI Linux runners.
- Align legacy prose in `sql/07_seed.sql` `roles.description` with enforced v3.4 RBAC boundaries.

---

## 38. Viva Questions and Answers (30 Key Questions)

1. **Why PostgreSQL 16 over MySQL or MongoDB?** `DEFERRABLE INITIALLY DEFERRED` constraint triggers, `SECURITY DEFINER` with pinned `search_path`, declarative monthly partitioning with cloned triggers, `RANGE` window frames + `WITH RECURSIVE`, `pg_advisory_xact_lock`, and `pgcrypto`.
2. **Why double-entry accounting?** Guarantees every movement balances (`SUM(DEBIT) = SUM(CREDIT)` per currency) and reconciles Vault Assets against Customer Deposit Liabilities.
3. **Why strictly 14 logical tables?** Enforces cohesive normalization across 5 subsystems with zero schema bloat even after adding registration, rule builder (`rule_config`), and alert retention (`dismissed_at`).
4. **Why no `balance` column on `accounts`?** Mutable stored balances can drift under bugs or races; deriving balance from `journal_entries` makes ledger drift impossible.
5. **Why partition `journal_entries`?** Keeps append-only indexes compact and speeds date-filtered statements via PostgreSQL partition pruning.
6. **Why use `DEFERRABLE INITIALLY DEFERRED` triggers?** Multi-line entries are momentarily unbalanced between inserting the `DEBIT` leg and `CREDIT` leg; deferring checks to `COMMIT` enforces transaction-level balance atomically.
7. **What is idempotency and how is it built?** Replaying the exact `Idempotency-Key` + SHA-256 request hash returns the same `transaction_id`; reusing a key with a modified payload returns `409 IDEMPOTENCY_KEY_REUSED`.
8. **What is a deadlock and how do we prevent it?** A circular lock wait between `A→B` and `B→A`. Locking rows in ascending UUID order (`LEAST` then `GREATEST` `FOR UPDATE`) eliminates circular waits completely.
9. **Why `SELECT ... FOR UPDATE` instead of table locks?** Serializes only the involved customer accounts without blocking unrelated customers' transfers.
10. **What is a compensating reversal?** Marks the original transaction `REVERSED` and posts a new mirrored `REVERSAL` transaction without ever deleting posted journal rows.
11. **Why `SECURITY DEFINER` + `SET search_path = public, pg_temp`?** Runs business procedures with `apex_owner` table access for restricted `apex_app_user` callers while preventing search-path object spoofing.
12. **How does `VELOCITY_BURST` work?** Uses a sliding `RANGE` time window per sender over `v_transfer_edges` and triggers once on the threshold crossing via `LAG()`.
13. **How does `LAYERING_CHAIN` work?** Uses a cycle-safe `WITH RECURSIVE` query traversing `>= 50,000` transfers across `3–5` hops with strictly increasing timestamps within 24 hours.
14. **Are fraud rules AI or Machine Learning?** Neither—they are 100% deterministic, explainable SQL algorithms producing verifiable JSONB evidence.
15. **How do custom fraud rules work without arbitrary SQL?** Admin picks from 4 whitelisted metrics and 6 comparison operators (`1–10` `AND`/`OR` conditions) stored in `rule_config JSONB`, validated by `fn_validate_rule_config()` and evaluated via `fn_eval_rule_condition()`.
16. **How do custom rules propagate system-wide without restart?** `fn_scan_fraud_rules()` queries active, non-deleted `fraud_rules` dynamically from PostgreSQL on every scan.
17. **Why do configurable rules partition by `(from_account, currency_code)`?** To prevent combining `PKR` and `USD` amounts in the same `total_amount` threshold check.
18. **Why does custom rule edge detection use `MAX(created_at) FILTER (WHERE matched IS TRUE)` instead of `LAG()`?** Using `LAG()` alone can emit false extra alerts if a single non-matching transfer occurs between two matching transfers inside the same time window.
19. **Why soft-delete custom rules instead of `DELETE FROM fraud_rules`?** Deleting the row would break foreign-key references from historical `fraud_alerts` and erase audit history; soft delete preserves history in `rule_config` while blocking future scans/edits.
20. **Why protect built-in rules (`VELOCITY_BURST`, `LAYERING_CHAIN`) from deletion?** Core AML baseline controls must remain available for compliance scanning and regression guarantees.
21. **How does the dismissed-alert timer stay secure across page refreshes?** `GET /api/v1/fraud/alerts` enforces `dismissed_at <= now() - make_interval(secs => retention)` directly in PostgreSQL, while `GET /api/v1/fraud/alerts/summary` preserves full historical totals.
22. **Why did `AmbiguousParameterError` happen in `PATCH /alerts/{id}` and how was it fixed?** Reusing untyped `$1` inside both `alert_status = $1` and `CASE WHEN $1 = 'DISMISSED'` confused PostgreSQL type inference under `asyncpg`; adding explicit `::varchar(10)` and `::bigint` casts resolved it.
23. **How does the SHA-256 hash chain serialize parallel commits?** `pg_advisory_xact_lock(827364)` inside `fn_audit_row()` serializes hash tip reads/writes so no chain forks occur.
24. **What happens if someone alters or deletes an audit log row?** `fn_verify_audit_chain()` flags exact `broken_log_id` (`HASH_MISMATCH` or `LINK_BROKEN`); `fn_verify_ledger_against_audit()` flags ledger discrepancies.
25. **Why `HttpOnly` signed cookies instead of JWT in `localStorage`?** Immune to XSS script reads, immune to cross-site posts with `SameSite=Strict` + CSRF header, and reflects DB `is_active` / role changes on every request.
26. **Why does customer isolation return `404` instead of `403` for another customer's account?** Returning `403` confirms that an `account_number` exists; returning `404` with SQL `WHERE c.user_id = $uid` reveals nothing.
27. **Why use `BigInt` minor units in TypeScript and `Decimal` in Python?** Prevents IEEE-754 binary floating-point rounding drift in financial arithmetic.
28. **How does the Next.js proxy protect secrets?** `APEX_API_URL`, `APEX_DSN`, and `APEX_SESSION_SECRET` stay strictly server-side; the browser only hits `/api/v1/*`.
29. **What is the difference between application roles and PostgreSQL roles?** Application roles (`CUSTOMER`, `TELLER`, `ADMIN`, `COMPLIANCE_OFFICER`, `AUDITOR`) authorize human users in FastAPI; PostgreSQL roles (`apex_owner`, `apex_app_user`, `apex_auditor`) restrict what database objects the backend connection itself can touch.
30. **What are the main honest limitations of ApexLedger v3.4?** No server-side cookie blacklist under the 14-table limit, in-memory rate limiting, no MFA/RLS, no external audit `head_hash` anchor, and automated test suites not yet re-run since Migrations 10 & 11.
