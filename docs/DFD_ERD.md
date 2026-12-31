# ApexLedger v3.4 — Data Flow Diagrams, Entity-Relationship Diagrams & Database Abstraction Specification

> **Source of Truth Verification:** Every table, column, constraint, trigger, view, stored routine, API endpoint, and role depicted in this document was verified directly against `sql/01_roles_db.sql` through `sql/11_fraud_rule_lifecycle.sql`, `api/routers/*.py`, and `ui/src/`. Editable vector sources (`.svg`) and rendered high-DPI images (`.png`) for all 14 diagrams reside in [`docs/diagrams/`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/).

---

## 1. Diagram Asset Inventory (14 Diagrams)

| # | Diagram Identifier | Layer / Scope | Editable Source | Rendered Image |
|---|---|---|---|---|
| 1 | `DB_Abstraction_01_External_Level` | ANSI-SPARC Level 1 (External Views) | [`DB_Abstraction_01_External_Level.svg`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/DB_Abstraction_01_External_Level.svg) | [`DB_Abstraction_01_External_Level.png`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/DB_Abstraction_01_External_Level.png) |
| 2 | `DB_Abstraction_02_Conceptual_Level` | ANSI-SPARC Level 2 (14 Logical Tables) | [`DB_Abstraction_02_Conceptual_Level.svg`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/DB_Abstraction_02_Conceptual_Level.svg) | [`DB_Abstraction_02_Conceptual_Level.png`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/DB_Abstraction_02_Conceptual_Level.png) |
| 3 | `DB_Abstraction_03_Internal_Level` | ANSI-SPARC Level 3 (Physical Storage) | [`DB_Abstraction_03_Internal_Level.svg`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/DB_Abstraction_03_Internal_Level.svg) | [`DB_Abstraction_03_Internal_Level.png`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/DB_Abstraction_03_Internal_Level.png) |
| 4 | `DFD_00_Level_0_Context` | DFD Level 0 (System Context) | [`DFD_00_Level_0_Context.svg`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/DFD_00_Level_0_Context.svg) | [`DFD_00_Level_0_Context.png`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/DFD_00_Level_0_Context.png) |
| 5 | `DFD_01_Level_1_Complete_System` | DFD Level 1 (6 Processes + D1–D14) | [`DFD_01_Level_1_Complete_System.svg`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/DFD_01_Level_1_Complete_System.svg) | [`DFD_01_Level_1_Complete_System.png`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/DFD_01_Level_1_Complete_System.png) |
| 6 | `DFD_02_Level_2_Banking_and_Fraud` | DFD Level 2 (Posting & Fraud Lifecycle) | [`DFD_02_Level_2_Banking_and_Fraud.svg`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/DFD_02_Level_2_Banking_and_Fraud.svg) | [`DFD_02_Level_2_Banking_and_Fraud.png`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/DFD_02_Level_2_Banking_and_Fraud.png) |
| 7 | `DFD_02A_Money_Posting_and_Ledger_Integrity` | DFD Level 2A (Deposits, Transfers, Reversals, Audit) | [`DFD_02A_Money_Posting_and_Ledger_Integrity.svg`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/DFD_02A_Money_Posting_and_Ledger_Integrity.svg) | [`DFD_02A_Money_Posting_and_Ledger_Integrity.png`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/DFD_02A_Money_Posting_and_Ledger_Integrity.png) |
| 8 | `DFD_02B_Fraud_Detection_and_Response` | DFD Level 2B (Visual Rule Builder, Lifecycle, Scan, Triage) | [`DFD_02B_Fraud_Detection_and_Response.svg`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/DFD_02B_Fraud_Detection_and_Response.svg) | [`DFD_02B_Fraud_Detection_and_Response.png`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/DFD_02B_Fraud_Detection_and_Response.png) |
| 9 | `ERD_00_Logical_Overview` | Complete 14-Table ER Architecture | [`ERD_00_Logical_Overview.svg`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/ERD_00_Logical_Overview.svg) | [`ERD_00_Logical_Overview.png`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/ERD_00_Logical_Overview.png) |
| 10 | `ERD_01_Identity_and_Access` | Subsystem 1: `users`, `roles`, `user_roles`, `customers` | [`ERD_01_Identity_and_Access.svg`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/ERD_01_Identity_and_Access.svg) | [`ERD_01_Identity_and_Access.png`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/ERD_01_Identity_and_Access.png) |
| 11 | `ERD_02_Accounts_and_Ledger` | Subsystem 2: `currencies`, `ledger_accounts`, `accounts` | [`ERD_02_Accounts_and_Ledger.svg`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/ERD_02_Accounts_and_Ledger.svg) | [`ERD_02_Accounts_and_Ledger.png`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/ERD_02_Accounts_and_Ledger.png) |
| 12 | `ERD_03_Transactions_and_Journal` | Subsystem 3A: `transactions`, `journal_entries` (Partitioned) | [`ERD_03_Transactions_and_Journal.svg`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/ERD_03_Transactions_and_Journal.svg) | [`ERD_03_Transactions_and_Journal.png`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/ERD_03_Transactions_and_Journal.png) |
| 13 | `ERD_04_Reversals_and_Idempotency` | Subsystem 3B: `transaction_reversals`, `idempotency_keys` | [`ERD_04_Reversals_and_Idempotency.svg`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/ERD_04_Reversals_and_Idempotency.svg) | [`ERD_04_Reversals_and_Idempotency.png`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/ERD_04_Reversals_and_Idempotency.png) |
| 14 | `ERD_05_Fraud_and_Audit` | Subsystems 4 & 5: `fraud_rules`, `fraud_alerts`, `ledger_audit_log` | [`ERD_05_Fraud_and_Audit.svg`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/ERD_05_Fraud_and_Audit.svg) | [`ERD_05_Fraud_and_Audit.png`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/ERD_05_Fraud_and_Audit.png) |

---

## 2. Three Database Abstraction Levels (ANSI-SPARC)

### 2.1 External Level (`DB_Abstraction_01_External_Level`)
The External Level defines what each of the five application user personas sees without exposing underlying tables or privileged credentials:
- **Customer (`CUSTOMER`):** Sees only self-owned accounts, derived balances, CSV statements, masked recipient lookups (`/api/v1/recipients/lookup`), and self-transfer capability (`WHERE c.user_id = $uid`; accessing another customer's account returns `404`). Self-registration (`POST /api/v1/auth/register`) provisions a `CUSTOMER` account directly in PostgreSQL (`fn_register_customer()`).
- **Teller (`TELLER`):** Searches customer accounts, performs masked recipient lookups, and posts counter deposits (`sp_deposit_funds()`) with `Idempotency-Key`, while viewing teller-authored recent deposits. Blocked from freezing accounts, reversing transactions, managing fraud rules, scanning fraud, or auditing.
- **Administrator (`ADMIN`):** Views system-wide operational KPIs, user directory (`GET /api/v1/users`), account controls (`sp_set_account_status()`), counter deposits, transaction reversals (`sp_reverse_transaction()`), and exclusive **Visual Fraud Rule Builder & Rule Lifecycle Management** (`/fraud-rules`: create, edit, enable/disable, soft-delete custom rules).
- **Compliance Officer (`COMPLIANCE_OFFICER`):** Read-only account/transaction inspection, read-only active fraud rules visibility, **Risk Monitor** execution (`POST /api/v1/fraud/scan`), alert investigation (`evidence_data` JSONB + `LayeringGraph`), alert triage (`OPEN` / `CONFIRMED` / `DISMISSED` with configurable visibility retention), and compensating reversals (`sp_reverse_transaction()`).
- **Auditor (`AUDITOR`):** Read-only audit workspace (`/audit-trail`) executing `fn_verify_audit_chain()`, `fn_verify_ledger_against_audit()`, and `fn_recent_audit_events()`.
- **PostgreSQL Read Views (`sql/04_routines.sql`):**
  - `v_account_balances`: Computes real-time balance `COALESCE(SUM(CASE WHEN entry_type='CREDIT' THEN amount ELSE -amount END), 0.00)` per customer sub-ledger account.
  - `v_transfer_edges`: Projects only active (`t.status = 'POSTED'`) `TRANSFER` movements (`from_account`, `to_account`, `amount`, `created_at`), automatically excluding reversed transfers so `fn_scan_fraud_rules()` is reversal-aware.

### 2.2 Conceptual Level (`DB_Abstraction_02_Conceptual_Level`)
Enforces the **strict 14 logical base/partitioned tables** requirement across 5 normalized (3NF/BCNF) subsystems:
1. **Identity & Access (4):** `users`, `roles`, `user_roles`, `customers`
2. **Accounts & Ledger (3):** `currencies`, `ledger_accounts`, `accounts`
3. **Transaction Engine (4):** `transactions`, `journal_entries`, `transaction_reversals`, `idempotency_keys`
4. **Fraud Detection (2):** `fraud_rules` (extended additively by Migration 10 with `rule_config JSONB`), `fraud_alerts` (extended additively by Migration 11 with `dismissed_at TIMESTAMPTZ`)
5. **Audit Trail (1):** `ledger_audit_log` (hash-chained append-only table auditing `journal_entries`, `transactions`, `accounts`, and via Migration 10, `fraud_rules`)

### 2.3 Internal / Physical Level (`DB_Abstraction_03_Internal_Level`)
- **Partitioning:** `journal_entries` uses `PARTITION BY RANGE (created_at)` with 24 monthly partitions (`journal_entries_2026_01` through `journal_entries_2027_12`, created by `fn_create_journal_partition(DATE)`) plus `journal_entries_default`. PostgreSQL clones triggers and indexes to every partition while maintaining logical table count = 14.
- **Physical B-Tree Indexes:**
  - `idx_journal_account_created ON journal_entries (account_id, created_at DESC) INCLUDE (entry_type, amount)` (covering index enabling Index-Only Scans for balance/statement queries).
  - `idx_journal_transaction ON journal_entries (transaction_id)`.
  - `idx_audit_entity_record ON ledger_audit_log (entity_name, record_id)`.
- **Triggers & Locks (`sql/03_triggers.sql`):** `DEFERRABLE INITIALLY DEFERRED` balance check (`fn_verify_transaction_balance`), mutation blockers (`fn_block_mutation`, `fn_guard_transaction`), deterministic ordered account locking (`LEAST`/`GREATEST` `FOR UPDATE`), and `pg_advisory_xact_lock(827364)` serializing `ledger_audit_log`.
- **Database Role Separation (`sql/01_roles_db.sql`, `sql/06_security.sql`, `10_fraud_rule_builder.sql`, `11_fraud_rule_lifecycle.sql`):** `apex_owner` (object owner / `SECURITY DEFINER`), `apex_app_user` (FastAPI pool — restricted column grants hiding `users.password_hash`, no direct writes to `transactions`/`journal_entries`/`accounts`/`fraud_rules`, updated to `GRANT UPDATE (alert_status, dismissed_at) ON fraud_alerts`), `apex_auditor` (read-only audit verification).

---

## 3. Data Flow Diagram (DFD) Construction Specifications

### 3.1 Level 0 — Context Diagram (`DFD_00_Level_0_Context`)
- **Central Process:** `0.0 ApexLedger v3.4 Platform` (Next.js Same-Origin Proxy → FastAPI Gateway → PostgreSQL 16).
- **External Entities (5):** `Customer`, `Teller`, `Administrator`, `Compliance Officer`, `Auditor`.
- **Inbound Data Flows:** Credentials/registration payloads, masked lookup queries, deposits/transfers with `Idempotency-Key`, freeze/activate commands, reversal requests + reasons, custom fraud rule configs & soft-delete actions, fraud scan triggers, alert status triage, audit verification requests.
- **Outbound Data Flows:** Session cookies, derived account balances & CSV statements, TX receipts, system KPIs & user directory, active fraud rule catalog, fraud alerts + JSONB evidence (with dismissed alerts filtered out after retention expiry), SHA-256 chain validity & head hash.

### 3.2 Level 1 — System Decomposition (`DFD_01_Level_1_Complete_System`)
| Process | Name | Code Location | Interacts With Data Stores |
|---|---|---|---|
| `1.0` | Authentication, Session & Customer Onboarding | `api/routers/auth.py`, `api/security.py`, `sql/09_auth.sql` | `D1–4` (`users`, `roles`, `user_roles`, `customers`), `D5–7` (`accounts` on registration) |
| `2.0` | Account & Customer Operations | `api/routers/accounts.py`, `sql/04_routines.sql`, `sql/09_auth.sql` | `D1–4`, `D5–7` (`accounts`, `ledger_accounts`), `D14` (`trg_audit_accounts`) |
| `3.0` | Monetary Posting & Ledger Engine | `api/routers/money.py`, `sql/04_routines.sql`, `sql/03_triggers.sql` | `D8–11` (`transactions`, `journal_entries`, `transaction_reversals`, `idempotency_keys`), `D7`, `D14` |
| `4.0` | Fraud Rules Lifecycle & Risk Monitor | `api/routers/fraud.py`, `sql/10_fraud_rule_builder.sql`, `sql/11_fraud_rule_lifecycle.sql` | `D12–13` (`fraud_rules`, `fraud_alerts`), `v_transfer_edges`, `D14` (`trg_audit_fraud_rules`) |
| `5.0` | Audit Trail & Integrity Verification | `api/routers/audit.py`, `sql/05_fraud_audit_fns.sql` | `D14` (`ledger_audit_log`), `D9` (`journal_entries`) |
| `6.0` | Dashboards & Operational Reporting | `api/routers/dashboards.py`, `sql/04_routines.sql` | `D1–4`, `D5–7` (`v_account_balances`), `D8–9`, `D12–13` |

### 3.3 Level 2, Level 2A & Level 2B Specifications
- **DFD Level 2 (`DFD_02_Level_2_Banking_and_Fraud`):** Connects settled `POSTED` transactions (`3.1–3.3`) via `v_transfer_edges` (`D7–11`) into the fraud evaluation subsystem (`4.1–4.3`) powered by `fraud_rules` and `fraud_alerts` (`D12–13`).
- **DFD Level 2A (`DFD_02A_Money_Posting_and_Ledger_Integrity`):** Breaks down `sp_deposit_funds`, `sp_execute_transfer`, and `sp_reverse_transaction` across six sub-processes:
  - `3.1` Idempotency Reservation (`fn_idempotency_begin` SHA-256 request fingerprint)
  - `3.2` Ordered Locking (`LEAST`/`GREATEST` `FOR UPDATE`), Status/Currency Validation, Single & Daily Limits, Derived Balance Check (`fn_account_balance`)
  - `3.3` Double-Entry Journal Posting & Partition Routing (`POSTED` TX + paired `DEBIT`/`CREDIT` rows)
  - `3.4` Compensating Reversal (`sp_reverse_transaction`: `POSTED -> REVERSED` + mirrored `REVERSAL` TX + `REVERSAL_WOULD_OVERDRAW` guard)
  - `3.5` Deferred Commit Invariant (`fn_verify_transaction_balance` at `COMMIT`)
  - `3.6` Serialized SHA-256 Audit Chaining (`fn_audit_row` + `pg_advisory_xact_lock(827364)`)
- **DFD Level 2B (`DFD_02B_Fraud_Detection_and_Response`):** Breaks down **Migrations 10 & 11**:
  - `4.1` **Admin Visual Rule Validation & CRUD (`10_fraud_rule_builder.sql`):** `sp_create_fraud_rule`, `sp_update_fraud_rule`, `sp_set_fraud_rule_enabled` enforce whitelisted fields (`tx_amount`, `tx_count`, `total_amount`, `unique_recipients`), operators (`>`, `<`, `>=`, `<=`, `=`, `!=`), `AND`/`OR` logic (`1–10` conditions) via `fn_validate_rule_config()`, writing `rule_config JSONB` and firing `trg_audit_fraud_rules`.
  - `4.2` **Custom Rule Soft-Delete Guard (`11_fraud_rule_lifecycle.sql`):** `sp_delete_fraud_rule()` rejects built-in rules (`VELOCITY_BURST`, `LAYERING_CHAIN`), sets `is_enabled = FALSE`, records `deleted`, `deleted_at`, `deleted_by_id`, `deleted_by` inside `rule_config`, blocks future edits/re-enables, and preserves all historical alerts.
  - `4.3` **Dynamic Scan Engine (`fn_scan_fraud_rules()`):** Evaluates enabled non-deleted rules dynamically without restarts: `VELOCITY_BURST` (sliding `RANGE` window), `LAYERING_CHAIN` (cycle-safe `WITH RECURSIVE` 3–5 hops >= `50,000`), and `CONFIGURABLE` rules partitioned by `(from_account, currency_code)` via `fn_eval_rule_condition()`, storing up to `25` `window_transaction_ids` and measured metrics in `evidence_data`.
  - `4.4` **Alert Triage & Retention Filtering:** `PATCH /api/v1/fraud/alerts/{alert_id}` sets `dismissed_at = now()` on `DISMISSED` (clears to `NULL` on `OPEN`/`CONFIRMED`). `GET /api/v1/fraud/alerts` hides expired dismissed alerts using `APEX_DISMISSED_ALERT_RETENTION_SECONDS` while `GET /api/v1/fraud/alerts/summary` preserves true historical counts.
  - `4.5` **Reversal-Aware Recheck:** Reversed transfers are absent from `v_transfer_edges`, preventing future false scans while retaining historical alert visibility with live `transaction_status = 'REVERSED'`.

---

## 4. Entity-Relationship Diagram (ERD) Specifications

| Diagram | Tables Covered | Key Constraints & Cardinalities Documented |
|---|---|---|
| `ERD_00_Logical_Overview` | All 14 logical tables across 5 subsystems | Complete FK graph (`1:0..1`, `1:0..N`, `1:2..N`, `M:N` via `user_roles`), `M10`/`M11` additive columns. |
| `ERD_01_Identity_and_Access` | `users`, `roles`, `user_roles`, `customers` | `users 1--0..N user_roles N..0--1 roles`; `users 1--0..1 customers`; `users.password_hash` restricted from `apex_app_user`. |
| `ERD_02_Accounts_and_Ledger` | `currencies`, `ledger_accounts`, `accounts` | `currencies 1--0..N ledger_accounts 1--0..N accounts`; composite `UNIQUE(account_id, ledger_account_id)`; `single/daily_transfer_limit > 0`; zero mutable `balance` column. |
| `ERD_03_Transactions_and_Journal` | `transactions`, `journal_entries` | `transactions 1--2..N journal_entries`; `PARTITION BY RANGE (created_at)`; nullable `account_id` (Vault Cash); composite FK `(account_id, ledger_account_id)`. |
| `ERD_04_Reversals_and_Idempotency` | `transaction_reversals`, `idempotency_keys` | Dual `UNIQUE FK` (`original_transaction_id <> reversal_transaction_id`); composite PK `(user_id, idempotency_key)` with `request_hash CHAR(64)`. |
| `ERD_05_Fraud_and_Audit` | `fraud_rules`, `fraud_alerts`, `ledger_audit_log` | `fraud_rules 1--0..N fraud_alerts`; `UNIQUE(rule_id, account_id, transaction_id)`; M10 `rule_config JSONB`; M11 `dismissed_at TIMESTAMPTZ`; SHA-256 hash chain `ledger_audit_log`. |

---

## 5. Quality Validation Audit & Recorded Technical Discrepancies

### 5.1 Visual Inspection & Layout Corrections Applied
Every generated PNG in [`docs/diagrams/`](file:///e:/Vs%20code%20work/Apex_Ledger/docs/diagrams/) was inspected visually for readability, typography, arrow routing, and border padding:
1. Wrapped `DB_Abstraction_01` Admin route string and `DB_Abstraction_02` Migration 11 retention note so zero text clips or overflows container borders.
2. Widened actor-to-process corridors in `DFD_00`, `DFD_01`, and `DFD_02` so arrow label pills sit cleanly in open whitespace.
3. Re-routed vertical data-store links in `DFD_02A` (`3.2 -> D7`, `3.3 -> D8–10`) through inter-box channels so zero connector lines cut across process boxes `3.4` or `3.5`.
4. Re-routed `Audit Create/Edit`, `Mark deleted=true`, `Save/Update Rules`, and `Run Scan` arrows in `DFD_02B` outside process boxes so all labels and processes are unobstructed.
5. Repositioned `created_by` label in `ERD_00` and widened the inter-table gap in `ERD_05` so cardinality badges (`1`, `0..N`) never collide with text labels.

### 5.2 Recorded Technical Discrepancies (Source vs. Prior Documents)
1. **Retention Default vs. Env Override (`APEX_DISMISSED_ALERT_RETENTION_SECONDS`):**
   - [`.env.example`](file:///e:/Vs%20code%20work/Apex_Ledger/.env.example) documents `APEX_DISMISSED_ALERT_RETENTION_SECONDS=300` (5 minutes).
   - Current workspace code in [`api/routers/fraud.py`](file:///e:/Vs%20code%20work/Apex_Ledger/api/routers/fraud.py#L20) and [`ui/src/app/risk-monitor/page.tsx`](file:///e:/Vs%20code%20work/Apex_Ledger/ui/src/app/risk-monitor/page.tsx#L67) falls back to `20` seconds when the environment variable is unset (configured for rapid live demonstrations). All documentation explicitly distinguishes the `.env.example` `300s` setting from the code's `20s` unset fallback.
2. **Legacy `roles.description` Seed Text vs. Enforced v3.4 RBAC:**
   - [`sql/07_seed.sql`](file:///e:/Vs%20code%20work/Apex_Ledger/sql/07_seed.sql#L9-L14) still contains legacy prose descriptions (e.g., stating Teller changes account status and Compliance Officer freezes accounts).
   - Actual enforced RBAC in [`sql/09_auth.sql`](file:///e:/Vs%20code%20work/Apex_Ledger/sql/09_auth.sql#L65-L85), [`api/routers/accounts.py`](file:///e:/Vs%20code%20work/Apex_Ledger/api/routers/accounts.py#L306), [`api/routers/money.py`](file:///e:/Vs%20code%20work/Apex_Ledger/api/routers/money.py#L185), and [`api/routers/fraud.py`](file:///e:/Vs%20code%20work/Apex_Ledger/api/routers/fraud.py) strictly grants `sp_set_account_status` and fraud rule management exclusively to `ADMIN`, fraud scanning and alert triage exclusively to `COMPLIANCE_OFFICER`, and transaction reversals to `ADMIN` and `COMPLIANCE_OFFICER`.
3. **Database Views Count:**
   - Only **two SQL views** exist in PostgreSQL (`v_account_balances` and `v_transfer_edges`); the five external role perspectives are implemented via FastAPI `require_roles(...)` dependencies and SQL ownership predicates rather than five separate PostgreSQL views.
4. **Prior Template Files:**
   - Neither `CSC204-ProjectReport.docx` nor pre-existing `.webp` diagram images were present in the repository; all 14 editable `.svg` sources and `.png` assets were newly authored directly from the verified v3.4 codebase.
