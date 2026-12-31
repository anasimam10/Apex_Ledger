# ApexLedger: Secure Banking Database with Fraud Detection

**Technical report, design specification and engineering plan** · Course CSC204 Database Systems · 4th semester
**Database:** `apexledger_db` · **Target:** PostgreSQL 16, Python 3.11+, FastAPI, Streamlit · **Schema:** exactly 14 logical tables
**Document version:** 3.3 (v3.2 plus four targeted refinements, Section 18.6: Windows setup hardening, deposit idempotency, reversed transfers excluded from fraud detection, truthful replay status; all non-Windows code executed on PostgreSQL 16.15 / Linux; the Windows PowerShell scripts are **not yet executed**)

| # | Group member | Roll number |
|---|---|---|
| 1 | Syed Anas Imam | 25SP-008-CS |
| 2 | Haroon Afzal | 25SP-022-CS |
| 3 | Hafsa Faizee | 25SP-007-CS |
| 4 | Abiha Kashif | 25SP-005-CS |
| 5 | Sandal Asif | 25SP-053-CS |

> **How to read this document.** ApexLedger has **not been implemented by the team yet**. This report is the plan, and Appendices A–D contain a complete *reference design* (SQL, tests, API, dashboard). The reference design (SQL, tests, API, dashboard) was written and **executed on PostgreSQL 16.15 on Linux**, and re-executed after the v3.1, v3.2 and v3.3 refinements; the results quoted here come from those runs and nowhere else. The only code **never executed** is the five Windows PowerShell scripts (`build.ps1`, `run_all.ps1`, `setup_pgpass.ps1`, `tests/07_concurrency.ps1`, `tests/09_backup_restore.ps1`), which are marked as such (Section 19.2). Every statement is labelled by one of three words:
>
> * **Proposed** – a design decision the team will carry out (including the refinements of Section 18.5 and 18.6).
> * **Tested** – demonstrated by a named test (ID in brackets, e.g. `T06i`) in the reference run. Section 19 lists exactly what was run and what was **not**.
> * **Expected** – a prediction that no test has confirmed; it is marked "expected" and must be measured by the team.
>
> Nothing in this report is a result that the team has produced itself. When the team builds and runs the tests on its own machines, it should replace the reference results with its own.

## Contents

1. Problem, objectives, scope and limitations
2. Requirements and how each one is verified
3. Technology and architecture
4. Database design (14 tables, keys, constraints, ER diagram, normalization, indexes, partitioning)
5. Money workflows: deposit, transfer, balance, reversal, account status (with the precise concurrency guarantee)
6. Functions, procedures and triggers
7. Fraud detection
8. Audit hash chain and verification
9. Database roles and privileges
10. Backend and dashboard
11. Seed data and synthetic data
12. Tests and expected outcomes
13. EXPLAIN (ANALYZE, BUFFERS) experiments
14. Backup and recovery demonstration
15. Implementation sequence
16. Work allocation (5 members)
17. Essential and optional features
18. Corrections made to v2.0.0 and v3.1 refinements
19. Verification status
20. Alignment with the submitted proposal; viva preparation
21. Conclusion · Sources
Appendices A–D: all code

**Where each required item is specified**

| Item | Section | Item | Section |
|---|---|---|---|
| Problem, objectives, scope, limitations | 1 | Fraud rules | 7 |
| 14-table inventory | 4.1 | Audit chain and verification | 8 |
| Relationships, keys, constraints, indexes, ER diagram | 4.2–4.6 | Database roles | 9 |
| Deposit / transfer / balance / reversal workflows | 5 | Backend modules and endpoints | 10 |
| Functions, procedures, triggers | 6 | Seed and synthetic data | 11 |
| Essential tests with expected outcomes | 12 | EXPLAIN experiments | 13 |
| Backup / recovery demonstration | 14 | Implementation sequence | 15 |
| Work allocation | 16 | Essential vs optional | 17 |

---

## 1. Problem, objectives, scope and limitations

### 1.1 Problem

Banking software that stores a mutable `balance` column and runs `UPDATE accounts SET balance = balance - x` suffers from well-known failures:

1. **Lost updates and drift.** Two sessions modify the same balance at once and one change disappears; nothing records how the balance was reached.
2. **Check-then-act overdrafts.** Two concurrent transfers both read a sufficient balance, both pass the check, both debit. Reproduced in experiment `C2`: ten unlocked transfers of 300 left an account holding 1000 at **−2000.00**.
3. **Duplicate processing.** A client retries after a timeout and the same transfer runs twice.
4. **Editable history.** Somebody with database access rewrites old rows and nothing shows it.
5. **Late fraud detection.** Analysis happens outside the database, after the money has moved.

### 1.2 Aim

Build a database-first core banking ledger in PostgreSQL 16 in which the **database itself** enforces money rules, so that no application bug (or a retried HTTP request) can corrupt the ledger.

### 1.3 Objectives (each is tied to a test)

| # | Objective | Verified by |
|---|---|---|
| O1 | Relational schema with exactly 14 tables, keys, constraints; normalization analysed table by table | `T01a`, Section 4.5 |
| O2 | Double-entry: every transaction's debits equal its credits, per currency, enforced at COMMIT | `T04a`–`T04g` |
| O3 | Balances are derived from journal lines, never stored | `T02`, `T05b`, `T06a` |
| O4 | Atomic deposit, transfer and reversal procedures; all invalid requests rejected with nothing left behind | `T02`–`T06`, `T11` |
| O5 | Concurrent transfers cannot overdraw an account or break a limit; lock ordering avoids lock-order deadlocks between the project's routines | `C1`, `C3`, `C4`, `C7` |
| O6 | A retried transfer is processed once; a reused key with a different request is refused | `T05`, `C8`, `A5`, `A6` |
| O7 | Two SQL fraud rules (window functions; recursive CTE) write explainable, de-duplicated alerts | `T08` |
| O8 | A SHA-256 hash-chained audit log with verifiers that name the first broken record | `T09`, `C5` |
| O9 | Immutable ledger and audit log; least-privilege roles | `T07`, `T10` |
| O10 | Monthly partitions, targeted indexes, `EXPLAIN (ANALYZE, BUFFERS)` evidence; backup/restore demonstration | `T01b`–`T01h`, Section 13, `T12` |
| O11 | A thin FastAPI backend and a three-tab Streamlit dashboard | `A1`–`A15`, `U1`–`U4` |

### 1.4 Scope

**In scope:** users, roles and customers; accounts in PKR or USD (the currency comes from the account's ledger account); deposits, same-currency transfers, reversals, account freeze/close; the two fraud rules; the audit chain; roles and grants; partitioning, indexes and experiments; backup/restore; a small API and dashboard.

**Out of scope (deliberately):** currency conversion, withdrawals, fees, interest, loans, cards, statements by e-mail, JWT/login flows and password reset, Row-Level Security, multi-node replication or high availability, point-in-time recovery, a React front end, any claim about production readiness or regulatory compliance.

### 1.5 Limitations that the team must state honestly

| Limitation | Consequence |
|---|---|
| The audit chain serialises writers with one advisory lock | Money-posting throughput is bounded by a single writer. Acceptable for a course demo; no throughput target is claimed |
| A privileged database user can disable triggers and rewrite history *and* re-hash the whole audit chain | The chain is **tamper-evident, not tamper-proof** (`T09j`). Only an externally stored head hash exposes a full rewrite; tail deletion is undetectable without it |
| Balances are computed by `SUM` over journal lines | Fast enough at demo scale with the index; very large histories would need periodic balance snapshots (out of scope) |
| No authentication: the API takes an "acting user" e-mail and the database checks that user's roles | A demonstration device, not security. Bind the API to localhost only |
| The fraud rules detect *chains* and *bursts* only | **Rings are not detected** (`T08f`, scenario S7). Do not claim ring detection |
| `customers.kyc_status`, `customers.risk_score` and `currencies.is_active` are stored but no routine consults them (`users.is_active` and `ledger_accounts.is_active` are used) | Descriptive data; using them (for example, refusing accounts for unverified customers) is an optional enhancement |
| Only PostgreSQL 16.15 on Linux was used for the reference runs; the Windows PowerShell scripts have not yet been executed | See Section 19 |

---

## 2. Requirements and how each one is verified

| ID | Requirement | Verified by |
|---|---|---|
| FR-1 | Users, five roles (ADMIN, COMPLIANCE_OFFICER, TELLER, AUDITOR, CUSTOMER), customer profiles | `T10`, `T03h`, `T03i` |
| FR-2 | Accounts with status ACTIVE/FROZEN/CLOSED, single and daily transfer limits | `T03l`–`T03n`, `T11`, `C7` |
| FR-3 | Deposits, transfers, reversals post balanced double-entry lines | `T02`, `T05`, `T06` |
| FR-4 | The database rejects unbalanced postings, overdrafts, cross-currency transfers, inactive accounts, limit breaches | `T03`, `T04`, `T11`, `C1` |
| FR-5 | History is never edited or deleted; corrections are compensating reversals | `T06`, `T07` |
| FR-6 | Retried transfers run once | `T05`, `C8` |
| FR-7 | Fraud scan with explainable, de-duplicated alerts | `T08` |
| FR-8 | Audit log with verifiers | `T09`, `C5` |
| FR-9 | Roles and privileges | `T10` |
| FR-10 | API and dashboard | `A1`–`A15`, `U1`–`U4` |
| NFR-1 | Atomicity: a rejected request leaves no transaction, line or idempotency key | `T03k`, `T05f`, `T06j`, `T13j`, `T13k` |
| NFR-2 | Isolation: `READ COMMITTED` plus row locks taken **before** the balance check | `C1`, `C2`, `C7` |
| NFR-3 | No lock-order deadlocks among the project's routines (precise guarantee: Section 5.6) | `C3`, `C4a`, `C4b` |
| NFR-4 | Tamper evidence | `T09` |
| NFR-5 | Performance is **measured, not promised**: no latency or throughput target is set | Section 13 |
| NFR-6 | Recoverable from a logical backup | `T12` |

---

## 3. Technology and architecture

| Layer | Choice | Reason |
|---|---|---|
| DBMS | PostgreSQL 16 (`pgcrypto`, PL/pgSQL) | Declarative partitioning, constraint triggers, window functions, recursive CTEs, SHA-256 |
| API | Python 3.11+, FastAPI, asyncpg | Thin: one `CALL` per state change |
| Dashboard | Streamlit (three tabs) | Fast to build; calls the API only |
| Concurrency tests | `pgbench` with custom scripts (primary); an optional Python `asyncio` script | `pgbench` ships with PostgreSQL |
| Tooling | `psql`, `pg_dump`/`pg_restore`, pgAdmin 4 or DBeaver, Mermaid | |
| Environment | PostgreSQL installed locally (Windows PowerShell `.ps1` or Linux/macOS `.sh`); Docker optional | Fewer moving parts. Both `.ps1` (Windows native) and `.sh` (Linux/Git Bash/WSL) wrappers are provided in Appendix D |

Not used: ORMs, message queues, JWT, Row-Level Security, Faker/NumPy, React.

```mermaid
flowchart LR
    UI["Streamlit dashboard<br/>Transfer · Fraud · Audit"] --> API["FastAPI service<br/>8 endpoints, no financial logic"]
    API -->|"connects as apex_app_user<br/>CALL / SELECT only"| DB
    subgraph DB["PostgreSQL 16 · apexledger_db · 14 tables"]
        direction TB
        PROC["SECURITY DEFINER routines<br/>sp_deposit_funds · sp_execute_transfer<br/>sp_reverse_transaction · sp_set_account_status<br/>fn_scan_fraud_rules"]
        TRG["Triggers<br/>deferred double-entry check · audit hash chain<br/>append-only guards · transaction state guard"]
        TBL["Tables and monthly partitions of journal_entries"]
        PROC --> TBL
        TBL --> TRG
    end
    TEST["psql / pgbench / pg_dump scripts<br/>tests T01–T14, C1–C9"] --> DB
```

The tests talk to the database directly, so the database can be verified completely before any Python exists.

---

## 4. Database design

### 4.1 The 14 logical tables (final)

The count of 14 is fixed. The monthly partitions of `journal_entries` are physical pieces of **one** logical table (`T01a` counts 14 relations with `relkind` `r` or `p` that are not partitions; `T01b` counts the partitions separately).

| # | Subsystem | Table | Purpose | Primary key |
|---|---|---|---|---|
| 1 | Identity & Access | `users` | Logins (e-mail, bcrypt hash, active flag) | `user_id` (UUID) |
| 2 | | `roles` | The five role names | `role_id` |
| 3 | | `user_roles` | Many-to-many users↔roles | `(user_id, role_id)` |
| 4 | | `customers` | Customer profile, one per user | `customer_id` |
| 5 | Accounts & Ledger | `currencies` | PKR, USD | `currency_code` |
| 6 | | `ledger_accounts` | The bank's chart of accounts: vault cash `1000-<ccy>`, customer deposits `2000-<ccy>` | `ledger_account_id` |
| 7 | | `accounts` | Customer accounts with status and limits | `account_id` |
| 8 | Transaction engine | `transactions` | One header per deposit/transfer/reversal | `transaction_id` |
| 9 | | `journal_entries` | The double-entry lines (**partitioned by month**) | `(entry_id, created_at)` |
| 10 | | `transaction_reversals` | Links an original transaction to its reversal | `reversal_id` |
| 11 | | `idempotency_keys` | One row per accepted request key, with request hash and stored result | `(user_id, idempotency_key)` |
| 12 | Fraud detection | `fraud_rules` | Parameters of the two rules | `rule_id` |
| 13 | | `fraud_alerts` | Alerts with JSON evidence | `alert_id` |
| 14 | Audit trail | `ledger_audit_log` | The hash chain | `log_id` |

All 14 `CREATE TABLE` statements are in `sql/02_schema.sql` (Appendix A). Statuses and types that **no routine can reach were removed**: transaction status is `POSTED` or `REVERSED` only; transaction types are `DEPOSIT`, `TRANSFER`, `REVERSAL` only; account status is `ACTIVE`, `FROZEN` or `CLOSED` only; alert status is `OPEN`, `DISMISSED`, `CONFIRMED` (changed by `UPDATE fraud_alerts SET alert_status`, the one direct write the application role is granted).

### 4.2 Relationships and ER diagram

```mermaid
erDiagram
    users ||--o{ user_roles : has
    roles ||--o{ user_roles : grants
    users ||--o| customers : "is profile of"
    customers ||--o{ accounts : owns
    currencies ||--o{ ledger_accounts : "denominates"
    ledger_accounts ||--o{ accounts : "classifies"
    ledger_accounts ||--o{ journal_entries : "posted to"
    accounts ||--o{ journal_entries : "customer lines"
    users ||--o{ transactions : "created_by"
    transactions ||--|{ journal_entries : "has 2+ lines"
    transactions ||--o| transaction_reversals : "original"
    transactions ||--o| transaction_reversals : "reversal"
    users ||--o{ transaction_reversals : "authorized_by"
    users ||--o{ idempotency_keys : "owns key"
    fraud_rules ||--o{ fraud_alerts : raises
    accounts ||--o{ fraud_alerts : "flagged"
    transactions ||--o{ fraud_alerts : "evidence"

    users { uuid user_id PK
            varchar email UK
            text password_hash
            boolean is_active }
    customers { uuid customer_id PK
                uuid user_id FK, UK
                varchar national_id UK
                varchar kyc_status
                numeric risk_score }
    ledger_accounts { uuid ledger_account_id PK
                      varchar account_code UK
                      varchar classification
                      char currency_code FK }
    accounts { uuid account_id PK
               uuid customer_id FK
               uuid ledger_account_id FK
               varchar account_number UK
               varchar status
               numeric single_transfer_limit
               numeric daily_transfer_limit }
    transactions { uuid transaction_id PK
                   varchar reference_code UK
                   varchar transaction_type
                   varchar status
                   uuid created_by FK }
    journal_entries { bigint entry_id PK
                      timestamptz created_at PK
                      uuid transaction_id FK
                      uuid ledger_account_id FK
                      uuid account_id FK
                      varchar entry_type
                      numeric amount }
    idempotency_keys { uuid user_id PK
                       varchar idempotency_key PK
                       char request_hash
                       jsonb response_body }
    ledger_audit_log { bigint log_id PK
                       varchar entity_name
                       text record_id
                       char previous_hash
                       char current_hash }
```

The audit log deliberately has **no foreign keys**: it must survive and describe rows regardless of what happens to them.

### 4.3 Keys and the constraints that protect the money rules

| Rule | Mechanism (table) | Tested by |
|---|---|---|
| Amounts positive, 2 decimals | `CHECK (amount > 0)`, `NUMERIC(15,2)`; the procedures also reject more than 2 decimals (PL/pgSQL ignores parameter precision, so this check is explicit) | `T03a`–`T03c`, `T04e` |
| A line's account and ledger account belong together | composite `FOREIGN KEY (account_id, ledger_account_id) → accounts (account_id, ledger_account_id)`; lines with `account_id` NULL (vault cash) skip it (`MATCH SIMPLE`) | `T04d` |
| Debits = credits per currency | deferred constraint trigger (Section 6) | `T04a`–`T04c` |
| One reversal per transaction | `UNIQUE (original_transaction_id)` and `UNIQUE (reversal_transaction_id)` | `T06d` |
| Idempotency per user (deposits and transfers) | `PRIMARY KEY (user_id, idempotency_key)` | `T05e`, `T13o` |
| No duplicate alert | `UNIQUE (rule_id, account_id, transaction_id)` | `T08h` |
| Limits sane | `CHECK (daily_transfer_limit >= single_transfer_limit)` | schema |
| Valid vocabularies | `CHECK … IN (…)` on every status/type column | schema |
| No foreign key cascades into ledger data | `RESTRICT`/`NO ACTION` everywhere except `user_roles` and `idempotency_keys`, which hold no money | schema |

`entry_id` is generated by an identity sequence and is unique in practice, but PostgreSQL requires the primary key of a partitioned table to contain the partition key, so the key is `(entry_id, created_at)`. Nothing references `journal_entries`, so this causes no foreign-key problem.

### 4.4 Currency and the bank's own side of every posting

A customer account is a **liability** of the bank, so its balance is `SUM(CREDIT) − SUM(DEBIT)`. A deposit is `DEBIT vault cash (1000-<ccy>, account_id NULL)` plus `CREDIT customer account`. A transfer is `DEBIT sender`, `CREDIT receiver`. An account has no currency column: its currency is its ledger account's currency. A transfer between currencies is rejected (`CURRENCY_MISMATCH`, `T03f`) and, independently, the commit-time trigger requires debits to equal credits **separately for each currency** (`T04c`).

### 4.5 Normalization (checked, not assumed)

All 14 tables are in 1NF (atomic columns; JSON appears only in audit snapshots, alert evidence and the stored idempotency response, which are read whole). Functional dependencies were checked table by table:

| Table | Candidate keys | Non-trivial dependencies | Verdict |
|---|---|---|---|
| `users` | `user_id`, `email` | each key → other columns | BCNF |
| `roles` | `role_id`, `role_name` | each key → description | BCNF |
| `user_roles` | `(user_id, role_id)` | → `assigned_at` | BCNF |
| `customers` | `customer_id`, `user_id`, `national_id` | each key → others | BCNF |
| `currencies` | `currency_code` | → name, decimals, active | BCNF |
| `ledger_accounts` | `ledger_account_id`, `account_code` | each key → others | BCNF |
| `accounts` | `account_id`, `account_number` | each key → others. The currency is **not** stored here | BCNF |
| `transactions` | `transaction_id`, `reference_code` | each key → others | BCNF |
| `journal_entries` | `(entry_id, created_at)` | **`account_id → ledger_account_id`** when `account_id` is not NULL | **Not BCNF, by design** (below) |
| `transaction_reversals` | `reversal_id`, `original_transaction_id`, `reversal_transaction_id` | each key → others | BCNF |
| `idempotency_keys` | `(user_id, idempotency_key)` | → hash, response, time | BCNF |
| `fraud_rules` | `rule_id`, `rule_code` | each key → others | BCNF |
| `fraud_alerts` | `alert_id`, `(rule_id, account_id, transaction_id)` | each key → others | BCNF |
| `ledger_audit_log` | `log_id` | → everything else | BCNF |

**The one deliberate redundancy.** `journal_entries.ledger_account_id` is determined by `account_id` for customer lines. It must still be stored because vault-cash lines have no `account_id`, and it keeps journal queries from joining `accounts`. It is protected by the composite foreign key above, so the two can never disagree (`T04d`). Everything else v2.0.0 duplicated was **removed**: `accounts.currency_code` (determined by the ledger account), `ledger_accounts.normal_balance` (determined by classification) and `users.is_staff` (determined by `user_roles`).

The proposal's phrase "meeting 3NF and BCNF" is therefore accurate for 13 of 14 tables, with one documented, constraint-protected exception.

### 4.6 Indexes and partitioning

**Partitioning (proposed and tested).** `journal_entries` is `PARTITION BY RANGE (created_at)` with 24 monthly partitions (2026-01 … 2027-12) and a `DEFAULT` partition (`T01b`). Rationale: queries by date can skip months (Section 13, Q2), and old months can later be archived. PostgreSQL 16 facts that shaped the design:

* A row dated outside every partition **fails** unless a `DEFAULT` partition exists. With the default, an out-of-range posting is stored there *and is still balance-checked* (`T01e`, `T01f`).
* The deferred balance trigger works on a partitioned table: PostgreSQL clones row-level triggers to every partition. `T01d` found it on the parent and all 25 partitions, `DEFERRABLE INITIALLY DEFERRED`. (v2.0.0 claimed this is unsupported; that claim is wrong for 16.15, and the official documentation describes cloning of row-level `AFTER` triggers to partitions without explicitly addressing constraint triggers, which is why this was verified by execution.)
* Statement-level triggers are **not** cloned, so `BEFORE TRUNCATE` guards the parent only. A privileged user could still `TRUNCATE` or `DROP` a single partition; that is the table owner's power and is part of the limitation in Section 8.5.
* Operational pitfall: **a partition cannot be created over months whose rows already sit in `DEFAULT`** (`T01g`, SQLSTATE 23514). Create next year's partitions before they are needed with `fn_create_journal_partition(date)` (`T01h`); if rows already landed in `DEFAULT`, move them first.
* Triggers on a partition report the partition's name in `TG_TABLE_NAME`, so the audit trigger receives the entity name as an argument.

**Indexes (all justified; nothing else is created).**

| Index | Supports | Evidence |
|---|---|---|
| `journal_entries (account_id, created_at DESC) INCLUDE (entry_type, amount)` | Statement, balance `SUM`, daily-limit sum, velocity rule; allows index-only scans | Q1 |
| `journal_entries (transaction_id)` | The commit-time balance check, receipt lookup, reversal mirror, transfer edges | Q3 |
| `ledger_audit_log (entity_name, record_id)` | Ledger-vs-audit verifier, audit lookup by record | — |
| primary/unique keys | Created by constraints | — |

**Removed from v2.0.0 as redundant or useless:** the partial index on a `PENDING` status that cannot occur, a GIN index on alert evidence that nothing queries, a duplicate index on the idempotency key, and an index whose leading column duplicated the primary key.

---
## 5. Money workflows

### 5.1 Principles

1. **Money moves only through the stored procedures** (`SECURITY DEFINER`); the application role has no `INSERT`, `UPDATE` or `DELETE` on any ledger table (`T10a`–`T10c`).
2. Each procedure is **one transaction**: any error rolls back everything, including the idempotency row and any audit rows (`T03k`).
3. Every business error is `RAISE EXCEPTION 'CODE: text'`; the API maps `CODE` to an HTTP status (Section 10.3).
4. Balances are never stored: `balance(account) = SUM(CREDIT) − SUM(DEBIT)` (`fn_account_balance`, view `v_account_balances`).
5. The isolation level is the default **`READ COMMITTED`**, not `SERIALIZABLE`. Correctness comes from **row locks taken before the checks**: after a lock is granted, the next statement takes a fresh snapshot and sees the other transaction's committed lines. `C2` shows what happens without the lock.

### 5.2 Deposit — `sp_deposit_funds(account, amount, acting_user, idempotency_key, description) → transaction id` (TELLER or ADMIN)

| Step | Action | Rejects with |
|---|---|---|
| 1 | Amount > 0, at most 2 decimals, below 10¹³; key present (≥ 8 characters); caller has TELLER or ADMIN | `INVALID_AMOUNT`, `IDEMPOTENCY_KEY_REQUIRED`, `NOT_AUTHORIZED` |
| 2 | **Reserve the idempotency key inside this transaction** (`fn_idempotency_begin`, Section 5.3.1). An exact replay returns the stored transaction id and stops: nothing is posted. The same key with another fingerprint is refused | `IDEMPOTENCY_KEY_REUSED` |
| 3 | Lock the account row (`FOR UPDATE`); it must exist and be `ACTIVE` | `ACCOUNT_NOT_FOUND`, `ACCOUNT_NOT_ACTIVE` |
| 4 | Find the vault-cash ledger account `1000-<currency>` | `CONFIG_ERROR` |
| 5 | Insert the header (`DEPOSIT`) and two lines: `DEBIT` vault cash (`account_id` NULL), `CREDIT` the customer account | — |

Effect: the customer's balance and the bank's cash assets both rise; Σ debits = Σ credits (`T02a`, `T02d`, `T02e`). Seeded accounts receive opening funds through this same procedure with a fixed key per account, so running `08_demo_funds.sql` twice cannot fund an account twice (Section 11). Since v3.3 a deposit is idempotent exactly like a transfer: a client that times out and retries cannot post the money twice (`T13`, `C9`). The key is reserved *before* the account lock, so the global lock order (Section 5.6) is unchanged, and a deposit refused after the reservation (frozen account, unknown account) rolls the reservation back with everything else (`T13j`, `T13k`, `T13l`).

### 5.3 Transfer — `sp_execute_transfer(sender, receiver, amount, acting_user, idempotency_key, description) → transaction id`

| Step | Action | Rejects with |
|---|---|---|
| 1 | Amount > 0 with ≤ 2 decimals; sender ≠ receiver; key present (≥ 8 characters) | `INVALID_AMOUNT`, `SELF_TRANSFER`, `IDEMPOTENCY_KEY_REQUIRED` |
| 2 | Both accounts exist; caller is the sender's owner, a TELLER or an ADMIN | `ACCOUNT_NOT_FOUND`, `NOT_AUTHORIZED` |
| 3 | **Reserve the idempotency key inside this transaction** (`fn_idempotency_begin`, Section 5.3.1: `INSERT … ON CONFLICT DO NOTHING`, request fingerprint computed by the database). A new key is reserved; the same fingerprint returns the stored transaction id and stops; a different fingerprint is refused | `IDEMPOTENCY_KEY_REUSED` |
| 4 | Lock both account rows, **smaller id first** (`LEAST`, then `GREATEST`) | — |
| 5 | With the locks held, check: both `ACTIVE`; same currency; amount ≤ single limit; rolling-24-hour sum of the sender's `TRANSFER` debits + amount ≤ daily limit; balance ≥ amount | `ACCOUNT_NOT_ACTIVE`, `CURRENCY_MISMATCH`, `LIMIT_EXCEEDED`, `INSUFFICIENT_FUNDS` |
| 6 | Insert the header (`TRANSFER`, status `POSTED`) and the `DEBIT` sender / `CREDIT` receiver lines | — |

Notes. (a) The key is reserved *before* the account locks. A concurrent request with the same key therefore blocks on the key row until the first finishes, then sees it: exactly one transfer (`C8`, `T05a`). (b) A failed request rolls back its key row, so the same key can be retried after the cause is fixed (`T05f`, `T05g`). (c) The daily limit counts only `TRANSFER` debits of the last 24 hours and **includes transfers that were later reversed** (a deliberately conservative rule). (d) The daily-limit check is safe under concurrency because every transfer by one sender serialises on the sender's row lock (`C7`: exactly 2 of 40 concurrent attempts succeed). (e) A frozen account can neither send nor receive (`T11a`, `T11b`).

### 5.3.1 Idempotency contract shared by deposits and transfers (v3.3)

Both money-posting entry points use the same table (`idempotency_keys`, no new table) and the same helper `fn_idempotency_begin(user, key, fingerprint, tx id, amount, http status)`, so the semantics cannot drift apart.

**Request to database, step by step.**

1. The client sends the header `Idempotency-Key` (required, at least 8 characters; a missing or shorter key is rejected by FastAPI with `422` before the database is touched) on `POST /api/v1/deposits` and `POST /api/v1/transfers`.
2. The API resolves `acting_user_email` to `users.user_id` and passes that id to the procedure. **The key is scoped to this acting user** (`PRIMARY KEY (user_id, idempotency_key)`): for a deposit it is the teller or admin who made the request, exactly as the sender (or the teller acting for the sender) is the key owner for a transfer. Two different users may use the same key text independently (`T05e`, `T13o`).
3. The procedure validates the request first (amount, key length, role), because an unauthorised or malformed request must not reserve anything (`T13m`, `T13n`).
4. It computes the **fingerprint inside the database**: SHA-256 of `TRANSFER|sender|receiver|amount(2 decimals)|description` or `DEPOSIT|account|amount(2 decimals)|description`. The operation name comes first, so a key used for a transfer can never be replayed as a deposit (or the other way round) by the same user (`T13f`, `T13g`).
5. `fn_idempotency_begin` runs `INSERT … ON CONFLICT (user_id, idempotency_key) DO NOTHING` **in the caller's transaction**. One row inserted → the key is new and reserved. Zero rows → the key exists: the same fingerprint returns the stored transaction id (replay), a different fingerprint raises `IDEMPOTENCY_KEY_REUSED`.
6. A new request continues with the account locks and the posting. A replay posts nothing and touches no account.

| Situation | Database result | HTTP |
|---|---|---|
| New key | money posted; row stored with `response_status` 201 (deposit) or 200 (transfer) and a body holding only the transaction id and amount | 201 (deposit), 200 (transfer) |
| Same user, key and fingerprint (client retry after a timeout) | stored transaction id returned; nothing is posted (`T13a`, `T13b`, `T05a`, `T05b`) | the same code as the original answer |
| Same user and key, different amount, account, receiver, description or operation | `IDEMPOTENCY_KEY_REUSED` (`T13c`–`T13g`, `T05c`, `T05d`) | 409 |
| Same key text, different acting user | independent reservation (`T13o`) | normal |
| Request refused after the reservation (frozen account, insufficient funds, limit…) | the whole transaction rolls back **including the reservation**; the same key can be retried after the cause is fixed (`T13j`–`T13l`, `T05f`, `T05g`) | the error's code |
| Concurrent duplicates | the second request blocks on the primary-key entry until the first one commits (then it replays) or rolls back (then it proceeds): exactly one posting (`C8` for transfers, `C9` for deposits) | 200/201 and replays |

**Replay status is read live.** The stored response deliberately contains no status (`T13p`). After every call the API reads `transactions.status` for the returned id and answers `{"transaction_id": …, "status": "POSTED" | "REVERSED"}` for deposits and transfers alike. A replay of a request whose transaction was reversed later therefore says `REVERSED`, still without posting anything (`T13q`, `T14a`–`T14c`, `A20`).

**Not in scope.** No key expiry or clean-up job, and the stored row is not a full HTTP response cache; the contract guarantees "same key + same request = the same transaction, posted once".

### 5.4 Balance

`fn_account_balance(account)` sums the account's lines; `v_account_balances` does it for all accounts; the API statement endpoint returns lines plus the balance. Bank vault cash is the same sum over the `1000-<ccy>` lines with the opposite sign; after any workload, **customer PKR balances equal vault-cash movement** (`T02e`, `C6`).

### 5.5 Reversal — `sp_reverse_transaction(original, reason, authorized_by) → reversal id` (ADMIN or COMPLIANCE_OFFICER)

| Step | Action | Rejects with |
|---|---|---|
| 1 | Caller is ADMIN or COMPLIANCE_OFFICER; reason given | `NOT_AUTHORIZED` |
| 2 | Lock the original transaction row; it must exist, be `POSTED`, and be a `DEPOSIT` or `TRANSFER` (a `REVERSAL` cannot be reversed; a second reversal finds status `REVERSED`) | `TRANSACTION_NOT_FOUND`, `NOT_REVERSIBLE` |
| 3 | Lock the customer accounts it touched, in ascending id | — |
| 4 | Insert a new `REVERSAL` transaction with **mirrored lines** (debit↔credit, same accounts and amounts); reference code truncated safely to 64 chars (`left('REV-' \|\| v_ref, 64)`) | — |
| 5 | Insert the `transaction_reversals` link; set the original's status to `REVERSED` (the only update the state guard permits) | — |
| 6 | If any customer account touched would now be negative, abort everything | `REVERSAL_WOULD_OVERDRAW` |

Nothing is edited or deleted: the original lines stay, and the net effect is shown by the new lines (`T06a`–`T06c`). Once the original is `REVERSED`, an idempotent replay of its request reports `REVERSED` (Section 5.3.1) and a transfer stops being a fraud-detection edge (Section 7.1). Design decisions to confirm with the instructor: a reversal is *refused* rather than allowed to overdraw the receiver (`T06i`, `T06j`), and a compliance reversal is allowed even when an account is frozen.

### 5.6 What the locking strategy guarantees — and what it does not

*Guaranteed and tested.* Every routine that changes a balance or an account (`sp_deposit_funds`, `sp_execute_transfer`, `sp_reverse_transaction`, `sp_set_account_status`) acquires its locks in **one global order**: idempotency-key row → original transaction row (reversals only) → account rows in ascending id → the audit advisory lock (taken by the audit trigger when the first ledger row is written). A cycle of lock waits **among these routines** is therefore impossible. Evidence: with 8 clients sending 400 transfers in both directions between the same two accounts through the real procedure there were **0 deadlock failures** (`C3`); the same two-account pattern with locks taken in the *requested* order produced **137 and 142 deadlock failures in two reference runs** (`C4a`; the count varies run to run) while smallest-id-first produced 0 (`C4b`).

*Not guaranteed.* That no deadlock can ever occur in the database. Ad-hoc statements run by an administrator, a future routine that locks in a different order, or foreign-key checks (which take `FOR KEY SHARE` locks on referenced rows) can still create waits that PostgreSQL's deadlock detector resolves by aborting one transaction with SQLSTATE `40P01`. The API maps `40P01` and `40001` to HTTP 503 so the client retries.

*So the precise claim of this project is:* **"no lock-order deadlocks between the project's own routines under the tested workloads"** — not "deadlocks are impossible", and not "transactions never abort": invalid requests are aborted by design, and PostgreSQL may abort a victim if an unforeseen deadlock occurs.

The single advisory lock used by the audit chain is acquired after the account locks and held to commit, so among these routines it cannot close a lock-order cycle with them; its cost is that writers are serialised (Section 1.5).

### 5.7 Account status — `sp_set_account_status(account, new_status, acting_user)` (TELLER, ADMIN or COMPLIANCE_OFFICER)

`ACTIVE ↔ FROZEN`, and `ACTIVE`/`FROZEN → CLOSED` only with a zero balance; `CLOSED` is terminal; anything else is `INVALID_STATE_CHANGE` (`T11d`–`T11f`). Each change is audited (`T11g`).

### 5.8 Error vocabulary

`INVALID_AMOUNT`, `SELF_TRANSFER`, `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_REUSED`, `NOT_AUTHORIZED`, `ACCOUNT_NOT_FOUND`, `TRANSACTION_NOT_FOUND`, `ACCOUNT_NOT_ACTIVE`, `CURRENCY_MISMATCH`, `LIMIT_EXCEEDED`, `INSUFFICIENT_FUNDS`, `NOT_REVERSIBLE`, `REVERSAL_WOULD_OVERDRAW`, `INVALID_STATE_CHANGE`, `LEDGER_IMBALANCE` (commit-time trigger), `IMMUTABLE_TABLE` (guards), `CONFIG_ERROR`.

---

## 6. Functions, procedures and triggers

| Object | Kind | Security | Purpose |
|---|---|---|---|
| `sp_deposit_funds` | procedure | DEFINER | Section 5.2 |
| `sp_execute_transfer` | procedure | DEFINER | Section 5.3 |
| `sp_reverse_transaction` | procedure | DEFINER | Section 5.5 |
| `sp_set_account_status` | procedure | DEFINER | Section 5.7 |
| `fn_scan_fraud_rules` | function | DEFINER | Section 7 |
| `fn_verify_audit_chain`, `fn_verify_ledger_against_audit` | functions | DEFINER | Section 8 |
| `fn_idempotency_begin` | function | DEFINER | Shared key reservation / replay / conflict logic of deposits and transfers (Section 5.3.1); executable only by the owner and the DEFINER procedures (`EXECUTE` revoked from `PUBLIC`, granted to no login) |
| `fn_account_balance`, `fn_has_role` | functions | DEFINER | Derived balance; role check used by procedures |
| `fn_audit_hash`, `fn_audit_genesis` | functions | invoker, immutable | One canonical hash definition shared by trigger and verifier |
| `fn_create_journal_partition` | function | invoker (owner runs it) | Create a monthly partition |
| `fn_verify_transaction_balance` | trigger function | invoker | Double-entry check |
| `fn_audit_row` | trigger function | DEFINER | Writes the hash chain |
| `fn_block_mutation`, `fn_guard_transaction` | trigger functions | invoker | Immutability, state machine |

All `SECURITY DEFINER` routines pin `SET search_path = public, pg_temp` (otherwise a caller could shadow objects), and `EXECUTE` is revoked from `PUBLIC` and granted explicitly (Section 9; `T10k`, `T10l`).

| Trigger | On | Timing | Effect |
|---|---|---|---|
| `trg_balance_on_journal` | `journal_entries` (and every partition) | `AFTER INSERT`, **constraint, deferrable, initially deferred**, row | At COMMIT: the transaction has ≥ 2 lines and debits = credits per currency |
| `trg_balance_on_transaction` | `transactions` | same | Catches a header with no lines (`T04b`) |
| `trg_audit_journal` / `_transactions` / `_accounts` | the three tables | `AFTER`, row | Append to the hash chain (Section 8) |
| `trg_journal_immutable`, `trg_audit_immutable` | `journal_entries`, `ledger_audit_log` | `BEFORE UPDATE OR DELETE`, row | Always raises `IMMUTABLE_TABLE` |
| `trg_journal_no_truncate`, `trg_audit_no_truncate` | same (parent only) | `BEFORE TRUNCATE`, statement | Blocks `TRUNCATE` |
| `trg_guard_transaction` | `transactions` | `BEFORE UPDATE OR DELETE`, row | No delete; only `POSTED → REVERSED` of a deposit/transfer, other columns unchanged |

Why the balance trigger is *deferred*: inside one transaction the two lines are inserted one after the other, so the books are momentarily unbalanced; the check must wait for COMMIT. Tested: one-sided posting, header without lines and equal-total-but-different-currency postings are all rejected at COMMIT and leave nothing behind (`T04a`–`T04c`, `T04f`).

---

## 7. Fraud detection

Both rules are SQL inside the database, read their thresholds from `fraud_rules`, and are run by `fn_scan_fraud_rules()`, which returns `(rule_code, alerts_recorded)`. They read the view `v_transfer_edges` (one row per customer-to-customer transfer **that is still `POSTED`**: from account, to account, amount, time). Deposits and reversals are not edges, and since v3.3 a transfer that has been `REVERSED` is not an edge either (Section 7.1). Alerts are inserted with `ON CONFLICT DO NOTHING` on `UNIQUE (rule_id, account_id, transaction_id)`, so scanning twice never duplicates (`T08h`). A disabled rule is skipped (`T08j`).

| Rule | Seeded parameters | Technique | Alert is raised at |
|---|---|---|---|
| `VELOCITY_BURST` | `min_count` 5 transfers, `min_amount` 0, `window_seconds` 60 | `COUNT(*)`/`SUM(amount) OVER (PARTITION BY from_account ORDER BY created_at RANGE BETWEEN make_interval(secs => window) PRECEDING AND CURRENT ROW)`; filters edges by `e.amount >= r.min_amount`; `LAG` on the count so the alert fires **once per burst** | the transfer that makes the count reach the threshold |
| `LAYERING_CHAIN` | `min_count` 3 hops, `min_amount` 50,000, `window_seconds` 86,400 | `WITH RECURSIVE` over the edges: an anchor transfer ≥ `min_amount` whose sender did **not** just receive a large transfer (so only the origin of a chain starts one), steps to the receiver's later outgoing transfers ≥ `min_amount` inside the window, array path and `NOT (account = ANY(path))` as the cycle guard, depth capped at 5, `DISTINCT ON` keeps the longest chain per start | the **first** transfer of the chain, on the origin account |

Each alert stores JSON evidence: the velocity alert holds the count, total, threshold and window; the chain alert holds hops, the account-number path, the transaction ids, the thresholds and the times.

**Scenarios tested (`T08`):** S1 five transfers in seconds → one alert; S2 four transfers → none; S3 `C1→C2→C3→C4` at 60,000 → one 3-hop alert with path `["C1","C2","C3","C4"]`; S4 hops of 40,000 → none; S5 two hops → none; S6 a 4-hop chain → **one** alert (the sub-chains starting at its 2nd and 3rd accounts are not alerted again); S7 a three-account ring → **no alert** (rings are not detected); re-scan → 0 new; a 6th transfer inside the same burst → 0 new. v3.3 adds R1–R4 for reversed transfers (`T08l`–`T08s`, Section 7.1).

Known limits: a chain alert is created once per starting transfer and is not updated if the chain grows later; a transfer reversed *after* an alert was raised does not retract that alert (Section 7.1); a scan reads the whole history (fine at demo scale; restrict the edges to a recent window if needed). Scheduling is manual or by the API's scan endpoint.

### 7.1 Reversed transfers and historical alerts (v3.3)

**Active edges only.** `v_transfer_edges` now filters `t.transaction_type = 'TRANSFER' AND t.status = 'POSTED'`. Both rules read nothing but this view (the velocity window functions, the layering anchor, the layering recursive step and the anchor's "did the sender just receive a large transfer" test), so a reversed transfer can no longer be counted in a burst, start a chain, or be a hop of one (`T08l`–`T08q`). The `REVERSAL` transaction itself was never an edge (type `REVERSAL`).

**What the tests show (scenarios R1–R4).** R1: five transfers, one reversed → four active edges → no velocity alert. R2: a three-hop chain whose last hop is reversed → two active hops → no chain alert. R3 and R4 are the unreversed controls and do alert (so the silence of R1 and R2 is not "the scan is broken"); after the scan, R4's alert transaction and R3's last hop are reversed.

**Existing alerts are history, not live state.** An alert records that *at scan time* the pattern existed. If one of its transactions is reversed later, the alert is **not deleted, not edited and not auto-closed**: the evidence stays, keeps its triage status (`OPEN`, `DISMISSED`…), and a re-scan neither duplicates nor removes it (`T08r`). What changes is the information next to it: `GET /api/v1/fraud/alerts` now returns `transaction_status` (`POSTED` or `REVERSED`, from `transactions`) so a reviewer sees that the alert's transaction was reversed and can dismiss the alert deliberately (`T08s`, `A23`). A reversal raised *before* a scan is simply never part of that scan's evidence.

**Consequences accepted.** A genuine fraudster whose transfers are reversed no longer shows up in future scans for those transfers, which is the intended meaning of a reversal; the earlier alert remains the record. The two rules and their parameters are unchanged; no third rule was added.

---

## 8. Audit hash chain and verification

### 8.1 What is recorded

`ledger_audit_log` receives one record for every `INSERT` on `journal_entries`, and every `INSERT`/`UPDATE` on `transactions` and `accounts` (status changes, reversals, limit edits). A record holds the entity, the primary-key value as text, the action, the old and new row as JSON, **`session_user`** (the login that connected — `current_user` would show the `SECURITY DEFINER` owner), the time, and two hashes.

### 8.2 The hash

```
current_hash = SHA-256( log_id | entity | record_id | action | old_state | new_state |
                        executed_by | recorded_at (UTC, microseconds) | previous_hash )
```

The first record's `previous_hash` is 64 zeros. **One SQL function, `fn_audit_hash`, builds this value for the trigger and for the verifier**, so they cannot drift apart. Every field of the record is inside the hash.

### 8.3 Why the chain cannot fork

Two concurrent transactions could both read the same "last hash" and both append, forking the chain. The trigger therefore takes `pg_advisory_xact_lock(827364)` before reading the last hash, assigns `log_id` from the sequence *after* the lock, and holds the lock until commit; writers are serialised and `previous_hash` values are unique (`C5` checks `count(*) = count(DISTINCT previous_hash)` after all concurrent experiments). The cost is that money-posting transactions queue behind one another (Section 1.5).

### 8.4 Two verifiers, because each sees different attacks

| Function | Detects | Result |
|---|---|---|
| `fn_verify_audit_chain()` | An audit record edited (`HASH_MISMATCH` at that `log_id`, `T09e`) or deleted from the middle (`LINK_BROKEN` at the next record, `T09f`) | `(is_valid, total_records, broken_log_id, error_message, head_hash)` |
| `fn_verify_ledger_against_audit()` | A journal line changed (`ROW_DIFFERS_FROM_AUDIT`, `T09g`), deleted (`LEDGER_ROW_MISSING`, `T09h`) or inserted without an audit record (`NO_AUDIT_RECORD`, `T09i`) | rows of `(entry_id, problem)`; none when consistent |

Editing a journal line alone leaves the chain valid (`T09g`) — which is exactly why verifier 2 exists. (v2.0.0's tamper test edited a journal line and expected the chain verifier to notice; it cannot.)

### 8.5 What the chain does **not** prevent — stated plainly

* The table owner or a superuser can disable triggers (`ALTER TABLE … DISABLE TRIGGER`, or `session_replication_role = replica`) and change rows. The tests use the second method to simulate a privileged attacker and **roll the damage back**.
* Such a user can also **edit a ledger line and recompute the whole chain after it**. Both verifiers then report success (`T09j`); only the **head hash**, copied somewhere the attacker cannot write (printed, e-mailed, another system), differs. The dashboard and `fn_verify_audit_chain()` expose `head_hash` for this purpose.
* Deleting the *last* records cannot be detected from inside the database; again the externally stored head hash is the defence.
* Therefore the correct claim is **tamper-evident against everyone without superuser/owner rights, and against privileged users only if the head hash is anchored outside the database**.

---

## 9. Database roles and privileges

No Row-Level Security and no JWT. Three ordinary roles plus the PostgreSQL superuser used only for set-up and tests.

| Role | Used by | Can |
|---|---|---|
| `apex_owner` | owns all objects; runs the scripts | everything on its own objects (a deployment account, not used by the app) |
| `apex_app_user` | the FastAPI service | `SELECT` on business tables and views; **column-level** `SELECT` on `users` without `password_hash`; `UPDATE (alert_status)` on `fraud_alerts`; `EXECUTE` on the four procedures, the fraud scan, both verifiers and `fn_account_balance`. **No** `INSERT/UPDATE/DELETE` on any ledger table, **no** access to `ledger_audit_log` or `idempotency_keys` |
| `apex_auditor` | a read-only compliance login | `SELECT` on all tables (but not `password_hash`) including the audit log; `EXECUTE` on the verifiers and `fn_account_balance`; cannot post anything |

Everything is tested by connecting **as** each role (`T10a`–`T10p`): the app role cannot delete or insert ledger rows, cannot read `password_hash`, the audit log or the idempotency table; it *can* transfer through the procedure, and the resulting audit rows show `executed_by = apex_app_user` (`T10h`, `T10j`); a role with no grants cannot call the procedures or the scan (`T10k`, `T10l`); the auditor can verify but not post or delete (`T10m`–`T10p`).

The in-database "acting user" is a parameter (the e-mail the API receives). Role checks inside the procedures (`fn_has_role`) are an **application-level authorization model, not authentication**: anyone who can call the API can name any user. Replacing that with real authentication is out of scope.

---
## 10. Backend and dashboard

Both are in the proposal, so both are specified, and a tested reference version (plus v3.1 UI/validation polish) is in Appendix C. They are **thin**: no financial logic, one `CALL` per state change, connecting as `apex_app_user`. Build them last (Section 15).

### 10.1 Backend modules

| File | Role |
|---|---|
| `api/db.py` | asyncpg pool (`APEX_DSN`); maps the business error codes to HTTP statuses; looks up the acting user and accounts |
| `api/main.py` | The 8 endpoints and their request models (Pydantic); `tx_id: UUID` path validation on reversals |
| `api/smoke_test.py` | 15 end-to-end checks with FastAPI's `TestClient` against a freshly built, **unfunded** database |
| `ui/app.py` | Streamlit (`>=1.52`) with three tabs (`Transfer`, `Fraud`, `Audit`) calling the API with `requests` (`APEX_API`), instant balance refresh, and a Statement & Reversal expander |
| `ui/ui_test.py` | 5 headless checks with Streamlit's `AppTest`; needs the API running and the **funded** demo data |

### 10.2 Endpoints (8)

| # | Endpoint | Database call | Notes |
|---|---|---|---|
| 1 | `GET /api/v1/accounts` | `v_account_balances` | Accounts with derived balances |
| 2 | `GET /api/v1/accounts/{number}/statement?days=31` | `journal_entries`, `fn_account_balance` | **Always date-filtered** so partitions can be pruned and the account index used |
| 3 | `POST /api/v1/deposits` | `sp_deposit_funds` | TELLER/ADMIN; **requires `Idempotency-Key` header** (≥ 8 characters; missing → `422`); HTTP 201 for the first request *and* for an exact replay (same transaction id, nothing posted again); same key with another payload → `409 IDEMPOTENCY_KEY_REUSED`; answer `{transaction_id, status}` |
| 4 | `POST /api/v1/transfers` | `sp_execute_transfer` | **Requires `Idempotency-Key` header** (≥ 8 characters); a replay returns the same transaction id and the **current** status (`POSTED`, or `REVERSED` if the original was reversed later); answer `{transaction_id, status}`, HTTP 200 |
| 5 | `POST /api/v1/transfers/{tx_id}/reverse` | `sp_reverse_transaction` | `tx_id` validated as UUID (`422` if invalid); ADMIN/COMPLIANCE_OFFICER |
| 6 | `POST /api/v1/fraud/scan` | `fn_scan_fraud_rules` | Returns alerts recorded per rule |
| 7 | `GET /api/v1/fraud/alerts?status=` | `fraud_alerts`, `transactions` | With JSON evidence and the **current status of the alert's transaction** (`transaction_status`; Section 7.1) |
| 8 | `GET /api/v1/audit/verify` | both verifiers | Chain result including head hash, plus ledger problems |

Optional later endpoints (not built): account status change (`sp_set_account_status`), alert triage, `/health`.

### 10.3 Error mapping

| Database code | HTTP |
|---|---|
| `INVALID_AMOUNT`, `SELF_TRANSFER`, `CURRENCY_MISMATCH`, `IDEMPOTENCY_KEY_REQUIRED` | 422 |
| `NOT_AUTHORIZED` | 403 |
| `ACCOUNT_NOT_FOUND`, `TRANSACTION_NOT_FOUND` | 404 |
| `ACCOUNT_NOT_ACTIVE`, `INSUFFICIENT_FUNDS`, `LIMIT_EXCEEDED`, `IDEMPOTENCY_KEY_REUSED`, `NOT_REVERSIBLE`, `REVERSAL_WOULD_OVERDRAW`, `INVALID_STATE_CHANGE`, `LEDGER_IMBALANCE` | 409 |
| Deadlock / serialization failure (`40P01`, `40001`) | 503 (client retries with the same key) |
| Anything else | 500 |

### 10.4 Dashboard

Transfer tab: live-refreshing account list with derived balances, transfer form (acting user across `cust1`–`cust13` and staff; idempotency key shown; pressing **Send** twice shows the duplicate being suppressed), teller deposit form (with its own idempotency key shown and a *New deposit key* button; pressing **Deposit** twice shows the duplicate suppressed), plus a collapsible **Account statement & transaction reversal** expander so examiners can inspect journal lines and trigger compensating reversals directly in the UI. Fraud tab: **Run fraud scan**, alert table, JSON evidence per alert. Audit tab: **Verify audit chain** with the head hash to copy outside the database. v2.0.0's fourth tab with a "Simulate Database Tamper" button was **removed**: the application role cannot (and must not be able to) tamper; tampering is shown in `T09` and in a `psql` demonstration instead.

Run (repository root, after building and optionally running `08_demo_funds.sql`):

```bash
pip install -r api/requirements.txt -r ui/requirements.txt
cd api && APEX_DSN="postgresql://apex_app_user:change_me_app@localhost:5432/apexledger_db" python -m uvicorn main:app --port 8000
APEX_API=http://localhost:8000 streamlit run ui/app.py          # second terminal
```

*(On Windows PowerShell, set env vars with `$env:APEX_DSN="..."` and `$env:APEX_API="http://localhost:8000"`.)*

The reference run, including the v3.1 UI additions, passed 23/23 API checks and 5/5 headless dashboard checks (the new statement/reversal panel was also exercised by hand through `AppTest`). A real browser render was not done (Section 19).

---

## 11. Seed data and synthetic data

| What | Script | Notes |
|---|---|---|
| Reference data: currencies PKR/USD; 5 roles; 4 ledger accounts (`1000-`/`2000-` for each currency); 2 fraud rules | `sql/07_seed.sql` | Deterministic, plain SQL |
| Demo users: `admin@`, `teller@`, `auditor@`, `compliance@apex.test`; 13 customers `cust1@…cust13@apex.test`; accounts `ACC-0001…ACC-0012` (PKR) and `ACC-USD1` (USD) | `sql/07_seed.sql` | Demo password `Password123!`, stored only as a bcrypt hash (`crypt`/`gen_salt('bf')`). Classroom credentials only |
| Opening balances: 100,000 PKR per PKR account, 5,000 USD | `sql/08_demo_funds.sql` (optional) | Posted through `sp_deposit_funds` with a fixed key per account (`DEMO-OPEN-<account number>`), so running the file again is harmless. **Do not run before the automated tests**: they assume unfunded accounts and create their own accounts and deposits |
| Fraud scenarios S1–S7 | `tests/05_fraud.sql` | Created through the real procedures, one transaction per statement, so the ledger and audit stay consistent |
| Bulk benchmark data: 500 accounts, 50,000 transfers (100,000 lines) spread across 2026 | `tests/08_benchmark_load.sql` | Plain `generate_series`; switches user triggers off for speed, so it **writes no audit rows** — scratch database only |

No Python data generator and no external libraries are needed (v2.0.0's Faker-based 10,000-line generator was dropped).

---

## 12. Tests and expected outcomes

### 12.1 How to run

```bash
# Linux / macOS / Git Bash / WSL:
export PGHOST=localhost PGPORT=5432 PGUSER=postgres
./run_all.sh                                                # rebuilds apexledger_db, runs everything, prints PASS/FAIL lines
```

```powershell
# Windows PowerShell (native):
$env:PGHOST="localhost"; $env:PGPORT="5432"; $env:PGUSER="postgres"
.\run_all.ps1                                               # rebuilds apexledger_db, runs SQL + pgbench + pg_dump/pg_restore tests
```

Both runners build the database from scratch, load the helper schema `apex_test` (test-only; it is dropped with the database and is **not** one of the 14 tables), run `tests/01…06*.sql`, then `07_concurrency` (`pgbench`) and `09_backup_restore` (`pg_dump`/`pg_restore`). A line starting `PASS` or `FAIL` is printed per check, followed by `SUMMARY: <n> PASS, <m> FAIL`; the exit code is 1 if anything failed or nothing passed (v3.3). Expected on a clean machine: `SUMMARY: 147 PASS, 0 FAIL`. (On Windows, run `setup_pgpass.ps1` once, see Appendix D, so that the `\c` role switches in `04_immutability_security.sql` and the role logins authenticate without a prompt.)

Reference run (Linux): **147 PASS, 0 FAIL** — 137 `T` checks (T01–T14) and 10 `C` checks. Two are *experiments that pass when the hazard is shown* (`C2` overdraft without locks; `C4a` deadlocks without lock ordering). Additionally `api/smoke_test.py` 23/23, `ui/ui_test.py` 5/5, and the optional `tests/concurrency_async.py` 1/1.

### 12.2 Test catalogue (from the reference run's output)

A `PASS` means the stated condition held. The IDs are used throughout this report.

**T01 — Structure, partitions, indexes, deferred trigger on a partitioned table**

| ID | Condition proven by this check |
|---|---|
| `T01a` | exactly 14 logical tables in schema public (partitions excluded) with the expected names |
| `T01b` | journal_entries has 24 monthly partitions plus one DEFAULT partition |
| `T01c` | journal_entries carries exactly: primary key, account-history index, transaction_id index |
| `T01d` | balance constraint trigger exists, DEFERRABLE INITIALLY DEFERRED, on the parent and on all 25 partitions (26 relations) |
| `T01e` | balanced posting dated 2030 is accepted and stored in journal_entries_default |
| `T01f` | unbalanced posting in the DEFAULT partition is rejected at COMMIT |
| `T01g` | creating the 2030-05 partition fails (SQLSTATE 23514) while DEFAULT holds 2030-05 rows |
| `T01h` | creating a partition for an empty future month works (2028-01) |

**T02 — Deposit, transfer, derived balance**

| ID | Condition proven by this check |
|---|---|
| `T02a` | deposit of 1000 gives the account a derived balance of 1000 |
| `T02b` | transfer of 300: balances become 700 and 300 |
| `T02c` | the transfer wrote exactly one DEBIT and one CREDIT line of 300 |
| `T02d` | every transaction in the ledger has debits = credits per currency (ledger-wide check) |
| `T02e` | sum of customer PKR balances equals vault-cash movement (bank assets = customer liabilities) |
| `T02f` | transfer response carries the transaction id; header is POSTED/TRANSFER |

**T03 — Rejections, limits, rollback leaves nothing behind**

| ID | Condition proven by this check |
|---|---|
| `T03a` | negative amount -> INVALID_AMOUNT |
| `T03b` | zero amount -> INVALID_AMOUNT |
| `T03c` | three decimals -> INVALID_AMOUNT |
| `T03d` | self transfer -> SELF_TRANSFER |
| `T03e` | unknown receiver -> ACCOUNT_NOT_FOUND |
| `T03f` | currency mismatch PKR -> USD -> CURRENCY_MISMATCH |
| `T03g` | insufficient funds (700 available, 1500 requested) -> INSUFFICIENT_FUNDS |
| `T03h` | a different customer may not move the money -> NOT_AUTHORIZED |
| `T03i` | a customer may not deposit -> NOT_AUTHORIZED |
| `T03j` | missing idempotency key -> IDEMPOTENCY_KEY_REQUIRED |
| `T03k` | none of the rejected requests left a transaction or a journal line |
| `T03l` | single limit: 401 > 400 -> LIMIT_EXCEEDED |
| `T03m` | daily limit: the third 400 would make 1200 > 1000 -> LIMIT_EXCEEDED |
| `T03n` | the first two 400-transfers succeeded and the balance is 4200 |

**T04 — The database refuses a bad posting even from raw SQL**

| ID | Condition proven by this check |
|---|---|
| `T04a` | one-sided posting (a single DEBIT) is rejected at COMMIT |
| `T04b` | transaction header with no journal lines is rejected at COMMIT |
| `T04c` | equal totals in two different currencies are rejected (per-currency balance) |
| `T04d` | account paired with the wrong ledger account is rejected immediately (FK violation 23503) |
| `T04e` | a journal line with amount 0 is rejected (CHECK violation 23514) |
| `T04f` | none of the failed postings persisted |
| `T04g` | a balanced raw posting commits and changes the derived balance (100 -> 125) |

**T05 — Idempotency**

| ID | Condition proven by this check |
|---|---|
| `T05a` | same key + same payload returns the SAME transaction id |
| `T05b` | the money moved exactly once (900 / 100, one transfer header) |
| `T05c` | same key + different amount -> IDEMPOTENCY_KEY_REUSED |
| `T05d` | same key + different receiver -> IDEMPOTENCY_KEY_REUSED |
| `T05e` | keys are per user: the teller may use the same key text for a different request |
| `T05f` | a failed request does not keep its key (insufficient funds) -> INSUFFICIENT_FUNDS |
| `T05g` | the same key can be used again after the failed attempt rolled back |
| `T05h` | idempotency rows store a 64-hex SHA-256 request hash |

**T06 — Reversal**

| ID | Condition proven by this check |
|---|---|
| `T06a` | reversal restores both balances (1000 / 0) |
| `T06b` | original is now REVERSED; reversal is a new POSTED REVERSAL transaction with its own lines; nothing was deleted |
| `T06c` | reversal lines mirror the original (debit<->credit, same accounts and amounts) and transaction_reversals links them |
| `T06d` | second reversal of the same transaction -> NOT_REVERSIBLE |
| `T06e` | a reversal cannot itself be reversed -> NOT_REVERSIBLE |
| `T06f` | a teller may not reverse -> NOT_AUTHORIZED |
| `T06g` | unknown transaction -> TRANSACTION_NOT_FOUND |
| `T06h` | a compliance officer may reverse |
| `T06i` | reversal refused when the receiver already spent the money -> REVERSAL_WOULD_OVERDRAW |
| `T06j` | the refused reversal left no trace (original still POSTED, balances unchanged) |
| `T06k` | a deposit can be reversed while the money is still there (balance back to 500) |

**T07 — Immutability**

| ID | Condition proven by this check |
|---|---|
| `T07a` | UPDATE of a journal line -> IMMUTABLE_TABLE |
| `T07b` | DELETE of a journal line -> IMMUTABLE_TABLE |
| `T07c` | UPDATE of an audit record -> IMMUTABLE_TABLE |
| `T07d` | DELETE of an audit record -> IMMUTABLE_TABLE |
| `T07e` | TRUNCATE of journal_entries -> IMMUTABLE_TABLE |
| `T07f` | TRUNCATE of ledger_audit_log -> IMMUTABLE_TABLE |
| `T07g` | editing a posted transaction header -> IMMUTABLE_TABLE |
| `T07h` | DELETE of a transaction -> IMMUTABLE_TABLE |
| `T07i` | moving a transaction from POSTED back to anything but REVERSED -> IMMUTABLE_TABLE |

**T08 — Fraud scan scenarios S1–S7 and R1–R4 (reversed transfers)**

| ID | Condition proven by this check |
|---|---|
| `T08a` | scan 1 records 1 velocity alert and 2 chain alerts (S3 and S6): LAYERING_CHAIN=2,VELOCITY_BURST=1 |
| `T08b` | velocity alert is for F1-A, raised at the 5th transfer, evidence explains it |
| `T08c` | no alert for 4 transfers (below the threshold) |
| `T08d` | S3: one 3-hop chain alert whose path is C1 -> C2 -> C3 -> C4 |
| `T08e` | S6: ONE alert for the 4-hop chain D1..D5 (the sub-chains starting at D2, D3 are not alerted again) |
| `T08f` | S4 (small hops), S5 (2 hops) and S7 (ring) produce no chain alert |
| `T08g` | every alert carries a rule, an account and a transaction (explainable, linkable) |
| `T08h` | scanning again creates no duplicates: LAYERING_CHAIN=0,VELOCITY_BURST=0 |
| `T08i` | a 6th transfer inside the same burst raises no second alert: LAYERING_CHAIN=0,VELOCITY_BURST=0 |
| `T08j` | a disabled rule is skipped (only LAYERING_CHAIN is reported) |
| `T08k` | alert triage works: an alert can move OPEN -> DISMISSED |
| `T08l` | before the reversals all qualifying transfers are active edges (R1: 5, R2: 3, R3: 3, R4: 5) |
| `T08m` | a reversed transfer is no longer an edge, and its REVERSAL transaction never was |
| `T08n` | scan after the reversals: only the two controls alert: LAYERING_CHAIN=1,VELOCITY_BURST=1 |
| `T08o` | VELOCITY_BURST: R1 (5 sent, 1 reversed = 4 active) raised no alert; the R4 control did |
| `T08p` | LAYERING_CHAIN: R2 (last hop reversed = 2 active hops) raised no alert; the R3 control did (3 hops) |
| `T08q` | no alert (as alert transaction or inside its evidence) refers to a transfer reversed before the scan |
| `T08r` | alerts recorded earlier survive a later reversal of their transaction: kept, still OPEN, not duplicated; rescan adds none |
| `T08s` | the reviewer can see that an alert's transaction was reversed (alert JOIN transactions shows REVERSED) |

**T09 — Audit chain and tamper detection**

| ID | Condition proven by this check |
|---|---|
| `T09a` | untouched chain verifies (238 records) |
| `T09b` | ledger matches the audit log: no missing, extra or differing journal rows |
| `T09c` | the chain starts at the genesis value and every record links to its predecessor |
| `T09d` | transaction status changes (POSTED -> REVERSED) are audited |
| `T09e` | edited audit record: first broken log_id is exactly the edited one, HASH_MISMATCH |
| `T09f` | deleted audit record: the next record reports LINK_BROKEN |
| `T09g` | edited journal line: chain alone stays valid, fn_verify_ledger_against_audit reports ROW_DIFFERS_FROM_AUDIT for that entry |
| `T09h` | deleted journal line: reported as LEDGER_ROW_MISSING |
| `T09i` | unaudited journal line: reported as NO_AUDIT_RECORD |
| `T09j` | LIMIT (expected): a privileged full rewrite passes BOTH verifiers, but the head hash no longer equals the one saved outside the database |
| `T09k` | after all tampering rolled back the chain verifies again with the original head hash |

**T10 — Roles and privileges**

| ID | Condition proven by this check |
|---|---|
| `T10a` | app role: direct DELETE on journal_entries -> SQLSTATE 42501 |
| `T10b` | app role: direct UPDATE on accounts -> SQLSTATE 42501 |
| `T10c` | app role: direct INSERT on journal_entries -> SQLSTATE 42501 |
| `T10d` | app role: cannot read password_hash -> SQLSTATE 42501 |
| `T10e` | app role: cannot read the audit log directly -> SQLSTATE 42501 |
| `T10f` | app role: cannot read idempotency_keys -> SQLSTATE 42501 |
| `T10g` | app role CAN read accounts and the balance view |
| `T10h` | app role CAN transfer through the procedure (SECURITY DEFINER writes the ledger and the audit log) |
| `T10i` | app role can run both verifiers |
| `T10j` | the audit record of that transfer shows the real login (session_user) apex_app_user |
| `T10k` | a role with no grants cannot call sp_execute_transfer -> SQLSTATE 42501 |
| `T10l` | a role with no grants cannot run the fraud scan -> SQLSTATE 42501 |
| `T10m` | auditor role CAN read the audit log and run the verifier |
| `T10n` | auditor role cannot post transfers -> SQLSTATE 42501 |
| `T10o` | auditor role cannot read password_hash -> SQLSTATE 42501 |
| `T10p` | auditor role cannot delete audit records -> SQLSTATE 42501 |

**T11 — Account status**

| ID | Condition proven by this check |
|---|---|
| `T11a` | frozen sender cannot send -> ACCOUNT_NOT_ACTIVE |
| `T11b` | frozen receiver cannot receive -> ACCOUNT_NOT_ACTIVE |
| `T11c` | frozen account cannot be credited by a deposit -> ACCOUNT_NOT_ACTIVE |
| `T11d` | a customer may not change status -> NOT_AUTHORIZED |
| `T11e` | after unfreezing the account can send again |
| `T11f` | an account with money cannot be closed -> INVALID_STATE_CHANGE |
| `T11g` | status changes were written to the audit log (UPDATE records on accounts) |

**T13 — Deposit idempotency (v3.3)**

| ID | Condition proven by this check |
|---|---|
| `T13a` | deposit: same key + same payload returns the SAME transaction id |
| `T13b` | the deposit was posted exactly once (balance 250, one DEPOSIT header, two journal lines) |
| `T13c` | deposit: same key + different amount -> IDEMPOTENCY_KEY_REUSED |
| `T13d` | deposit: same key + different account -> IDEMPOTENCY_KEY_REUSED |
| `T13e` | deposit: same key + different description -> IDEMPOTENCY_KEY_REUSED |
| `T13f` | a key already used by a TRANSFER cannot be reused for a DEPOSIT (operation is part of the fingerprint) -> IDEMPOTENCY_KEY_REUSED |
| `T13g` | a key already used by a DEPOSIT cannot be reused for a TRANSFER -> IDEMPOTENCY_KEY_REUSED |
| `T13h` | deposit: NULL key is refused -> IDEMPOTENCY_KEY_REQUIRED |
| `T13i` | deposit: key shorter than 8 characters is refused -> IDEMPOTENCY_KEY_REQUIRED |
| `T13j` | a deposit refused after the key was reserved (frozen account) rolls the reservation back -> ACCOUNT_NOT_ACTIVE |
| `T13k` | no idempotency row and no journal line remain from the refused deposit |
| `T13l` | the same key works after the failed attempt (retry after rollback): balance 10 + 5 |
| `T13m` | an unauthorised deposit (customer) is refused before any key is reserved -> NOT_AUTHORIZED |
| `T13n` | the refused customer deposit left no idempotency row |
| `T13o` | keys are per acting user: the admin may use the same key text for his own deposit |
| `T13p` | stored response_status: deposit 201, transfer 200; stored body has no stale status field |
| `T13q` | replay of a deposit that was reversed later: same id, status REVERSED, nothing posted again |

**T14 — Transfer replay returns the current status (v3.3)**

| ID | Condition proven by this check |
|---|---|
| `T14a` | replay while the original is still POSTED: same id, status POSTED |
| `T14b` | replay after the original was REVERSED: same id, status REVERSED, nothing posted, balances unchanged (500 / 0) |
| `T14c` | the same key with a different payload is still refused after the reversal -> IDEMPOTENCY_KEY_REUSED |

**T12 — Backup and restore**

| ID | Condition proven by this check |
|---|---|
| `T12` | restored copy has the same 14 tables, row counts, balance total and audit head hash, and its chain verifies (`14\|516\|1032\|1644\|627750.00\|<head hash>`; the four counts and the sum reproduce on every run, the hash differs per run but must be identical on source and copy) |

**C1–C9 — Concurrency experiments (pgbench)**

| ID | Condition proven by this check |
|---|---|
| `C1` | overdraft race, locked procedure: exactly 3 of 40 attempts of 300 succeed; balance 100, never negative |
| `C2` | EXPERIMENT, unlocked check-then-act: more than 3 transfers get through and the balance goes negative (overdraft hazard shown) |
| `C3` | 400 bidirectional A<->B transfers through sp_execute_transfer: 0 deadlock failures (observed: 0); money conserved |
| `C4a` | EXPERIMENT, locks taken in request order (A,B vs B,A): PostgreSQL detects deadlocks (observed: 141) |
| `C4b` | locks taken smallest-id first (the rule used by the procedures): 0 deadlocks (observed: 0) |
| `C5` | after the concurrent run the audit chain verifies, the ledger matches the audit log, and there are no forks (every previous_hash used once) |
| `C6` | after the concurrent run: every transaction is balanced, and customer PKR balances equal vault cash (nothing created or lost) |
| `C7` | daily limit under concurrency: exactly 2 of 40 concurrent attempts succeed (800 sent, 1200 refused) |
| `C8` | 40 concurrent requests with the same idempotency key and payload: exactly one transfer, one key row |
| `C9` | 40 concurrent deposits with the same idempotency key and payload: exactly one deposit, balance 100, one key row |

Total: 147 checks (137 `T`, 10 `C`). API checks `A1`–`A23` and dashboard checks `U1`–`U5` are in Appendix C; `C1-async` is in Appendix B.

### 12.3 What the essential demonstration shows (viva order)

1. `T01a`: exactly 14 tables. 2. `T04a`–`T04c`: raw unbalanced SQL is refused at COMMIT. 3. `T02`, `T03`: deposit, transfer, rejections. 4. `T05`/`C8`: a retried request runs once. 5. `C2` then `C1`: overdraft without locks, none with. 6. `C4a` then `C4b`: lock order. 7. `T06`: reversal. 8. `T08`: alerts with evidence. 9. `T09e`–`T09g`: tamper, then detection; mention `T09j` honestly. 10. `T10`: connect as `apex_app_user` and try to delete.

---

## 13. EXPLAIN (ANALYZE, BUFFERS) experiments

**Method.** Build a scratch database (`./build.sh apexledger_bench` or `.\build.ps1 apexledger_bench`), load the data (`tests/08_benchmark_load.sql`: 500 accounts, 50,000 transfers = 100,000 journal lines), `VACUUM (ANALYZE)` (the load script does this, which enables index-only scans), then run `tests/08_benchmark_queries.sql`. Each query runs twice (read the second run) and is repeated with the index dropped inside a transaction that is rolled back. Parallel query is disabled so that plans are comparable.

**One reference run** (PostgreSQL 16.15, shared hits only, tiny data set). These numbers illustrate the *shape* of the result; they depend on the machine and are **not targets**; the team must record its own.

| Query | Plan without | Plan with | Buffers (without → with) | Execution (without → with) |
|---|---|---|---|---|
| **Q1** one account, one month (`account_id = … AND created_at` in June) | `Seq Scan` of the June partition | `Index Only Scan` on `idx_journal_account_created` (`Heap Fetches: 0`) | 119 → 3 | 0.60 ms → 0.02 ms |
| **Q2** one month's count/sum: date filter written as a range | — | one partition scanned (the other 24 pruned) | 119 | 1.4 ms |
| **Q2′** same month, filter written as `date_trunc('month', created_at) = …` | `Append` over **all 25 partitions** | — | 1,338 | 13.6 ms |
| **Q3** all lines of one transaction | `Seq Scan` on every partition | `Bitmap Index Scan` on `idx_journal_transaction` in every partition | 1,338 → 24 | 4.9 ms → 0.09 ms |

**What to conclude (and what not to).**

* Q1 shows the account-history index turning a partition scan into an index-only read.
* Q2 versus Q2′ shows **partition pruning depends on how the predicate is written**: a plain range on `created_at` prunes; wrapping the column in a function does not. Hence the API always filters statements with a date range.
* Q3 shows the `transaction_id` index (v2.0.0 had none). It also shows that without a date predicate PostgreSQL probes the index of **every** partition (24 buffers for 25 partitions); a lookup that also knew the creation time could prune. The commit-time balance check accepts this cost.
* With 100,000 rows every query is already fast; no claim is made about large-scale behaviour. The expected benefit of partitioning at this size is demonstrative, and the team should say so.

---

## 14. Backup and recovery demonstration

```bash
pg_dump -Fc -d apexledger_db -f apexledger.dump              # logical backup, custom format
createdb -O apex_owner apexledger_restored
pg_restore -d apexledger_restored --no-owner --role=apex_owner apexledger.dump
```

`tests/09_backup_restore.sh` (Linux/Git Bash) and `tests/09_backup_restore.ps1` (Windows PowerShell) do this and then compare source and copy: 14 tables, equal counts of transactions, journal lines and audit rows, equal sum of balances, equal audit **head hash**, and `fn_verify_audit_chain()` is valid on the restored copy (`T12`, reference run: `14 | 482 | 964 | 1517 | 505135.00` | head hash identical on source and copy; the hash value itself changes from run to run).

Facts to state: roles are *cluster-wide* objects and are **not** in a database dump, so the target cluster must already have `apex_owner`, `apex_app_user` and `apex_auditor` (`01_roles_db.sql` creates them); this is a **logical** backup, not point-in-time recovery (no WAL archiving); a backup taken *after* tampering contains the tampered data — the externally stored head hash is what exposes that; restoring into a different cluster or machine was not tested.

---

## 15. Implementation sequence

Build in this order; do not start a stage before its gate passes. Each gate is a set of test IDs from Section 12 (the reference scripts in the appendices can be used as a model, but each member must write, run and understand their own part).

| Gate | Stage | Passes when | Owner |
|---|---|---|---|
| G0 | Environment: PostgreSQL 16, `01_roles_db.sql` runs, `build.*`/`run_all.*` skeleton, repository layout | roles and empty database exist | all |
| G1 | Schema: 14 tables, partitions + default, indexes, `fn_create_journal_partition` | `T01a`–`T01c`, `T01h` | Syed Anas Imam |
| G2 | Posting core: balance constraint triggers, `sp_deposit_funds`, `sp_execute_transfer`, error vocabulary | `T01d`–`T01g`, `T02`, `T03`, `T04`, `C1`, `C2` | Syed Anas Imam |
| G3 | Lifecycle: idempotency (deposits and transfers, shared `fn_idempotency_begin`), `sp_reverse_transaction`, `sp_set_account_status`, transaction state guard | `T05`, `T06`, `T11`, `T13`, `T14`, `C8`, `C9`, `C3`, `C4` | Haroon Afzal |
| G4 | Audit and security: audit trigger and verifiers, immutability triggers, roles and grants | `T07`, `T09`, `T10`, `C5` | Abiha Kashif |
| G5 | Fraud: rules table, edges view (active `POSTED` transfers only), `fn_scan_fraud_rules` | `T08` (including `T08l`–`T08s`) | Hafsa Faizee |
| G6 | Load and recovery: seed, concurrency suite complete (`C7`, `C6`), benchmark, backup | `C1`–`C9`, `T12`, Section 13 | Sandal Asif (with Syed Anas Imam) |
| G7 | API and dashboard | `A1`–`A23`, `U1`–`U5` | Sandal Asif |
| G8 | Integration: `run_all` green on a clean machine, demo rehearsal, report numbers replaced with the team's own | all of the above | all |

The audit trigger touches the same inserts as the posting code, so G2's tests should be re-run after G4. The API is on the critical path for the proposal's deliverables, so schedule G7 before the deadline rather than after it; if time is short, the `psql` demonstration covers every database objective.

---

## 16. Work allocation (5 members)

| Member | Role | Builds | Owns tests |
|---|---|---|---|
| Syed Anas Imam (25SP-008-CS) | Database kernel and core accounting | `02_schema.sql`, partitions and indexes, balance triggers, `sp_deposit_funds`, `sp_execute_transfer`, helper functions | `T01`–`T04`, `C1`, `C2`, `C6` |
| Haroon Afzal (25SP-022-CS) | Transaction lifecycle, idempotency, concurrency | `idempotency_keys` logic, `sp_reverse_transaction`, `sp_set_account_status`, `fn_guard_transaction`, `pgbench` scripts | `T05`, `T06`, `T11`, `C3`, `C4`, `C7`, `C8` |
| Hafsa Faizee (25SP-007-CS) | Fraud analytics | `fraud_rules`/`fraud_alerts`, `v_transfer_edges`, `fn_scan_fraud_rules` | `T08` |
| Abiha Kashif (25SP-005-CS) | Audit and security | `fn_audit_hash`, `fn_audit_row`, both verifiers, immutability triggers, roles and grants | `T07`, `T09`, `T10`, `C5` |
| Sandal Asif (25SP-053-CS) | Integration, interface, data and performance | `07_seed.sql`, benchmark load and `EXPLAIN` write-up, backup demo, FastAPI, Streamlit | `T12`, `A1`–`A15`, `U1`–`U4`, Section 13 |

Shared: the report, the final demonstration, and a "second reader" rule — every member reviews one other member's SQL before its gate is signed off.

---

## 17. Essential and optional features

| Essential (the project is incomplete without it) | Optional (only after G8) |
|---|---|
| 14 tables, keys, constraints; double-entry trigger; derived balances | Account status endpoint, alert triage endpoint, `/health` |
| Deposit, transfer, reversal procedures; limits; currency check | A Python `asyncio`/`pytest` concurrency suite (the proposal mentions it; `pgbench` already covers the experiments, and one `asyncio` script is in Appendix B) |
| Row locking in fixed order; idempotency; `C1`–`C9` | A fraud rule for rings (cycle detection) |
| Fraud scan (two rules) with evidence | Balance snapshots; archiving old partitions; automatic partition creation |
| Audit chain with both verifiers; immutability; roles | Using `kyc_status`/`risk_score` in the rules |
| Partitions, two indexes, three `EXPLAIN` experiments; backup demo | Docker Compose; a React front end |
| FastAPI (8 endpoints) and Streamlit (3 tabs) | Real authentication |

---
## 18. Corrections made to v2.0.0 and v3.1 refinements

The v2.0.0 report was audited by **running its own SQL** on PostgreSQL 16.15 and by reading it against the requirements. Items marked *ran* were reproduced by execution; *read* were found by inspection and are fixed in the reference design (the fix is then covered by a test).

### 18.1 Mistakes corrected

| # | v2.0.0 problem | Found by | Correction | Test |
|---|---|---|---|---|
| 1 | Claimed deferred constraint triggers are impossible on partitioned tables and moved the check to `transactions` only | *ran*: the trigger was created on the parent and every partition | Trigger on `journal_entries` (all partitions) **and** on `transactions` | `T01d`, `T04` |
| 2 | Trigger on `transactions` only fires on header insert/update: lines added later were never checked | *read* | Row trigger on `journal_entries` | `T04a`–`T04c` |
| 3 | Idempotency: look up, then insert with `ON CONFLICT DO NOTHING` and carry on. Concurrent requests with one key were **all processed** (no double-spend protection) | *ran*: four parallel calls with one key | Reserve the key first with `INSERT … ON CONFLICT DO NOTHING`; zero rows inserted = replay | `T05`, `C8` |
| 4 | A replay returned nothing; the caller supplied the request hash | *read* | Hash computed by the database; replay returns the stored transaction id; different payload → `IDEMPOTENCY_KEY_REUSED` | `T05a`, `T05c` |
| 5 | Application role could not write the audit table, so every transfer/deposit by it failed with "permission denied" | *ran* | Routines are `SECURITY DEFINER` with pinned `search_path`; the app role has no write privileges at all | `T10h`, `T10a`–`T10c` |
| 6 | Tamper test edited a journal row and expected the chain verifier to fail; it reports "intact" | *ran* | Second verifier compares ledger rows with their audit records; the test set separates the two cases | `T09e`–`T09i` |
| 7 | Hash covered only part of the record; verifier could not name the failure type | *read* | One shared `fn_audit_hash` over every field; verifier reports `LINK_BROKEN`/`HASH_MISMATCH` and the first bad `log_id` | `T09e`, `T09f` |
| 8 | Only journal inserts audited | *read* | Also `transactions` and `accounts` inserts/updates | `T11g`, `T09d` |
| 9 | Reversal: no locks, no authorization, any transaction type, no overdraft check | *read* | Lock original then accounts in order; ADMIN/COMPLIANCE_OFFICER only; deposit/transfer only; refuse overdraft | `T06` |
| 10 | Daily limit mixed reversal debits and used the session's calendar day | *read* | Rolling 24 h over `TRANSFER` debits under the sender's lock | `C7`, `T03m` |
| 11 | No authorization on who may transfer | *read* | Owner, TELLER or ADMIN | `T03h` |
| 12 | `NUMERIC(15,2)` in procedure parameters does not constrain precision in PL/pgSQL | *read* | Explicit "≤ 2 decimals" check | `T03c` |
| 13 | Velocity rule hard-coded its threshold and alerted on every transfer of a burst | *read* | Parameters from `fraud_rules`; one alert per burst via `LAG` | `T08a`, `T08i` |
| 14 | Chain rule produced overlapping alerts and was described as mule/ring detection | *read* | Chain origin check, `DISTINCT ON`, depth cap; explicit "chains only, rings not detected" | `T08e`, `T08f` |
| 15 | Security grants referenced behaviour that did not exist; no real role tests | *read* | Roles tested by connecting as each role | `T10` |
| 16 | Backup called "point-in-time restore" | *read* | Described as a logical backup/restore; PITR out of scope | `T12` |

### 18.2 Overclaims removed or rephrased

"Mathematically eliminates deadlocks" → *no lock-order deadlocks among the project's routines* (Section 5.6). "Serializable consistency without aborts" → `READ COMMITTED` plus row locks. "100% balance integrity" → the database rejects unbalanced postings made by non-privileged users; privileged bypass is stated. "O(log N)" and invented plan numbers ("1,000+ blocks", "< 5 buffers") → measured numbers with caveats (Section 13). "Strict 3NF/BCNF" → table-by-table analysis with one exception (Section 4.5).

### 18.3 Features simplified or removed

Unreachable statuses and types (`PENDING`, `FLAGGED`, `REJECTED`, `WITHDRAWAL`, `FEE`, `DORMANT`, `ESCROW` and similar); optimistic-lock `version_id` and `locked_until` (never used); `uuid-ossp` (`gen_random_uuid()` is built in); redundant columns (`accounts.currency_code`, `normal_balance`, `is_staff`); useless indexes; the Faker/NumPy data generator (SQL `generate_series` instead); the Python tamper-simulation button; the 4-tab dashboard (now 3 tabs); the large "13-track" test plan with invented expectations (replaced by tests that were run). **Table count unchanged: 14.**

### 18.4 Core mechanisms retained

PostgreSQL 16; double-entry with derived balances; atomic deposit/transfer/reversal; row locking in fixed order (`LEAST`/`GREATEST` for the pair); database-enforced idempotency; SQL fraud detection (window functions and recursive CTE); SHA-256 audit chain with verifier; roles and grants; monthly partitioning with indexes and `EXPLAIN` experiments; FastAPI backend and Streamlit dashboard.

### 18.5 Refinements added in v3.1 and v3.2

1. **Windows Native Test & Build Scripts:** Added `build.ps1`, `run_all.ps1`, `tests/07_concurrency.ps1`, and `tests/09_backup_restore.ps1`, plus `%APPDATA%\postgresql\pgpass.conf` instructions in Appendix D so the full suite runs natively in PowerShell without Git Bash or WSL.
2. **Streamlit Version & Viva Controls (`ui/requirements.txt`, `ui/app.py`):** Pinned `streamlit>=1.52` for `width="stretch"` compatibility, included `cust1..cust13` plus staff in the acting-user dropdown, added live account-table refresh via an `st.empty()` placeholder without breaking `st.success` capture, and added an **Account statement & transaction reversal** expander inside the `Transfer` tab.
3. **FastAPI Input Hardening (`api/main.py`):** Typed `tx_id: UUID` in `/api/v1/transfers/{tx_id}/reverse` so invalid UUID strings return HTTP `422` cleanly instead of `500 DB_ERROR`, and moved `import json` to module scope.
4. **Minor SQL Hardening (`02_schema.sql`, `04_routines.sql`, `05_fraud_audit_fns.sql`):** Corrected index comment cross-reference (`section 9.4` → `section 4.6`), wrapped reversal reference codes in `left('REV-' || v_ref, 64)` (a defensive guard for the 64-character column; generated codes are at most 16 characters, so it never changes a result), and applied `e.amount >= r.min_amount` in `VELOCITY_BURST` so `fraud_rules.min_amount` is honoured if configured above `0`.
5. **Windows database creation (v3.2):** `01_roles_db.sql` now creates the database `FROM template0` so that `ENCODING 'UTF8'` works on clusters whose `template1` is not UTF8 (reproduced failure: *new encoding (UTF8) is incompatible with the encoding of the template database (LATIN1)*).
6. **Execution policy (v3.2):** Appendix D tells Windows users to run `Set-ExecutionPolicy -Scope Process Bypass` before the `.ps1` scripts.
7. **Re-execution (v3.2):** with the v3.1 and v3.2 changes in place, the Linux suite was re-run from the report text alone: 118 PASS / 0 FAIL, API 15/15, dashboard 4/4, plus manual checks of the statement/reversal panel and the `422` on an invalid transaction id.

### 18.6 Refinements added in v3.3 (changelog)

Four targeted refinements after an independent review. The schema is unchanged: **exactly 14 logical tables**, no table added or removed.

| # | Refinement | Files changed (Appendices) | Tests |
|---|---|---|---|
| 1 | **Windows setup hardening.** `01_roles_db.sql` now has a preflight (PostgreSQL ≥ 16; the cluster's `template0` must be able to host a UTF8 database — Windows always can, elsewhere the locale must be C/POSIX/UTF-8 — otherwise it stops with a clear message). `CREATE DATABASE … TEMPLATE template0` is kept. New `setup_pgpass.ps1` creates `%APPDATA%\postgresql\pgpass.conf` (directory included) as ASCII with hidden password entry. All PowerShell scripts use `psql -w` (fail instead of waiting for a prompt), check exit codes, check the three logins before the tests, no longer cut a native pipe early (`Select-Object -First` on `pg_restore`), are null-safe, and `run_all.ps1`/`run_all.sh` end with a `SUMMARY` line and a non-zero exit code on failure. `.gitattributes` keeps `.sh`/`.sql` LF. | `sql/01_roles_db.sql`, `build.ps1`, `run_all.ps1`, `run_all.sh`, `setup_pgpass.ps1` (new), `tests/07_concurrency.ps1`, `tests/09_backup_restore.ps1`/`.sh`, Appendix D text | PostgreSQL preflight and exit codes **executed on Linux**; the PowerShell scripts **not executed** (Section 19.2) |
| 2 | **Deposit idempotency.** `sp_deposit_funds` gained `p_idempotency_key`; deposits and transfers share `fn_idempotency_begin` and the `idempotency_keys` table; the fingerprint starts with the operation name; the API requires the `Idempotency-Key` header on deposits; the dashboard shows a deposit key; demo funding uses fixed keys. Section 5.3.1 has the full request-to-database description. | `sql/04_routines.sql`, `06_security.sql`, `08_demo_funds.sql`, `tests/00_helpers.sql`, `02_money.sql`, `07_concurrency.*`, `api/main.py`, `api/smoke_test.py`, `ui/app.py`, `ui/ui_test.py` | `T13a`–`T13q`, `C9`, `A16`–`A19`, `A21`, `A22`, `U5` |
| 3 | **Reversed transfers leave fraud detection.** `v_transfer_edges` requires `status = 'POSTED'`; historical alerts are kept and never edited (Section 7.1); the alerts endpoint exposes the alert transaction's current status. | `sql/04_routines.sql`, `tests/05_fraud.sql`, `api/main.py` | `T08l`–`T08s`, `A23` |
| 4 | **Truthful replay status.** The stored idempotent response no longer contains a status; the API reads `transactions.status` after the call, so a replay after a reversal returns `REVERSED`. Deposits and transfers answer `{transaction_id, status}` consistently. | `sql/04_routines.sql`, `api/main.py`, `tests/02_money.sql` | `T13p`, `T13q`, `T14a`–`T14c`, `A20` |

Side effects worth knowing. (a) The transfer fingerprint changed (the operation name is now hashed in), which is irrelevant to a system with no stored production keys. (b) `sp_deposit_funds` has a new parameter list, so every caller changed (tests, demo funding, API). (c) The test-suite totals moved from 118 to 147 (137 `T`, 10 `C`); the T12 counts changed accordingly (Section 12.2). (d) The earlier tests were not weakened or removed; `T05`, `T06`, `T08a`–`T08k` and `C1`–`C8` are unchanged and still pass.

---

## 19. Verification status

### 19.1 What was run (reference environment)

PostgreSQL 16.15 (Ubuntu build) with `psql`, `pgbench`, `pg_dump` 16.15 on Linux; Python 3.13.18, FastAPI 0.165.0, asyncpg 0.32.0, uvicorn 0.54.0, Streamlit 1.67.0, requests 2.34.2. Local connections used trust authentication; the three roles were exercised by reconnecting as each (`\c … apex_app_user`).

| Area | Result in the reference run |
|---|---|
| `run_all.sh` from an empty cluster (v3.3) | **`SUMMARY: 147 PASS, 0 FAIL`**, exit code 0 (137 `T` + 10 `C`). Two of the 147 are experiments that pass when the hazard appears (`C2`, `C4a`). Before the v3.3 changes the same suite gave 118/0 |
| Table count | `T01a`: exactly 14 (partitions excluded) |
| Deferred trigger on a partitioned table | `T01d` (26 relations), `T01e`/`T01f` (default partition), `T04` |
| Concurrency | `C1`–`C9` with `pgbench` (8 clients); `C2` ended at −2000.00 after 10 transfers (v3.0 run); `C4a` saw 137, 142 and (v3.3 run) 141 deadlock failures in separate runs; `C9` = one deposit out of 40 concurrent identical requests |
| Audit chain | `T09`, plus `C5` after all concurrent work |
| Backup/restore | `T12` (same cluster) |
| API | 23/23 (`TestClient`, fresh unfunded database; `A1`–`A15` as before, `A16`–`A23` new in v3.3) |
| Dashboard | 5/5 headless (`AppTest`, funded database; `U5` new in v3.3); optional asyncio script 1/1 (re-run in v3.3) |
| Negative controls (v3.3) | With the `status = 'POSTED'` filter removed from the view, `T08m`, `T08n`, `T08o`, `T08p` and `T08q` **fail** (the tests detect the old defect); the PostgreSQL-version and UTF8-locale preflight paths of `01_roles_db.sql` were forced to fail (exit code 3) by editing the condition in a copy |
| `EXPLAIN` experiments | Executed once; numbers quoted in Section 13 |
| Not re-run in v3.3 | `EXPLAIN` experiments and `T12`'s earlier counts: the benchmark scripts are unchanged and unaffected; `T12` itself was re-run (new counts in Section 12.2) |

### 19.2 Not verified (do not claim)

* **The five Windows PowerShell scripts** (`build.ps1`, `run_all.ps1`, `setup_pgpass.ps1`, `tests/07_concurrency.ps1`, `tests/09_backup_restore.ps1`): corrected by static inspection against the Linux scripts, **never executed**. An attempt in v3.3 to run them under a PowerShell binary on Linux was blocked by the environment's safety check, so they were not even parser-checked; a parse error is therefore possible. Required first test on Windows: `Set-ExecutionPolicy -Scope Process Bypass; .\setup_pgpass.ps1; .\run_all.ps1` and a `SUMMARY: 147 PASS, 0 FAIL` line. The `C2 detail` informational line is not reproduced in the PowerShell version.
* Installation and running **on Windows** at all, including the Windows installer's default WIN1252 `template1`/locale: `TEMPLATE template0` and the preflight follow the PostgreSQL rule that UTF8 is allowed with any locale on Windows (from PostgreSQL's documented behaviour and source, not observed here); the `template1` failure was reproduced only on a LATIN1 Linux cluster; `pgpass.conf` handling (ASCII encoding, host/port matching, `\c` non-interactive logins) and `psql -w` behaviour on Windows are untested and the minimum Streamlit version for `width="stretch"` (only 1.67.0 was run).
* PostgreSQL versions other than 16.15; non-trust authentication (`pg_hba.conf` passwords), TLS, a connection pooler such as PgBouncer in transaction mode.
* **Browser rendering** of the dashboard (only Streamlit's headless `AppTest` ran).
* Any throughput or latency target (none is claimed); large data volumes; long-running partition maintenance.
* Restore into a **different** cluster or machine; point-in-time recovery.
* Behaviour of `session_replication_role`-style bypass on other versions (used only to simulate a privileged attacker).
* That the PostgreSQL manual states the constraint-trigger-on-partition behaviour explicitly: the manual documents cloning of row-level `AFTER` triggers to partitions; the constraint-trigger case was **established by execution** (`T01d`). Re-run `T01d` after any upgrade. The advisory-lock documentation page was not consulted; the use of `pg_advisory_xact_lock` is established by test `C5`.
* Deposit idempotency under **API-level** concurrency (only the database-level `C9`, the sequential `A16`–`A22` and the UI double-press `U5` ran); key expiry/clean-up (out of scope); behaviour of an idempotent replay if the original transaction's *account* was frozen or closed in between (the replay returns the stored result without re-checking, by design).
* The team's own implementation does not exist yet: nothing here is a claim about the team's code.

### 19.3 Risks and assumptions

| Risk | Handling |
|---|---|
| Single audit advisory lock limits write concurrency | Documented (Section 1.5); acceptable for the demo |
| Partition creation fails if rows already sit in `DEFAULT` | `T01g`; create partitions ahead of time |
| Demo passwords and the trusted-connection setup are not secure | Change them; localhost only |
| Time pressure on the API/dashboard | Built last; `psql` demonstration is sufficient for the database objectives |
| Members copy reference code without understanding it | "Second reader" rule (Section 16); each member explains their gate in the viva |

---

## 20. Alignment with the submitted proposal; viva preparation

The proposal has been submitted and is not changed. The mechanisms it promises are all kept. A few of its sentences are stronger than what a database can honestly guarantee; the table gives the wording to use in the viva and the report.

| Proposal wording | Accurate statement for the viva | Evidence |
|---|---|---|
| "eliminate transaction deadlocks" | Locks are taken in one global order, so lock-order deadlocks between the project's routines do not occur; PostgreSQL still detects any other deadlock and aborts one transaction | `C3`, `C4a`, `C4b` |
| "serializable consistency without transaction aborts" | `READ COMMITTED` with row locks gives correct results here; invalid requests are rejected (aborted) by design | `C1`, `C7` |
| "guarantee strict ACID" | Atomicity, consistency and isolation per transaction as tested; durability is PostgreSQL's with default settings | `T03k` |
| "meeting 3NF and BCNF" | 13 of 14 tables are in BCNF; `journal_entries` has one documented, constraint-protected dependency | Section 4.5 |
| "unique request hashing and `ON CONFLICT DO NOTHING`" | Implemented for transfers **and deposits**: primary key `(user_id, key)`, SHA-256 request fingerprint (operation name included) computed by the database | `T05`, `T13`, `C8`, `C9` |
| "multi-currency accounts" | The currency comes from the ledger account; transfers must be same-currency; there is no conversion | `T03f`, `T04c` |
| "ensure total debits always equal total credits" | Enforced at COMMIT for non-privileged paths; a superuser can bypass triggers | `T04`, `T09j` |
| "help detect unauthorized modifications" (audit) | Tamper-**evident**; a privileged full rewrite is detectable only with an external head hash | `T09`, `T09j` |
| "money-laundering networks" | Chains of large transfers are detected; rings are not | `T08` |
| "Python asyncio and pytest" for concurrency | `pgbench` is the primary tool; one `asyncio` script is provided; `pytest` wrappers are optional | `C1`–`C8`, `C1-async` |
| "Docker … or PostgreSQL installed locally on Windows" | Local PostgreSQL (with native `.ps1` scripts on Windows) is the documented route; Docker optional | Appendix D |

### Viva questions

1. **Why not store the balance?** A stored balance can be overwritten and has no history; derived balances cannot drift from the journal (`T06a`).
2. **How do you stop an overdraft under concurrency?** The sender's row is locked before the balance is read; the second transfer then sees the first one's lines (`C1` vs `C2`).
3. **Does lock ordering make deadlocks impossible?** No — only lock-order deadlocks among our routines (Section 5.6).
4. **How does idempotency work and what if two requests arrive together?** The key is inserted in the same transaction; the second blocks on the key row and then sees it (`C8`).
5. **What stops an unbalanced ledger?** A deferred constraint trigger at COMMIT, per currency (`T04c`).
6. **Does the trigger work on partitions? What about dates with no partition?** Yes, cloned to all partitions (`T01d`); a `DEFAULT` partition catches the rest (`T01e`).
7. **How does the audit chain avoid forking?** An advisory lock serialises writers (`C5`).
8. **Can the DBA cheat?** Yes — with triggers off and a full re-hash; only an external head hash reveals it (`T09j`).
9. **Why two verifiers?** Chain-only does not notice an edited ledger row (`T09g`).
10. **Why did the reversal get refused?** The receiver had already spent the money (`T06i`).
11. **What does your fraud rule not detect?** Rings, and anything outside bursts and chains (`T08f`).
12. **Why is the daily limit safe?** Same-sender transfers serialise on the sender's row lock (`C7`).
13. **Why do the indexes exist?** Q1/Q3 show 119→3 and 1,338→24 buffers.
14. **How is the app role limited?** No write privileges on ledger tables; routines are `SECURITY DEFINER` (`T10`).
15. **Can a deposit be posted twice if the client retries after a timeout?** No: the deposit needs an `Idempotency-Key`; the database reserves it in the deposit's own transaction, a retry returns the original transaction, a different payload under the same key gives 409, and a refused deposit rolls its key back (`T13`, `C9`).
16. **A replayed transfer was reversed meanwhile — what does the API answer?** The same transaction id with status `REVERSED`, and nothing is posted again (`T14b`, `A20`).
17. **Does a reversed transfer still count as fraud evidence?** No: the fraud view keeps only `POSTED` transfers; alerts already raised stay as history, with the alert's transaction status shown (`T08l`–`T08s`).

---

## 21. Conclusion

ApexLedger remains a database-first banking ledger: money exists only as balanced, immutable journal lines; PostgreSQL itself refuses unbalanced, cross-currency, overdrawing and duplicate postings; row locks taken in a fixed order make concurrent transfers safe among the project's routines; two SQL rules write explainable alerts; a serialised SHA-256 chain with two verifiers makes tampering evident; ordinary roles limit the application; and a thin API and dashboard sit on top. The schema has exactly 14 tables. This report ties every core claim to reproducible tests, provides execution paths for Windows and Linux, and clearly separates what was executed (Linux) from what was not (the Windows PowerShell scripts). What remains for the team is to build it, run the tests on its own machines, measure its own benchmarks, and be able to explain each mechanism.

### Sources

* PostgreSQL 16 documentation, [CREATE TRIGGER](https://www.postgresql.org/docs/16/sql-createtrigger.html): row-level triggers on partitioned tables are cloned to partitions; statement-level triggers are not inherited.
* PostgreSQL 16 documentation, [Table Partitioning](https://www.postgresql.org/docs/16/ddl-partitioning.html): rows matching no partition raise an error unless a default partition exists; primary and unique keys must include the partition key; attaching or creating a partition scans the default partition.
* Everything else in this report was established by executing the code in the appendices on PostgreSQL 16.15 / Linux (Section 19); only the Windows PowerShell scripts are unexecuted.

---

# Appendices — reference design

Run the files from a checkout laid out as below. All SQL files are meant to be run by a superuser connected to the right database; scripts `02`–`08` begin with `SET ROLE apex_owner`, so the objects belong to `apex_owner`.

```
apexledger/
  build.sh   build.ps1   run_all.sh   run_all.ps1   setup_pgpass.ps1   .gitattributes
  sql/    01_roles_db.sql 02_schema.sql 03_triggers.sql 04_routines.sql 05_fraud_audit_fns.sql
          06_security.sql 07_seed.sql 08_demo_funds.sql (optional)
  tests/  00_helpers.sql 01_structure.sql 02_money.sql 03_commit_checks.sql 04_immutability_security.sql
          05_fraud.sql 06_audit.sql 07_concurrency.sh 07_concurrency.ps1
          08_benchmark_load.sql 08_benchmark_queries.sql
          09_backup_restore.sh 09_backup_restore.ps1 concurrency_async.py
  api/    db.py main.py smoke_test.py requirements.txt
  ui/     app.py ui_test.py requirements.txt
```

## Appendix A. Database scripts

**`sql/01_roles_db.sql`**

```sql
-- 01_roles_db.sql  -- run as a superuser, connected to the maintenance database (postgres)
-- Creates the three database roles and an empty apexledger_db owned by apex_owner.
-- The passwords are classroom placeholders: change them for anything real.
SET client_min_messages = warning;

-- ---- preflight: stop early with a clear message instead of half-building -----------------------------------------
SELECT current_setting('server_version_num')::int >= 160000 AS pg16_ok \gset
\if :pg16_ok
\else
  \echo 'ERROR: PostgreSQL 16 or newer is required (the report, pgbench --failures-detailed and all tests are for PostgreSQL 16).'
  DO $$ BEGIN RAISE EXCEPTION 'PostgreSQL 16 or newer is required'; END $$;
\endif
-- A UTF8 database needs a template0 whose locale can host UTF8.  On Windows PostgreSQL allows UTF8 with any locale
-- (e.g. English_United States.1252).  Elsewhere the locale must be C/POSIX or a UTF-8 locale.
SELECT (version() ~* 'windows|mingw|visual c') AS is_win,
       pg_encoding_to_char(encoding) AS t0_enc, datctype AS t0_ctype
  FROM pg_database WHERE datname = 'template0' \gset
SELECT (:'is_win'::boolean OR :'t0_enc' = 'UTF8' OR :'t0_ctype' IN ('C', 'POSIX') OR :'t0_ctype' ~* 'utf-?8') AS utf8_ok \gset
\if :utf8_ok
\else
  \echo 'ERROR: this cluster (template0 encoding' :t0_enc ', locale' :t0_ctype ') cannot host a UTF8 database.'
  \echo '       Create the cluster with: initdb -E UTF8 --locale=C   (or a UTF-8 locale such as en_US.UTF-8) and run again.'
  DO $$ BEGIN RAISE EXCEPTION 'cluster locale/encoding is not compatible with a UTF8 database'; END $$;
\endif

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'apex_owner') THEN
        CREATE ROLE apex_owner    LOGIN PASSWORD 'change_me_owner'   NOSUPERUSER NOCREATEDB NOCREATEROLE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'apex_app_user') THEN
        CREATE ROLE apex_app_user LOGIN PASSWORD 'change_me_app'     NOSUPERUSER NOCREATEDB NOCREATEROLE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'apex_auditor') THEN
        CREATE ROLE apex_auditor  LOGIN PASSWORD 'change_me_auditor' NOSUPERUSER NOCREATEDB NOCREATEROLE;
    END IF;
END $$;

-- the database name defaults to apexledger_db; build.sh/build.ps1 can override it:  psql -v dbname=apexledger_bench -f 01_roles_db.sql
\if :{?dbname}
\else
  \set dbname apexledger_db
\endif
DROP DATABASE IF EXISTS :"dbname";
CREATE DATABASE :"dbname" OWNER apex_owner ENCODING 'UTF8' TEMPLATE template0;   -- template0: required when template1 is not UTF8 (typical Windows WIN1252 installs)
ALTER DATABASE :"dbname" SET timezone TO 'UTC';
REVOKE CONNECT ON DATABASE :"dbname" FROM PUBLIC;
GRANT  CONNECT ON DATABASE :"dbname" TO apex_owner, apex_app_user, apex_auditor;
```

**`sql/02_schema.sql`**

```sql
-- 02_schema.sql  -- run connected to apexledger_db as a superuser (or as apex_owner)
-- Creates EXACTLY 14 logical tables (journal_entries has monthly partitions, which are
-- physical pieces of ONE logical table).
\set ON_ERROR_STOP on
SET ROLE apex_owner;
SET client_min_messages = warning;

CREATE EXTENSION IF NOT EXISTS pgcrypto;          -- digest() for SHA-256, crypt() for password hashes

-- Functions/procedures created from here on are NOT executable by PUBLIC; 06_security.sql grants EXECUTE explicitly.
ALTER DEFAULT PRIVILEGES FOR ROLE apex_owner REVOKE EXECUTE ON ROUTINES FROM PUBLIC;

-- ===== Subsystem 1: Identity & Access (4 tables) ==========================================
CREATE TABLE users (
    user_id       UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
    email         VARCHAR(255) NOT NULL UNIQUE CHECK (position('@' IN email) > 1),
    password_hash TEXT         NOT NULL,
    is_active     BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE roles (
    role_id     INT         GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    role_name   VARCHAR(30) NOT NULL UNIQUE
                CHECK (role_name IN ('ADMIN','COMPLIANCE_OFFICER','TELLER','AUDITOR','CUSTOMER')),
    description VARCHAR(255) NOT NULL
);

CREATE TABLE user_roles (
    user_id     UUID        NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    role_id     INT         NOT NULL REFERENCES roles(role_id) ON DELETE RESTRICT,
    assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, role_id)
);

CREATE TABLE customers (
    customer_id UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID         NOT NULL UNIQUE REFERENCES users(user_id) ON DELETE RESTRICT,
    national_id VARCHAR(30)  NOT NULL UNIQUE,
    full_name   VARCHAR(150) NOT NULL,
    kyc_status  VARCHAR(12)  NOT NULL DEFAULT 'PENDING'
                CHECK (kyc_status IN ('PENDING','VERIFIED','REJECTED')),
    risk_score  NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (risk_score BETWEEN 0 AND 100),
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- ===== Subsystem 2: Accounts & Ledger (3 tables) ==========================================
CREATE TABLE currencies (
    currency_code CHAR(3)     PRIMARY KEY CHECK (currency_code ~ '^[A-Z]{3}$'),
    currency_name VARCHAR(50) NOT NULL,
    decimal_places SMALLINT   NOT NULL DEFAULT 2 CHECK (decimal_places = 2),   -- all amounts are NUMERIC(15,2)
    is_active     BOOLEAN     NOT NULL DEFAULT TRUE
);

CREATE TABLE ledger_accounts (               -- the bank's chart of accounts (one row per class AND currency)
    ledger_account_id UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
    account_code      VARCHAR(30)  NOT NULL UNIQUE,                 -- convention: 1000-PKR = vault cash, 2000-PKR = customer deposits
    account_name      VARCHAR(100) NOT NULL,
    classification    VARCHAR(10)  NOT NULL
                      CHECK (classification IN ('ASSET','LIABILITY','EQUITY','REVENUE','EXPENSE')),
    currency_code     CHAR(3)      NOT NULL REFERENCES currencies(currency_code),
    is_active         BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE accounts (                      -- customer sub-ledger accounts
    account_id            UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_id           UUID          NOT NULL REFERENCES customers(customer_id) ON DELETE RESTRICT,
    ledger_account_id     UUID          NOT NULL REFERENCES ledger_accounts(ledger_account_id),
    account_number        VARCHAR(34)   NOT NULL UNIQUE,
    account_type          VARCHAR(10)   NOT NULL CHECK (account_type IN ('CHECKING','SAVINGS')),
    status                VARCHAR(10)   NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','FROZEN','CLOSED')),
    single_transfer_limit NUMERIC(15,2) NOT NULL DEFAULT 100000 CHECK (single_transfer_limit > 0),
    daily_transfer_limit  NUMERIC(15,2) NOT NULL DEFAULT 500000 CHECK (daily_transfer_limit >= single_transfer_limit),
    created_at            TIMESTAMPTZ   NOT NULL DEFAULT now(),
    UNIQUE (account_id, ledger_account_id)    -- target of journal_entries' composite foreign key
);

-- ===== Subsystem 3: Transaction engine (4 tables) =========================================
CREATE TABLE transactions (
    transaction_id  UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
    reference_code  VARCHAR(64)  NOT NULL UNIQUE,
    transaction_type VARCHAR(10) NOT NULL CHECK (transaction_type IN ('DEPOSIT','TRANSFER','REVERSAL')),
    status          VARCHAR(10)  NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED','REVERSED')),
    description     VARCHAR(255) NOT NULL DEFAULT '',
    created_by      UUID         NOT NULL REFERENCES users(user_id),
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE journal_entries (               -- LOGICAL table #9: partitioned by month on created_at
    entry_id          BIGINT        GENERATED ALWAYS AS IDENTITY,
    transaction_id    UUID          NOT NULL REFERENCES transactions(transaction_id) ON DELETE RESTRICT,
    ledger_account_id UUID          NOT NULL REFERENCES ledger_accounts(ledger_account_id),
    account_id        UUID,                  -- NULL for lines that touch only the bank's own ledger (e.g. vault cash)
    entry_type        VARCHAR(6)    NOT NULL CHECK (entry_type IN ('DEBIT','CREDIT')),
    amount            NUMERIC(15,2) NOT NULL CHECK (amount > 0),
    created_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),
    PRIMARY KEY (entry_id, created_at),      -- a PK on a partitioned table must contain the partition key
    -- when account_id is present, its ledger account must be the account's own ledger account (MATCH SIMPLE skips NULL)
    FOREIGN KEY (account_id, ledger_account_id) REFERENCES accounts (account_id, ledger_account_id)
) PARTITION BY RANGE (created_at);

CREATE TABLE journal_entries_default PARTITION OF journal_entries DEFAULT;

CREATE FUNCTION fn_create_journal_partition(p_month DATE) RETURNS TEXT
LANGUAGE plpgsql AS $$
DECLARE
    v_start TIMESTAMPTZ := date_trunc('month', p_month::timestamp) AT TIME ZONE 'UTC';
    v_end   TIMESTAMPTZ := (date_trunc('month', p_month::timestamp) + interval '1 month') AT TIME ZONE 'UTC';
    v_name  TEXT := 'journal_entries_' || to_char(p_month, 'YYYY_MM');
BEGIN
    IF to_regclass(v_name) IS NULL THEN
        EXECUTE format('CREATE TABLE %I PARTITION OF journal_entries FOR VALUES FROM (%L) TO (%L)',
                       v_name, v_start, v_end);
    END IF;
    RETURN v_name;
END $$;

DO $$                                            -- 2026-01 .. 2027-12 (24 partitions)
DECLARE m DATE;
BEGIN
    FOR m IN SELECT g::date FROM generate_series(date '2026-01-01', date '2027-12-01', interval '1 month') g LOOP
        PERFORM fn_create_journal_partition(m);
    END LOOP;
END $$;

CREATE TABLE transaction_reversals (
    reversal_id             BIGINT       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    original_transaction_id UUID         NOT NULL UNIQUE REFERENCES transactions(transaction_id),
    reversal_transaction_id UUID         NOT NULL UNIQUE REFERENCES transactions(transaction_id),
    reason                  VARCHAR(255) NOT NULL,
    authorized_by           UUID         NOT NULL REFERENCES users(user_id),
    reversed_at             TIMESTAMPTZ  NOT NULL DEFAULT now(),
    CHECK (original_transaction_id <> reversal_transaction_id)
);

CREATE TABLE idempotency_keys (
    user_id         UUID         NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    idempotency_key VARCHAR(128) NOT NULL CHECK (length(idempotency_key) >= 8),
    request_hash    CHAR(64)     NOT NULL,          -- SHA-256 of the request payload, computed INSIDE the database
    response_status INT          NOT NULL,
    response_body   JSONB        NOT NULL,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, idempotency_key)
);

-- ===== Subsystem 4: Fraud detection (2 tables) ============================================
CREATE TABLE fraud_rules (
    rule_id        INT           GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    rule_code      VARCHAR(30)   NOT NULL UNIQUE,
    rule_name      VARCHAR(100)  NOT NULL,
    min_count      INT           NOT NULL CHECK (min_count >= 2),        -- velocity: transfers in window; chain: hops
    min_amount     NUMERIC(15,2) NOT NULL DEFAULT 0 CHECK (min_amount >= 0),
    window_seconds INT           NOT NULL CHECK (window_seconds > 0),
    severity       VARCHAR(8)    NOT NULL CHECK (severity IN ('LOW','MEDIUM','HIGH')),
    is_enabled     BOOLEAN       NOT NULL DEFAULT TRUE
);

CREATE TABLE fraud_alerts (
    alert_id       BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    rule_id        INT         NOT NULL REFERENCES fraud_rules(rule_id),
    account_id     UUID        NOT NULL REFERENCES accounts(account_id),
    transaction_id UUID        NOT NULL REFERENCES transactions(transaction_id),
    alert_status   VARCHAR(10) NOT NULL DEFAULT 'OPEN' CHECK (alert_status IN ('OPEN','DISMISSED','CONFIRMED')),
    evidence_data  JSONB       NOT NULL,
    detected_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (rule_id, account_id, transaction_id)       -- the scan cannot create the same alert twice
);

-- ===== Subsystem 5: Audit trail (1 table) =================================================
CREATE TABLE ledger_audit_log (
    log_id        BIGSERIAL    PRIMARY KEY,
    entity_name   VARCHAR(30)  NOT NULL,
    record_id     TEXT         NOT NULL,            -- primary-key value of the audited row, as text
    action_type   VARCHAR(6)   NOT NULL CHECK (action_type IN ('INSERT','UPDATE','DELETE')),
    previous_state JSONB,
    new_state     JSONB,
    executed_by   TEXT         NOT NULL,            -- session_user: the login that connected
    recorded_at   TIMESTAMPTZ  NOT NULL,
    previous_hash CHAR(64)     NOT NULL,
    current_hash  CHAR(64)     NOT NULL
);

-- ===== Indexes (each one is justified in the report, section 4.6) =========================
CREATE INDEX idx_journal_account_created ON journal_entries (account_id, created_at DESC) INCLUDE (entry_type, amount);
CREATE INDEX idx_journal_transaction     ON journal_entries (transaction_id);
CREATE INDEX idx_audit_entity_record     ON ledger_audit_log (entity_name, record_id);
```

**`sql/03_triggers.sql`**

```sql
-- 03_triggers.sql  -- double-entry check, audit hash chain, immutability, transaction state guard
\set ON_ERROR_STOP on
SET ROLE apex_owner;
SET client_min_messages = warning;

-- ---------------------------------------------------------------------------------------
-- A. Double-entry invariant, checked at COMMIT (DEFERRABLE INITIALLY DEFERRED constraint trigger).
--    Attached to journal_entries (checks every posting) AND to transactions (catches a
--    header that has no lines at all). PostgreSQL 16 clones the row trigger to every partition.
-- ---------------------------------------------------------------------------------------
CREATE FUNCTION fn_verify_transaction_balance() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    v_lines INT;
    v_bad   INT;
BEGIN
    SELECT count(*) INTO v_lines FROM journal_entries WHERE transaction_id = NEW.transaction_id;
    IF v_lines < 2 THEN
        RAISE EXCEPTION 'LEDGER_IMBALANCE: transaction % has % journal line(s); at least 2 are required',
                        NEW.transaction_id, v_lines;
    END IF;
    -- debits must equal credits separately for EACH currency (currency comes from the ledger account)
    SELECT count(*) INTO v_bad FROM (
        SELECT la.currency_code
        FROM journal_entries je JOIN ledger_accounts la USING (ledger_account_id)
        WHERE je.transaction_id = NEW.transaction_id
        GROUP BY la.currency_code
        HAVING sum(CASE je.entry_type WHEN 'DEBIT' THEN je.amount ELSE -je.amount END) <> 0
    ) x;
    IF v_bad > 0 THEN
        RAISE EXCEPTION 'LEDGER_IMBALANCE: debits <> credits in transaction % (% currency group(s) unbalanced)',
                        NEW.transaction_id, v_bad;
    END IF;
    RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER trg_balance_on_journal
    AFTER INSERT ON journal_entries
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fn_verify_transaction_balance();

CREATE CONSTRAINT TRIGGER trg_balance_on_transaction
    AFTER INSERT ON transactions
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fn_verify_transaction_balance();

-- ---------------------------------------------------------------------------------------
-- B. Audit hash chain
--    One canonical function builds the hash for BOTH the trigger and the verifier.
-- ---------------------------------------------------------------------------------------
CREATE FUNCTION fn_audit_genesis() RETURNS CHAR(64) LANGUAGE sql IMMUTABLE AS
$$ SELECT repeat('0', 64)::char(64) $$;

CREATE FUNCTION fn_audit_hash(
    p_log_id BIGINT, p_entity TEXT, p_record_id TEXT, p_action TEXT,
    p_previous_state JSONB, p_new_state JSONB, p_executed_by TEXT,
    p_recorded_at TIMESTAMPTZ, p_previous_hash TEXT)
RETURNS CHAR(64) LANGUAGE sql IMMUTABLE AS $$
    SELECT encode(digest(
        concat_ws('|',
            p_log_id::text, p_entity, p_record_id, p_action,
            coalesce(p_previous_state::text, '-'), coalesce(p_new_state::text, '-'),
            p_executed_by,
            to_char(p_recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
            p_previous_hash),
        'sha256'), 'hex')::char(64)
$$;

-- TG_ARGV[0] = entity name, TG_ARGV[1] = name of the primary-key column holding the record id.
-- (Triggers on partitions report the partition's name in TG_TABLE_NAME, so the name is passed explicitly.)
CREATE FUNCTION fn_audit_row() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_prev   CHAR(64);
    v_id     BIGINT;
    v_now    TIMESTAMPTZ := clock_timestamp();
    v_old    JSONB := CASE WHEN TG_OP IN ('UPDATE','DELETE') THEN to_jsonb(OLD) END;
    v_new    JSONB := CASE WHEN TG_OP IN ('INSERT','UPDATE') THEN to_jsonb(NEW) END;
    v_rec    TEXT  := coalesce(v_new, v_old) ->> TG_ARGV[1];
BEGIN
    PERFORM pg_advisory_xact_lock(827364);      -- one writer at a time: the chain cannot fork
    SELECT current_hash INTO v_prev FROM ledger_audit_log ORDER BY log_id DESC LIMIT 1;
    v_prev := coalesce(v_prev, fn_audit_genesis());
    v_id   := nextval(pg_get_serial_sequence('ledger_audit_log', 'log_id'));
    INSERT INTO ledger_audit_log
        (log_id, entity_name, record_id, action_type, previous_state, new_state,
         executed_by, recorded_at, previous_hash, current_hash)
    VALUES
        (v_id, TG_ARGV[0], v_rec, TG_OP, v_old, v_new, session_user, v_now, v_prev,
         fn_audit_hash(v_id, TG_ARGV[0], v_rec, TG_OP, v_old, v_new, session_user::text, v_now, v_prev));
    RETURN NULL;
END $$;

CREATE TRIGGER trg_audit_journal      AFTER INSERT                 ON journal_entries
    FOR EACH ROW EXECUTE FUNCTION fn_audit_row('journal_entries', 'entry_id');
CREATE TRIGGER trg_audit_transactions AFTER INSERT OR UPDATE       ON transactions
    FOR EACH ROW EXECUTE FUNCTION fn_audit_row('transactions', 'transaction_id');
CREATE TRIGGER trg_audit_accounts     AFTER INSERT OR UPDATE       ON accounts
    FOR EACH ROW EXECUTE FUNCTION fn_audit_row('accounts', 'account_id');

-- ---------------------------------------------------------------------------------------
-- C. Immutability: posted ledger lines and audit records can never be changed or deleted.
-- ---------------------------------------------------------------------------------------
CREATE FUNCTION fn_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'IMMUTABLE_TABLE: % on % is not allowed; post a compensating transaction instead', TG_OP, TG_ARGV[0]
        USING ERRCODE = 'P0001';
END $$;

CREATE TRIGGER trg_journal_immutable BEFORE UPDATE OR DELETE ON journal_entries
    FOR EACH ROW EXECUTE FUNCTION fn_block_mutation('journal_entries');
CREATE TRIGGER trg_audit_immutable   BEFORE UPDATE OR DELETE ON ledger_audit_log
    FOR EACH ROW EXECUTE FUNCTION fn_block_mutation('ledger_audit_log');
-- statement-level triggers are NOT cloned to partitions: this guards TRUNCATE on the parent only
CREATE TRIGGER trg_journal_no_truncate BEFORE TRUNCATE ON journal_entries
    FOR EACH STATEMENT EXECUTE FUNCTION fn_block_mutation('journal_entries');
CREATE TRIGGER trg_audit_no_truncate   BEFORE TRUNCATE ON ledger_audit_log
    FOR EACH STATEMENT EXECUTE FUNCTION fn_block_mutation('ledger_audit_log');

-- transactions: DELETE never; UPDATE only to move POSTED -> REVERSED (nothing else may change)
CREATE FUNCTION fn_guard_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'IMMUTABLE_TABLE: DELETE on transactions is not allowed';
    END IF;
    IF OLD.status = 'POSTED' AND NEW.status = 'REVERSED'
       AND OLD.transaction_type IN ('DEPOSIT','TRANSFER')
       AND (NEW.transaction_id, NEW.reference_code, NEW.transaction_type, NEW.description, NEW.created_by, NEW.created_at)
         = (OLD.transaction_id, OLD.reference_code, OLD.transaction_type, OLD.description, OLD.created_by, OLD.created_at)
    THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'IMMUTABLE_TABLE: transactions may only change from POSTED to REVERSED (got % -> %)', OLD.status, NEW.status;
END $$;

CREATE TRIGGER trg_guard_transaction BEFORE UPDATE OR DELETE ON transactions
    FOR EACH ROW EXECUTE FUNCTION fn_guard_transaction();
```

**`sql/04_routines.sql`**

```sql
-- 04_routines.sql  -- helpers, views and the three money procedures (+ account status change)
-- All procedures are SECURITY DEFINER: the application role never needs INSERT/UPDATE on ledger tables.
-- Error convention: every business error is RAISE EXCEPTION 'CODE: text' (SQLSTATE P0001); the API maps CODE to HTTP.
\set ON_ERROR_STOP on
SET ROLE apex_owner;
SET client_min_messages = warning;

CREATE FUNCTION fn_has_role(p_user_id UUID, p_role TEXT) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT EXISTS (SELECT 1 FROM user_roles ur JOIN roles r USING (role_id)
                   JOIN users u ON u.user_id = ur.user_id
                   WHERE ur.user_id = p_user_id AND r.role_name = p_role AND u.is_active)
$$;

-- balance = SUM(CREDIT) - SUM(DEBIT): a customer account is a LIABILITY of the bank
CREATE FUNCTION fn_account_balance(p_account_id UUID) RETURNS NUMERIC
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT coalesce(sum(CASE entry_type WHEN 'CREDIT' THEN amount ELSE -amount END), 0)::numeric(15,2)
    FROM journal_entries WHERE account_id = p_account_id
$$;

CREATE VIEW v_account_balances AS
SELECT a.account_id, a.account_number, a.customer_id, c.full_name, la.currency_code, a.status,
       a.single_transfer_limit, a.daily_transfer_limit,
       coalesce(b.balance, 0)::numeric(15,2) AS balance
FROM accounts a
JOIN customers c        ON c.customer_id = a.customer_id
JOIN ledger_accounts la ON la.ledger_account_id = a.ledger_account_id
LEFT JOIN (SELECT account_id, sum(CASE entry_type WHEN 'CREDIT' THEN amount ELSE -amount END) AS balance
           FROM journal_entries WHERE account_id IS NOT NULL GROUP BY account_id) b ON b.account_id = a.account_id;

-- one row per customer-to-customer transfer that is STILL IN FORCE: money moved from_account -> to_account
-- (the only input of both fraud rules).  A transfer that was later REVERSED is not an active edge any more.
CREATE VIEW v_transfer_edges AS
SELECT t.transaction_id, t.created_at, d.account_id AS from_account, c.account_id AS to_account, d.amount
FROM transactions t
JOIN journal_entries d ON d.transaction_id = t.transaction_id AND d.entry_type = 'DEBIT'  AND d.account_id IS NOT NULL
JOIN journal_entries c ON c.transaction_id = t.transaction_id AND c.entry_type = 'CREDIT' AND c.account_id IS NOT NULL
WHERE t.transaction_type = 'TRANSFER' AND t.status = 'POSTED';

-- ---------------------------------------------------------------------------------------
-- IDEMPOTENCY helper, shared by sp_deposit_funds and sp_execute_transfer (same table, same semantics).
--   Reserves (user_id, key) INSIDE THE CALLER'S TRANSACTION.  A concurrent request with the same key blocks on the
--   primary-key index until the first one commits or rolls back (a rolled-back request leaves no reservation).
--   Returns NULL      -> the key is new and now reserved: the caller must post the money movement;
--   returns a tx id   -> exact replay (same user, key and request fingerprint): the caller returns it and posts NOTHING;
--   raises IDEMPOTENCY_KEY_REUSED when the key exists with a different fingerprint (other payload or other operation).
--   The stored body keeps only the transaction id and amount: the CURRENT status is always read from transactions.
-- ---------------------------------------------------------------------------------------
CREATE FUNCTION fn_idempotency_begin(p_user_id UUID, p_key VARCHAR, p_hash CHAR(64), p_tx UUID, p_amount NUMERIC, p_http INT)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_rows INT; v_old_hash CHAR(64); v_old_body JSONB;
BEGIN
    INSERT INTO idempotency_keys (user_id, idempotency_key, request_hash, response_status, response_body)
    VALUES (p_user_id, p_key, p_hash, p_http,
            jsonb_build_object('transaction_id', p_tx, 'amount', p_amount::numeric(15,2)))
    ON CONFLICT (user_id, idempotency_key) DO NOTHING;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 1 THEN RETURN NULL; END IF;
    SELECT request_hash, response_body INTO v_old_hash, v_old_body
    FROM idempotency_keys WHERE user_id = p_user_id AND idempotency_key = p_key;
    IF v_old_hash <> p_hash THEN
        RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this key was already used with a different request';
    END IF;
    RETURN (v_old_body ->> 'transaction_id')::uuid;
END $$;

-- ---------------------------------------------------------------------------------------
-- DEPOSIT   (TELLER or ADMIN)      DEBIT vault cash 1000-<ccy>  /  CREDIT customer account
--   The Idempotency-Key is mandatory; the key is scoped to the acting user (p_user_id), exactly like transfers.
--   Lock order: idempotency row -> account row.
-- ---------------------------------------------------------------------------------------
CREATE PROCEDURE sp_deposit_funds(
    p_account_id      UUID,
    p_amount          NUMERIC,
    p_user_id         UUID,
    p_idempotency_key VARCHAR,
    p_description     VARCHAR DEFAULT 'Cash deposit',
    INOUT p_transaction_id UUID DEFAULT NULL)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_status TEXT; v_ledger UUID; v_ccy CHAR(3); v_cash UUID; v_hash CHAR(64); v_old UUID;
    v_tx UUID := gen_random_uuid();
BEGIN
    IF p_amount IS NULL OR p_amount <= 0 OR p_amount <> round(p_amount, 2) OR p_amount >= 10000000000000 THEN
        RAISE EXCEPTION 'INVALID_AMOUNT: amount must be positive with at most 2 decimals';
    END IF;
    IF p_idempotency_key IS NULL OR length(p_idempotency_key) < 8 THEN
        RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: a key of at least 8 characters is mandatory';
    END IF;
    IF NOT (fn_has_role(p_user_id, 'TELLER') OR fn_has_role(p_user_id, 'ADMIN')) THEN
        RAISE EXCEPTION 'NOT_AUTHORIZED: deposits require the TELLER or ADMIN role';
    END IF;

    -- idempotency first (global lock order). The fingerprint starts with the operation name, so a deposit can never
    -- be mistaken for a transfer that used the same key text.
    v_hash := encode(digest(concat_ws('|', 'DEPOSIT', p_account_id, p_amount::numeric(15,2), coalesce(p_description, '')), 'sha256'), 'hex');
    v_old := fn_idempotency_begin(p_user_id, p_idempotency_key, v_hash, v_tx, p_amount, 201);
    IF v_old IS NOT NULL THEN p_transaction_id := v_old; RETURN; END IF;       -- replay: post nothing

    SELECT a.status, a.ledger_account_id, la.currency_code INTO v_status, v_ledger, v_ccy
    FROM accounts a JOIN ledger_accounts la USING (ledger_account_id)
    WHERE a.account_id = p_account_id FOR UPDATE OF a;                 -- row lock
    IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND: %', p_account_id; END IF;
    IF v_status <> 'ACTIVE' THEN RAISE EXCEPTION 'ACCOUNT_NOT_ACTIVE: account is %', v_status; END IF;

    SELECT ledger_account_id INTO v_cash FROM ledger_accounts
    WHERE account_code = '1000-' || v_ccy AND is_active;
    IF v_cash IS NULL THEN RAISE EXCEPTION 'CONFIG_ERROR: no vault cash ledger account 1000-%', v_ccy; END IF;

    INSERT INTO transactions (transaction_id, reference_code, transaction_type, description, created_by)
    VALUES (v_tx, 'DEP-' || upper(substr(replace(v_tx::text, '-', ''), 1, 12)), 'DEPOSIT', p_description, p_user_id);
    INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount) VALUES
        (v_tx, v_cash,   NULL,         'DEBIT',  p_amount),
        (v_tx, v_ledger, p_account_id, 'CREDIT', p_amount);
    p_transaction_id := v_tx;
END $$;

-- ---------------------------------------------------------------------------------------
-- TRANSFER  (account owner, TELLER or ADMIN)   DEBIT sender / CREDIT receiver
--   Lock order (global for every routine):  idempotency row -> [original transaction row]
--   -> account rows in ascending account_id -> audit advisory lock (taken by the audit trigger)
-- ---------------------------------------------------------------------------------------
CREATE PROCEDURE sp_execute_transfer(
    p_sender_id       UUID,
    p_receiver_id     UUID,
    p_amount          NUMERIC,
    p_user_id         UUID,
    p_idempotency_key VARCHAR,
    p_description     VARCHAR DEFAULT '',
    INOUT p_transaction_id UUID DEFAULT NULL)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_hash CHAR(64);  v_old UUID;
    v_first UUID := LEAST(p_sender_id, p_receiver_id);
    v_second UUID := GREATEST(p_sender_id, p_receiver_id);
    v_owner UUID;
    s_status TEXT; s_ledger UUID; s_ccy CHAR(3); s_single NUMERIC; s_daily NUMERIC;
    r_status TEXT; r_ledger UUID; r_ccy CHAR(3);
    v_spent NUMERIC; v_tx UUID := gen_random_uuid(); v_now TIMESTAMPTZ := now();
BEGIN
    -- 1. cheap validation (no locks yet)
    IF p_amount IS NULL OR p_amount <= 0 OR p_amount <> round(p_amount, 2) OR p_amount >= 10000000000000 THEN
        RAISE EXCEPTION 'INVALID_AMOUNT: amount must be positive with at most 2 decimals';
    END IF;
    IF p_sender_id = p_receiver_id THEN RAISE EXCEPTION 'SELF_TRANSFER: sender and receiver are the same account'; END IF;
    IF p_idempotency_key IS NULL OR length(p_idempotency_key) < 8 THEN
        RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: a key of at least 8 characters is mandatory';
    END IF;
    SELECT c.user_id INTO v_owner FROM accounts a JOIN customers c USING (customer_id) WHERE a.account_id = p_sender_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND: sender %', p_sender_id; END IF;
    IF NOT EXISTS (SELECT 1 FROM accounts WHERE account_id = p_receiver_id) THEN
        RAISE EXCEPTION 'ACCOUNT_NOT_FOUND: receiver %', p_receiver_id;
    END IF;
    IF p_user_id IS DISTINCT FROM v_owner AND NOT (fn_has_role(p_user_id, 'TELLER') OR fn_has_role(p_user_id, 'ADMIN')) THEN
        RAISE EXCEPTION 'NOT_AUTHORIZED: only the account owner, a TELLER or an ADMIN may transfer from this account';
    END IF;

    -- 2. idempotency: reserve the key IN THIS TRANSACTION (fn_idempotency_begin).  A concurrent request with the same
    --    key blocks here until we commit or roll back, then sees our row.
    v_hash := encode(digest(concat_ws('|', 'TRANSFER', p_sender_id, p_receiver_id, p_amount::numeric(15,2), coalesce(p_description, '')), 'sha256'), 'hex');
    v_old := fn_idempotency_begin(p_user_id, p_idempotency_key, v_hash, v_tx, p_amount, 200);
    IF v_old IS NOT NULL THEN p_transaction_id := v_old; RETURN; END IF;      -- same payload: return the stored result, post nothing

    -- 3. lock both accounts, smaller id first (consistent order -> no lock-order cycle among these routines)
    PERFORM 1 FROM accounts WHERE account_id = v_first  FOR UPDATE;
    PERFORM 1 FROM accounts WHERE account_id = v_second FOR UPDATE;

    -- 4. checks that must see the locked, current state
    SELECT a.status, a.ledger_account_id, la.currency_code, a.single_transfer_limit, a.daily_transfer_limit
      INTO s_status, s_ledger, s_ccy, s_single, s_daily
      FROM accounts a JOIN ledger_accounts la USING (ledger_account_id) WHERE a.account_id = p_sender_id;
    SELECT a.status, a.ledger_account_id, la.currency_code INTO r_status, r_ledger, r_ccy
      FROM accounts a JOIN ledger_accounts la USING (ledger_account_id) WHERE a.account_id = p_receiver_id;
    IF s_status <> 'ACTIVE' THEN RAISE EXCEPTION 'ACCOUNT_NOT_ACTIVE: sender account is %', s_status; END IF;
    IF r_status <> 'ACTIVE' THEN RAISE EXCEPTION 'ACCOUNT_NOT_ACTIVE: receiver account is %', r_status; END IF;
    IF s_ccy <> r_ccy THEN RAISE EXCEPTION 'CURRENCY_MISMATCH: % -> % (no currency conversion in scope)', s_ccy, r_ccy; END IF;
    IF p_amount > s_single THEN RAISE EXCEPTION 'LIMIT_EXCEEDED: single-transfer limit is %', s_single; END IF;

    SELECT coalesce(sum(je.amount), 0) INTO v_spent
      FROM journal_entries je JOIN transactions t USING (transaction_id)
     WHERE je.account_id = p_sender_id AND je.entry_type = 'DEBIT' AND t.transaction_type = 'TRANSFER'
       AND je.created_at > v_now - interval '24 hours';
    IF v_spent + p_amount > s_daily THEN
        RAISE EXCEPTION 'LIMIT_EXCEEDED: daily limit % (already sent % in the last 24 hours)', s_daily, v_spent;
    END IF;
    IF fn_account_balance(p_sender_id) < p_amount THEN
        RAISE EXCEPTION 'INSUFFICIENT_FUNDS: balance is %, requested %', fn_account_balance(p_sender_id), p_amount;
    END IF;

    -- 5. post: one header, two balanced lines
    INSERT INTO transactions (transaction_id, reference_code, transaction_type, description, created_by)
    VALUES (v_tx, 'TRF-' || upper(substr(replace(v_tx::text, '-', ''), 1, 12)), 'TRANSFER', coalesce(p_description, ''), p_user_id);
    INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount) VALUES
        (v_tx, s_ledger, p_sender_id,   'DEBIT',  p_amount),
        (v_tx, r_ledger, p_receiver_id, 'CREDIT', p_amount);
    p_transaction_id := v_tx;
END $$;

-- ---------------------------------------------------------------------------------------
-- REVERSAL  (ADMIN or COMPLIANCE_OFFICER): a NEW transaction with mirrored lines; nothing is edited
-- ---------------------------------------------------------------------------------------
CREATE PROCEDURE sp_reverse_transaction(
    p_original_transaction_id UUID,
    p_reason        VARCHAR,
    p_authorized_by UUID,
    INOUT p_reversal_transaction_id UUID DEFAULT NULL)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_status TEXT; v_type TEXT; v_ref TEXT; v_rev UUID := gen_random_uuid(); r RECORD;
BEGIN
    IF NOT (fn_has_role(p_authorized_by, 'ADMIN') OR fn_has_role(p_authorized_by, 'COMPLIANCE_OFFICER')) THEN
        RAISE EXCEPTION 'NOT_AUTHORIZED: reversals require the ADMIN or COMPLIANCE_OFFICER role';
    END IF;
    IF p_reason IS NULL OR length(trim(p_reason)) = 0 THEN RAISE EXCEPTION 'INVALID_AMOUNT: a reason is required'; END IF;

    SELECT status, transaction_type, reference_code INTO v_status, v_type, v_ref
    FROM transactions WHERE transaction_id = p_original_transaction_id FOR UPDATE;   -- serialises concurrent reversals
    IF NOT FOUND THEN RAISE EXCEPTION 'TRANSACTION_NOT_FOUND: %', p_original_transaction_id; END IF;
    IF v_status <> 'POSTED' OR v_type NOT IN ('DEPOSIT','TRANSFER') THEN
        RAISE EXCEPTION 'NOT_REVERSIBLE: only a POSTED deposit or transfer can be reversed (this one is % %)', v_status, v_type;
    END IF;

    FOR r IN SELECT DISTINCT account_id FROM journal_entries
             WHERE transaction_id = p_original_transaction_id AND account_id IS NOT NULL ORDER BY account_id LOOP
        PERFORM 1 FROM accounts WHERE account_id = r.account_id FOR UPDATE;          -- ascending order
    END LOOP;

    INSERT INTO transactions (transaction_id, reference_code, transaction_type, description, created_by)
    VALUES (v_rev, left('REV-' || v_ref, 64), 'REVERSAL', left('Reversal: ' || p_reason, 255), p_authorized_by);
    INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount)
    SELECT v_rev, ledger_account_id, account_id,
           CASE entry_type WHEN 'DEBIT' THEN 'CREDIT' ELSE 'DEBIT' END, amount
    FROM journal_entries WHERE transaction_id = p_original_transaction_id;
    INSERT INTO transaction_reversals (original_transaction_id, reversal_transaction_id, reason, authorized_by)
    VALUES (p_original_transaction_id, v_rev, p_reason, p_authorized_by);
    UPDATE transactions SET status = 'REVERSED' WHERE transaction_id = p_original_transaction_id;

    -- a reversal must never leave a customer account negative (e.g. the receiver already spent the money)
    IF EXISTS (SELECT 1 FROM journal_entries je
               WHERE je.transaction_id = v_rev AND je.account_id IS NOT NULL
                 AND fn_account_balance(je.account_id) < 0) THEN
        RAISE EXCEPTION 'REVERSAL_WOULD_OVERDRAW: the reversal would make a customer balance negative';
    END IF;
    p_reversal_transaction_id := v_rev;
END $$;

-- ---------------------------------------------------------------------------------------
-- ACCOUNT STATUS  (TELLER, ADMIN or COMPLIANCE_OFFICER):  ACTIVE <-> FROZEN,  ACTIVE/FROZEN -> CLOSED (zero balance)
-- ---------------------------------------------------------------------------------------
CREATE PROCEDURE sp_set_account_status(p_account_id UUID, p_new_status VARCHAR, p_user_id UUID)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_old TEXT;
BEGIN
    IF NOT (fn_has_role(p_user_id, 'TELLER') OR fn_has_role(p_user_id, 'ADMIN') OR fn_has_role(p_user_id, 'COMPLIANCE_OFFICER')) THEN
        RAISE EXCEPTION 'NOT_AUTHORIZED: status changes require TELLER, ADMIN or COMPLIANCE_OFFICER';
    END IF;
    SELECT status INTO v_old FROM accounts WHERE account_id = p_account_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND: %', p_account_id; END IF;
    IF p_new_status NOT IN ('ACTIVE','FROZEN','CLOSED') OR v_old = 'CLOSED' OR v_old = p_new_status THEN
        RAISE EXCEPTION 'INVALID_STATE_CHANGE: % -> % is not allowed', v_old, p_new_status;
    END IF;
    IF p_new_status = 'CLOSED' AND fn_account_balance(p_account_id) <> 0 THEN
        RAISE EXCEPTION 'INVALID_STATE_CHANGE: an account can only be closed with a zero balance';
    END IF;
    UPDATE accounts SET status = p_new_status WHERE account_id = p_account_id;
END $$;
```

**`sql/05_fraud_audit_fns.sql`**

```sql
-- 05_fraud_audit_fns.sql  -- the fraud scan and the two audit verifiers
\set ON_ERROR_STOP on
SET ROLE apex_owner;
SET client_min_messages = warning;

-- ---------------------------------------------------------------------------------------
-- Fraud scan: runs both rules, writes explainable alerts, never duplicates one.
--   VELOCITY_BURST : window functions (COUNT/SUM ... OVER (PARTITION BY sender ORDER BY time RANGE ...))
--   LAYERING_CHAIN : WITH RECURSIVE over v_transfer_edges (A -> B -> C -> D ...), cycle-safe, depth-limited
-- ---------------------------------------------------------------------------------------
CREATE FUNCTION fn_scan_fraud_rules() RETURNS TABLE (rule_code VARCHAR, alerts_recorded INT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r fraud_rules; n INT;
BEGIN
    -- rule 1 ---------------------------------------------------------------------------
    SELECT * INTO r FROM fraud_rules fr WHERE fr.rule_code = 'VELOCITY_BURST' AND fr.is_enabled;
    IF FOUND THEN
        WITH w AS (
            SELECT e.transaction_id, e.from_account, e.created_at,
                   count(*)       OVER win AS n_in_window,
                   sum(e.amount)  OVER win AS total_in_window,
                   min(e.created_at) OVER win AS window_start
            FROM v_transfer_edges e
            WHERE e.amount >= r.min_amount
            WINDOW win AS (PARTITION BY e.from_account ORDER BY e.created_at
                           RANGE BETWEEN make_interval(secs => r.window_seconds) PRECEDING AND CURRENT ROW)
        ), flagged AS (          -- alert once per burst: at the row where the count first reaches the threshold
            SELECT w.*, lag(w.n_in_window) OVER (PARTITION BY w.from_account ORDER BY w.created_at) AS prev_n
            FROM w
        ), ins AS (
            INSERT INTO fraud_alerts (rule_id, account_id, transaction_id, evidence_data)
            SELECT r.rule_id, f.from_account, f.transaction_id,
                   jsonb_build_object('rule', r.rule_code, 'transfers_in_window', f.n_in_window,
                                      'total_amount', f.total_in_window, 'window_seconds', r.window_seconds,
                                      'threshold', r.min_count, 'window_start', f.window_start, 'window_end', f.created_at)
            FROM flagged f
            WHERE f.n_in_window >= r.min_count AND coalesce(f.prev_n, 0) < r.min_count
            ON CONFLICT (rule_id, account_id, transaction_id) DO NOTHING
            RETURNING 1
        ) SELECT count(*) INTO n FROM ins;
        rule_code := r.rule_code; alerts_recorded := n; RETURN NEXT;
    END IF;

    -- rule 2 ---------------------------------------------------------------------------
    SELECT * INTO r FROM fraud_rules fr WHERE fr.rule_code = 'LAYERING_CHAIN' AND fr.is_enabled;
    IF FOUND THEN
        WITH RECURSIVE chain AS (
            -- anchor: a large transfer whose sender did NOT just receive a large transfer (= start of a chain)
            SELECT e.from_account AS origin, e.to_account AS tip, e.created_at AS started_at, e.created_at AS last_at,
                   e.transaction_id AS first_tx, 1 AS hops,
                   ARRAY[e.from_account, e.to_account] AS path, ARRAY[e.transaction_id] AS txs
            FROM v_transfer_edges e
            WHERE e.amount >= r.min_amount
              AND NOT EXISTS (SELECT 1 FROM v_transfer_edges p
                              WHERE p.to_account = e.from_account AND p.amount >= r.min_amount
                                AND p.created_at < e.created_at
                                AND p.created_at >= e.created_at - make_interval(secs => r.window_seconds))
            UNION ALL
            -- step: the money is passed on by the receiver, later, inside the window; never revisit an account
            SELECT c.origin, e.to_account, c.started_at, e.created_at, c.first_tx, c.hops + 1,
                   c.path || e.to_account, c.txs || e.transaction_id
            FROM chain c
            JOIN v_transfer_edges e ON e.from_account = c.tip
                 AND e.created_at > c.last_at
                 AND e.created_at <= c.started_at + make_interval(secs => r.window_seconds)
                 AND e.amount >= r.min_amount
            WHERE NOT (e.to_account = ANY (c.path)) AND c.hops < 5
        ), best AS (            -- the longest chain found for each starting transfer
            SELECT DISTINCT ON (first_tx) * FROM chain WHERE hops >= r.min_count ORDER BY first_tx, hops DESC
        ), ins AS (
            INSERT INTO fraud_alerts (rule_id, account_id, transaction_id, evidence_data)
            SELECT r.rule_id, b.origin, b.first_tx,
                   jsonb_build_object('rule', r.rule_code, 'hops', b.hops,
                                      'account_path', (SELECT jsonb_agg(a.account_number ORDER BY u.ord)
                                                       FROM unnest(b.path) WITH ORDINALITY u(id, ord) JOIN accounts a ON a.account_id = u.id),
                                      'transaction_ids', to_jsonb(b.txs), 'min_amount', r.min_amount,
                                      'window_seconds', r.window_seconds, 'started_at', b.started_at, 'last_hop_at', b.last_at)
            FROM best b
            ON CONFLICT (rule_id, account_id, transaction_id) DO NOTHING
            RETURNING 1
        ) SELECT count(*) INTO n FROM ins;
        rule_code := r.rule_code; alerts_recorded := n; RETURN NEXT;
    END IF;
END $$;

-- ---------------------------------------------------------------------------------------
-- Verifier 1: is the hash chain itself intact?  Returns the FIRST broken log_id.
-- ---------------------------------------------------------------------------------------
CREATE FUNCTION fn_verify_audit_chain()
RETURNS TABLE (is_valid BOOLEAN, total_records BIGINT, broken_log_id BIGINT, error_message TEXT, head_hash TEXT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_total BIGINT; v_head TEXT; v_bad BIGINT; v_msg TEXT;
BEGIN
    SELECT count(*), (SELECT current_hash FROM ledger_audit_log ORDER BY log_id DESC LIMIT 1)
      INTO v_total, v_head FROM ledger_audit_log;
    SELECT x.log_id,
           CASE WHEN x.previous_hash <> coalesce(x.expected_prev, fn_audit_genesis())
                THEN 'LINK_BROKEN: previous_hash does not equal the preceding record''s current_hash'
                ELSE 'HASH_MISMATCH: stored current_hash does not match the recomputed hash' END
      INTO v_bad, v_msg
    FROM (SELECT l.*, lag(l.current_hash) OVER (ORDER BY l.log_id) AS expected_prev FROM ledger_audit_log l) x
    WHERE x.previous_hash <> coalesce(x.expected_prev, fn_audit_genesis())
       OR x.current_hash <> fn_audit_hash(x.log_id, x.entity_name, x.record_id, x.action_type, x.previous_state,
                                          x.new_state, x.executed_by, x.recorded_at, x.previous_hash)
    ORDER BY x.log_id LIMIT 1;
    RETURN QUERY SELECT v_bad IS NULL, v_total, v_bad,
                        CASE WHEN v_bad IS NULL THEN 'Chain intact' ELSE v_msg END, v_head;
END $$;

-- ---------------------------------------------------------------------------------------
-- Verifier 2: does the ledger still match what the audit log recorded for it?
-- (a changed, deleted or unaudited journal row is invisible to verifier 1 alone)
-- ---------------------------------------------------------------------------------------
CREATE FUNCTION fn_verify_ledger_against_audit()
RETURNS TABLE (entry_id BIGINT, problem TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT je.entry_id, 'NO_AUDIT_RECORD'::text
      FROM journal_entries je
     WHERE NOT EXISTS (SELECT 1 FROM ledger_audit_log l WHERE l.entity_name = 'journal_entries'
                       AND l.record_id = je.entry_id::text AND l.action_type = 'INSERT')
    UNION ALL
    SELECT je.entry_id, 'ROW_DIFFERS_FROM_AUDIT'
      FROM journal_entries je JOIN ledger_audit_log l ON l.entity_name = 'journal_entries'
       AND l.record_id = je.entry_id::text AND l.action_type = 'INSERT'
     WHERE to_jsonb(je) <> l.new_state
    UNION ALL
    SELECT l.record_id::bigint, 'LEDGER_ROW_MISSING'
      FROM ledger_audit_log l
     WHERE l.entity_name = 'journal_entries' AND l.action_type = 'INSERT'
       AND NOT EXISTS (SELECT 1 FROM journal_entries je WHERE je.entry_id = l.record_id::bigint)
    ORDER BY 1
$$;
```

**`sql/06_security.sql`**

```sql
-- 06_security.sql  -- ordinary PostgreSQL roles and grants (no Row-Level Security)
\set ON_ERROR_STOP on
SET ROLE apex_owner;
SET client_min_messages = warning;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO apex_app_user, apex_auditor;

-- Explicitly close the door on PUBLIC for every routine of the project (belt and braces with the default privileges in 02)
REVOKE ALL ON PROCEDURE sp_deposit_funds(UUID, NUMERIC, UUID, VARCHAR, VARCHAR, UUID),
                        sp_execute_transfer(UUID, UUID, NUMERIC, UUID, VARCHAR, VARCHAR, UUID),
                        sp_reverse_transaction(UUID, VARCHAR, UUID, UUID),
                        sp_set_account_status(UUID, VARCHAR, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION fn_scan_fraud_rules(), fn_verify_audit_chain(), fn_verify_ledger_against_audit(),
                       fn_account_balance(UUID), fn_has_role(UUID, TEXT), fn_audit_row(), fn_create_journal_partition(DATE),
                       fn_idempotency_begin(UUID, VARCHAR, CHAR, UUID, NUMERIC, INT) FROM PUBLIC;

-- ---- apex_app_user: what the FastAPI service connects as -----------------------------------
GRANT SELECT ON roles, user_roles, customers, currencies, ledger_accounts, accounts, transactions, journal_entries,
                transaction_reversals, fraud_rules, fraud_alerts, v_account_balances, v_transfer_edges TO apex_app_user;
GRANT SELECT (user_id, email, is_active, created_at) ON users TO apex_app_user;      -- never password_hash
GRANT UPDATE (alert_status) ON fraud_alerts TO apex_app_user;                       -- alert triage is the only direct write
GRANT EXECUTE ON PROCEDURE sp_deposit_funds, sp_execute_transfer, sp_reverse_transaction, sp_set_account_status TO apex_app_user;
GRANT EXECUTE ON FUNCTION fn_scan_fraud_rules(), fn_verify_audit_chain(), fn_verify_ledger_against_audit(),
                          fn_account_balance(UUID) TO apex_app_user;
-- (no INSERT/UPDATE/DELETE on any ledger table, no access to ledger_audit_log or idempotency_keys)

-- ---- apex_auditor: read-only compliance login --------------------------------------------
GRANT SELECT ON roles, user_roles, customers, currencies, ledger_accounts, accounts, transactions, journal_entries,
                transaction_reversals, idempotency_keys, fraud_rules, fraud_alerts, ledger_audit_log,
                v_account_balances, v_transfer_edges TO apex_auditor;
GRANT SELECT (user_id, email, is_active, created_at) ON users TO apex_auditor;
GRANT EXECUTE ON FUNCTION fn_verify_audit_chain(), fn_verify_ledger_against_audit(), fn_account_balance(UUID) TO apex_auditor;
```

**`sql/07_seed.sql`**

```sql
-- 07_seed.sql  -- reference data and demo users (deterministic; safe to run once on a fresh database)
-- Demo password for every seeded login: Password123!   (stored only as a bcrypt hash)
\set ON_ERROR_STOP on
SET ROLE apex_owner;
SET client_min_messages = warning;

INSERT INTO currencies (currency_code, currency_name) VALUES ('PKR','Pakistani Rupee'), ('USD','US Dollar');

INSERT INTO roles (role_name, description) VALUES
 ('ADMIN','Full operational control; may reverse transactions'),
 ('COMPLIANCE_OFFICER','Reviews alerts; may reverse transactions and freeze accounts'),
 ('TELLER','Posts deposits and changes account status'),
 ('AUDITOR','Read-only access to everything including the audit log'),
 ('CUSTOMER','Owns accounts and transfers from them');

INSERT INTO ledger_accounts (account_code, account_name, classification, currency_code) VALUES
 ('1000-PKR','Vault cash (PKR)',         'ASSET',     'PKR'),
 ('2000-PKR','Customer deposits (PKR)',  'LIABILITY', 'PKR'),
 ('1000-USD','Vault cash (USD)',         'ASSET',     'USD'),
 ('2000-USD','Customer deposits (USD)',  'LIABILITY', 'USD');

INSERT INTO users (email, password_hash)
SELECT e, crypt('Password123!', gen_salt('bf'))
FROM unnest(ARRAY['admin@apex.test','teller@apex.test','auditor@apex.test','compliance@apex.test']) e;
INSERT INTO user_roles (user_id, role_id)
SELECT u.user_id, r.role_id FROM users u JOIN roles r
  ON (u.email, r.role_name) IN (('admin@apex.test','ADMIN'), ('teller@apex.test','TELLER'),
                                ('auditor@apex.test','AUDITOR'), ('compliance@apex.test','COMPLIANCE_OFFICER'));

-- 13 customers: cust1..cust12 own PKR accounts ACC-0001..ACC-0012, cust13 owns the USD account ACC-USD1
INSERT INTO users (email, password_hash)
SELECT 'cust' || g || '@apex.test', crypt('Password123!', gen_salt('bf')) FROM generate_series(1, 13) g;
INSERT INTO user_roles (user_id, role_id)
SELECT u.user_id, (SELECT role_id FROM roles WHERE role_name = 'CUSTOMER') FROM users u WHERE u.email LIKE 'cust%@apex.test';
INSERT INTO customers (user_id, national_id, full_name, kyc_status)
SELECT u.user_id, '42101-' || lpad(substr(u.email, 5, position('@' IN u.email) - 5), 7, '0'),
       'Customer ' || substr(u.email, 5, position('@' IN u.email) - 5), 'VERIFIED'
FROM users u WHERE u.email LIKE 'cust%@apex.test';

INSERT INTO accounts (customer_id, ledger_account_id, account_number, account_type)
SELECT c.customer_id,
       (SELECT ledger_account_id FROM ledger_accounts WHERE account_code = CASE WHEN n = 13 THEN '2000-USD' ELSE '2000-PKR' END),
       CASE WHEN n = 13 THEN 'ACC-USD1' ELSE 'ACC-' || lpad(n::text, 4, '0') END,
       'CHECKING'
FROM (SELECT customer_id, substr(national_id, 7)::int AS n FROM customers) c;

INSERT INTO fraud_rules (rule_code, rule_name, min_count, min_amount, window_seconds, severity) VALUES
 ('VELOCITY_BURST', 'At least min_count transfers from one account within window_seconds', 5, 0,     60,    'MEDIUM'),
 ('LAYERING_CHAIN', 'Large money passed on through min_count or more hops within window_seconds', 3, 50000, 86400, 'HIGH');
```

**`sql/08_demo_funds.sql`**

```sql
-- 08_demo_funds.sql  -- OPTIONAL: gives every demo account an opening balance through the real deposit procedure.
-- Do NOT run it before the automated tests in tests/ (they assume unfunded accounts and make their own deposits).
\set ON_ERROR_STOP on
SET ROLE apex_owner;
DO $$
DECLARE
    v_teller UUID := (SELECT user_id FROM users WHERE email = 'teller@apex.test');
    v_tx UUID; a RECORD;
BEGIN
    FOR a IN SELECT account_id, account_number FROM accounts ORDER BY account_number LOOP
        CALL sp_deposit_funds(a.account_id, CASE WHEN a.account_number = 'ACC-USD1' THEN 5000 ELSE 100000 END,
                              v_teller, 'DEMO-OPEN-' || a.account_number, 'Opening balance', v_tx);   -- fixed key: re-running this file cannot fund twice
    END LOOP;
END $$;
```


## Appendix B. Test and experiment scripts

**`tests/00_helpers.sql`**

```sql
-- 00_helpers.sql  -- TEST-ONLY helper schema "apex_test" (not part of the 14 tables; created by the test run, dropped at its end)
-- Run as a superuser connected to apexledger_db (or a scratch copy).
\set ON_ERROR_STOP on
SET client_min_messages = warning;
DROP SCHEMA IF EXISTS apex_test CASCADE;
CREATE SCHEMA apex_test;

CREATE FUNCTION apex_test.check(p_id TEXT, p_desc TEXT, p_ok BOOLEAN) RETURNS TEXT LANGUAGE sql AS
$$ SELECT format('%s %s - %s', CASE WHEN p_ok IS TRUE THEN 'PASS' ELSE 'FAIL' END, p_id, p_desc) $$;

CREATE FUNCTION apex_test.acct(p_number TEXT) RETURNS UUID LANGUAGE sql STABLE AS
$$ SELECT account_id FROM accounts WHERE account_number = p_number $$;
CREATE FUNCTION apex_test.usr(p_email TEXT) RETURNS UUID LANGUAGE sql STABLE AS
$$ SELECT user_id FROM users WHERE email = p_email $$;
CREATE FUNCTION apex_test.bal(p_number TEXT) RETURNS NUMERIC LANGUAGE sql STABLE AS
$$ SELECT fn_account_balance(apex_test.acct(p_number)) $$;

-- run any SQL text; return 'OK', the business error CODE (text before ':'), or the SQLSTATE of any other error
CREATE FUNCTION apex_test.err(p_sql TEXT) RETURNS TEXT LANGUAGE plpgsql AS $$
BEGIN
    EXECUTE p_sql;
    RETURN 'OK';
EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = 'P0001' THEN RETURN split_part(SQLERRM, ':', 1); END IF;
    RETURN 'SQLSTATE ' || SQLSTATE;
END $$;

CREATE FUNCTION apex_test.expect_err(p_id TEXT, p_desc TEXT, p_sql TEXT, p_expected TEXT) RETURNS TEXT LANGUAGE sql AS
$$ SELECT apex_test.check(p_id, p_desc || ' -> ' || p_expected, apex_test.err(p_sql) = p_expected) $$;

-- create a customer account with an optional opening deposit; the account number is the handle used by the tests
CREATE FUNCTION apex_test.mk(p_number TEXT, p_owner TEXT DEFAULT 'cust1@apex.test', p_ccy TEXT DEFAULT 'PKR',
                             p_funds NUMERIC DEFAULT 0) RETURNS UUID LANGUAGE plpgsql AS $$
DECLARE v_id UUID; v_tx UUID;
BEGIN
    INSERT INTO accounts (customer_id, ledger_account_id, account_number, account_type)
    SELECT c.customer_id, la.ledger_account_id, p_number, 'CHECKING'
    FROM customers c JOIN users u USING (user_id), ledger_accounts la
    WHERE u.email = p_owner AND la.account_code = '2000-' || p_ccy
    RETURNING account_id INTO v_id;
    IF p_funds > 0 THEN
        CALL sp_deposit_funds(v_id, p_funds, apex_test.usr('teller@apex.test'), gen_random_uuid()::text, 'test funds', v_tx);
    END IF;
    RETURN v_id;
END $$;

CREATE FUNCTION apex_test.owner_email(p_number TEXT) RETURNS TEXT LANGUAGE sql STABLE AS
$$ SELECT u.email FROM accounts a JOIN customers c USING (customer_id) JOIN users u USING (user_id) WHERE a.account_number = p_number $$;

-- transfer by account NUMBER as the owner (default), with a fresh idempotency key unless one is given
CREATE FUNCTION apex_test.xfer(p_from TEXT, p_to TEXT, p_amount NUMERIC, p_key TEXT DEFAULT NULL,
                               p_user TEXT DEFAULT NULL, p_desc TEXT DEFAULT '') RETURNS UUID LANGUAGE plpgsql AS $$
DECLARE v_tx UUID;
BEGIN
    CALL sp_execute_transfer(apex_test.acct(p_from), apex_test.acct(p_to), p_amount,
                             apex_test.usr(coalesce(p_user, apex_test.owner_email(p_from))),
                             coalesce(p_key, gen_random_uuid()::text), p_desc, v_tx);
    RETURN v_tx;
END $$;

-- same, but business errors (SQLSTATE P0001) come back as text; deadlocks (40P01) are deliberately NOT caught
CREATE FUNCTION apex_test.try_transfer(p_from TEXT, p_to TEXT, p_amount NUMERIC, p_key TEXT DEFAULT NULL) RETURNS TEXT
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM apex_test.xfer(p_from, p_to, p_amount, p_key);
    RETURN 'OK';
EXCEPTION WHEN SQLSTATE 'P0001' THEN
    RETURN split_part(SQLERRM, ':', 1);
END $$;

-- deposit by account NUMBER as the teller (default), with a fresh idempotency key unless one is given
CREATE FUNCTION apex_test.dep(p_number TEXT, p_amount NUMERIC, p_key TEXT DEFAULT NULL, p_user TEXT DEFAULT 'teller@apex.test',
                              p_desc TEXT DEFAULT 'test deposit') RETURNS UUID LANGUAGE plpgsql AS $$
DECLARE v_tx UUID;
BEGIN
    CALL sp_deposit_funds(apex_test.acct(p_number), p_amount, apex_test.usr(p_user), coalesce(p_key, gen_random_uuid()::text), p_desc, v_tx);
    RETURN v_tx;
END $$;

CREATE FUNCTION apex_test.rev(p_tx UUID, p_user TEXT DEFAULT 'admin@apex.test') RETURNS UUID LANGUAGE plpgsql AS $$
DECLARE v_rev UUID;
BEGIN
    CALL sp_reverse_transaction(p_tx, 'test reversal', apex_test.usr(p_user), v_rev);
    RETURN v_rev;
END $$;

-- ---- concurrency helpers (experiments only; they intentionally bypass or imitate the procedures) ----
-- UNSAFE check-then-act: read the derived balance WITHOUT a lock, pause, then post. Used to show the overdraft hazard.
CREATE FUNCTION apex_test.unsafe_transfer(p_from TEXT, p_to TEXT, p_amount NUMERIC) RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE v_tx UUID := gen_random_uuid(); s RECORD; r RECORD;
BEGIN
    IF apex_test.bal(p_from) < p_amount THEN RETURN 'INSUFFICIENT_FUNDS'; END IF;
    PERFORM pg_sleep(0.05);                                    -- widens the race window so the demonstration is reliable
    SELECT account_id, ledger_account_id INTO s FROM accounts WHERE account_number = p_from;
    SELECT account_id, ledger_account_id INTO r FROM accounts WHERE account_number = p_to;
    INSERT INTO transactions (transaction_id, reference_code, transaction_type, description, created_by)
    VALUES (v_tx, 'UNSAFE-' || v_tx, 'TRANSFER', 'unsafe experiment', apex_test.usr('admin@apex.test'));
    INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount) VALUES
        (v_tx, s.ledger_account_id, s.account_id, 'DEBIT',  p_amount),
        (v_tx, r.ledger_account_id, r.account_id, 'CREDIT', p_amount);
    RETURN 'OK';
END $$;

-- lock two accounts in the order given (unordered) or smallest-id first (ordered), pausing between the two locks
CREATE FUNCTION apex_test.lock_pair(p_first TEXT, p_second TEXT, p_ordered BOOLEAN) RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE a UUID := apex_test.acct(p_first); b UUID := apex_test.acct(p_second);
BEGIN
    IF p_ordered THEN
        PERFORM 1 FROM accounts WHERE account_id = LEAST(a, b) FOR UPDATE;
        PERFORM pg_sleep(0.05);
        PERFORM 1 FROM accounts WHERE account_id = GREATEST(a, b) FOR UPDATE;
    ELSE
        PERFORM 1 FROM accounts WHERE account_id = a FOR UPDATE;
        PERFORM pg_sleep(0.05);
        PERFORM 1 FROM accounts WHERE account_id = b FOR UPDATE;
    END IF;
END $$;
```

**`tests/01_structure.sql`**

```sql
-- 01_structure.sql  -- T01: table inventory, partitions, indexes, deferred trigger on a partitioned table
\set ON_ERROR_STOP off
\pset tuples_only on
\pset format unaligned

SELECT apex_test.check('T01a', 'exactly 14 logical tables in schema public (partitions excluded) with the expected names',
  (SELECT count(*) = 14 AND array_agg(c.relname::text ORDER BY c.relname::text) = ARRAY['accounts','currencies','customers','fraud_alerts','fraud_rules',
     'idempotency_keys','journal_entries','ledger_accounts','ledger_audit_log','roles','transaction_reversals','transactions','user_roles','users']
   FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND NOT c.relispartition));

SELECT apex_test.check('T01b', 'journal_entries has 24 monthly partitions plus one DEFAULT partition',
  (SELECT count(*) = 25 AND count(*) FILTER (WHERE pg_get_expr(c.relpartbound, c.oid) = 'DEFAULT') = 1
   FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid WHERE i.inhparent = 'journal_entries'::regclass));

SELECT apex_test.check('T01c', 'journal_entries carries exactly: primary key, account-history index, transaction_id index',
  (SELECT array_agg(indexrelid::regclass::text ORDER BY indexrelid::regclass::text) =
          ARRAY['idx_journal_account_created','idx_journal_transaction','journal_entries_pkey']
   FROM pg_index WHERE indrelid = 'journal_entries'::regclass));

SELECT apex_test.check('T01d', 'balance constraint trigger exists, DEFERRABLE INITIALLY DEFERRED, on the parent and on all 25 partitions (26 relations)',
  (SELECT count(*) = 26 AND bool_and(tgdeferrable AND tginitdeferred AND tgconstraint <> 0)
   FROM pg_trigger WHERE tgname = 'trg_balance_on_journal'));

-- a posting dated outside the pre-created months must land in the DEFAULT partition and still be balance-checked
SELECT apex_test.mk('T01-ACC', 'cust12@apex.test') IS NOT NULL AS _ \gset
BEGIN;
INSERT INTO transactions (transaction_id, reference_code, transaction_type, description, created_by)
  VALUES ('00000000-0000-0000-0000-0000000000a1', 'T01-2030-OK', 'DEPOSIT', 'future-dated balanced posting', apex_test.usr('teller@apex.test'));
INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount, created_at)
  SELECT '00000000-0000-0000-0000-0000000000a1', la.ledger_account_id, NULL, 'DEBIT', 10, timestamptz '2030-05-01 12:00+00'
  FROM ledger_accounts la WHERE la.account_code = '1000-PKR';
INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount, created_at)
  SELECT '00000000-0000-0000-0000-0000000000a1', a.ledger_account_id, a.account_id, 'CREDIT', 10, timestamptz '2030-05-01 12:00+00'
  FROM accounts a WHERE a.account_number = 'T01-ACC';
COMMIT;
SELECT apex_test.check('T01e', 'balanced posting dated 2030 is accepted and stored in journal_entries_default',
  (SELECT count(*) = 2 FROM journal_entries WHERE transaction_id = '00000000-0000-0000-0000-0000000000a1' AND tableoid = 'journal_entries_default'::regclass));

BEGIN;
INSERT INTO transactions (transaction_id, reference_code, transaction_type, description, created_by)
  VALUES ('00000000-0000-0000-0000-0000000000a2', 'T01-2030-BAD', 'DEPOSIT', 'future-dated UNBALANCED posting', apex_test.usr('teller@apex.test'));
INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount, created_at)
  SELECT '00000000-0000-0000-0000-0000000000a2', la.ledger_account_id, NULL, 'DEBIT', 10, timestamptz '2030-05-01 12:00+00'
  FROM ledger_accounts la WHERE la.account_code = '1000-PKR';
INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount, created_at)
  SELECT '00000000-0000-0000-0000-0000000000a2', a.ledger_account_id, a.account_id, 'CREDIT', 9, timestamptz '2030-05-01 12:00+00'
  FROM accounts a WHERE a.account_number = 'T01-ACC';
COMMIT;
SELECT :'LAST_ERROR_MESSAGE' LIKE 'LEDGER_IMBALANCE%' AS ok \gset
SELECT apex_test.check('T01f', 'unbalanced posting in the DEFAULT partition is rejected at COMMIT', :'ok'::boolean);

-- operational pitfall documented in the report: a partition cannot be created over months whose rows already sit in DEFAULT
SELECT fn_create_journal_partition(date '2030-05-01');
SELECT :'LAST_ERROR_SQLSTATE' = '23514' AS ok \gset
SELECT apex_test.check('T01g', 'creating the 2030-05 partition fails (SQLSTATE 23514) while DEFAULT holds 2030-05 rows', :'ok'::boolean);

SELECT apex_test.check('T01h', 'creating a partition for an empty future month works (2028-01)',
  fn_create_journal_partition(date '2028-01-01') = 'journal_entries_2028_01' AND to_regclass('journal_entries_2028_01') IS NOT NULL);
```

**`tests/02_money.sql`**

```sql
-- 02_money.sql  -- T02 deposit/transfer/balance, T03 rejections, T05 idempotency, T06 reversal, T11 account status
\set ON_ERROR_STOP off
\pset tuples_only on
\pset format unaligned

-- ================= T02: the happy path ==========================================================
SELECT apex_test.mk('T02-A', 'cust1@apex.test') IS NOT NULL AS _ \gset
SELECT apex_test.mk('T02-B', 'cust2@apex.test') IS NOT NULL AS _ \gset
SELECT apex_test.dep('T02-A', 1000) IS NOT NULL AS _ \gset
SELECT apex_test.check('T02a', 'deposit of 1000 gives the account a derived balance of 1000', apex_test.bal('T02-A') = 1000);
SELECT apex_test.xfer('T02-A', 'T02-B', 300) AS tx \gset
SELECT apex_test.check('T02b', 'transfer of 300: balances become 700 and 300',
       apex_test.bal('T02-A') = 700 AND apex_test.bal('T02-B') = 300);
SELECT apex_test.check('T02c', 'the transfer wrote exactly one DEBIT and one CREDIT line of 300',
  (SELECT count(*) = 2 AND count(*) FILTER (WHERE entry_type='DEBIT' AND account_id = apex_test.acct('T02-A') AND amount = 300) = 1
                       AND count(*) FILTER (WHERE entry_type='CREDIT' AND account_id = apex_test.acct('T02-B') AND amount = 300) = 1
   FROM journal_entries WHERE transaction_id = :'tx'));
SELECT apex_test.check('T02d', 'every transaction in the ledger has debits = credits per currency (ledger-wide check)',
  NOT EXISTS (SELECT 1 FROM journal_entries je JOIN ledger_accounts la USING (ledger_account_id)
              GROUP BY je.transaction_id, la.currency_code
              HAVING sum(CASE je.entry_type WHEN 'DEBIT' THEN amount ELSE -amount END) <> 0));
SELECT apex_test.check('T02e', 'sum of customer PKR balances equals vault-cash movement (bank assets = customer liabilities)',
  (SELECT coalesce(sum(balance),0) FROM v_account_balances WHERE currency_code = 'PKR') =
  (SELECT coalesce(sum(CASE entry_type WHEN 'DEBIT' THEN amount ELSE -amount END),0)
     FROM journal_entries je JOIN ledger_accounts la USING (ledger_account_id) WHERE la.account_code = '1000-PKR'));
SELECT apex_test.check('T02f', 'transfer response carries the transaction id; header is POSTED/TRANSFER',
  (SELECT status = 'POSTED' AND transaction_type = 'TRANSFER' FROM transactions WHERE transaction_id = :'tx'));

-- ================= T03: every invalid request is rejected and leaves nothing behind =================
SELECT apex_test.mk('T03-USD', 'cust13@apex.test', 'USD', 500) IS NOT NULL AS _ \gset
SELECT count(*) AS n_lines FROM journal_entries \gset
SELECT count(*) AS n_tx    FROM transactions \gset
SELECT apex_test.expect_err('T03a','negative amount',    $$SELECT apex_test.xfer('T02-A','T02-B',-5)$$, 'INVALID_AMOUNT');
SELECT apex_test.expect_err('T03b','zero amount',        $$SELECT apex_test.xfer('T02-A','T02-B',0)$$, 'INVALID_AMOUNT');
SELECT apex_test.expect_err('T03c','three decimals',     $$SELECT apex_test.xfer('T02-A','T02-B',10.005)$$, 'INVALID_AMOUNT');
SELECT apex_test.expect_err('T03d','self transfer',      $$SELECT apex_test.xfer('T02-A','T02-A',5)$$, 'SELF_TRANSFER');
SELECT apex_test.expect_err('T03e','unknown receiver',   $$SELECT apex_test.xfer('T02-A','NOPE-NOPE',5)$$, 'ACCOUNT_NOT_FOUND');
SELECT apex_test.expect_err('T03f','currency mismatch PKR -> USD', $$SELECT apex_test.xfer('T02-A','T03-USD',5)$$, 'CURRENCY_MISMATCH');
SELECT apex_test.expect_err('T03g','insufficient funds (700 available, 1500 requested)', $$SELECT apex_test.xfer('T02-A','T02-B',1500)$$, 'INSUFFICIENT_FUNDS');
SELECT apex_test.expect_err('T03h','a different customer may not move the money', $$SELECT apex_test.xfer('T02-A','T02-B',5, NULL, 'cust5@apex.test')$$, 'NOT_AUTHORIZED');
SELECT apex_test.expect_err('T03i','a customer may not deposit', $$CALL sp_deposit_funds(apex_test.acct('T02-A'), 5, apex_test.usr('cust1@apex.test'), 'DEP-KEY-CUST1', 'x', NULL)$$, 'NOT_AUTHORIZED');
SELECT apex_test.expect_err('T03j','missing idempotency key', $$CALL sp_execute_transfer(apex_test.acct('T02-A'), apex_test.acct('T02-B'), 5, apex_test.usr('cust1@apex.test'), NULL, '', NULL)$$, 'IDEMPOTENCY_KEY_REQUIRED');
SELECT apex_test.check('T03k', 'none of the rejected requests left a transaction or a journal line',
       (SELECT count(*) FROM journal_entries) = :n_lines AND (SELECT count(*) FROM transactions) = :n_tx);

-- single and daily limits (limits are changed by the owner, not by customers)
SELECT apex_test.mk('T03-LIM', 'cust3@apex.test', 'PKR', 5000) IS NOT NULL AS _ \gset
UPDATE accounts SET single_transfer_limit = 400, daily_transfer_limit = 1000 WHERE account_number = 'T03-LIM';
SELECT apex_test.expect_err('T03l','single limit: 401 > 400', $$SELECT apex_test.xfer('T03-LIM','T02-B',401)$$, 'LIMIT_EXCEEDED');
SELECT apex_test.try_transfer('T03-LIM','T02-B',400) AS r1 \gset
SELECT apex_test.try_transfer('T03-LIM','T02-B',400) AS r2 \gset
SELECT apex_test.expect_err('T03m','daily limit: the third 400 would make 1200 > 1000', $$SELECT apex_test.xfer('T03-LIM','T02-B',400)$$, 'LIMIT_EXCEEDED');
SELECT apex_test.check('T03n', 'the first two 400-transfers succeeded and the balance is 4200', :'r1' = 'OK' AND :'r2' = 'OK' AND apex_test.bal('T03-LIM') = 4200);

-- ================= T11: account status ===========================================================
SELECT apex_test.mk('T11-A', 'cust4@apex.test', 'PKR', 500) IS NOT NULL AS _ \gset
SELECT apex_test.mk('T11-B', 'cust5@apex.test') IS NOT NULL AS _ \gset
CALL sp_set_account_status(apex_test.acct('T11-A'), 'FROZEN', apex_test.usr('teller@apex.test'));
SELECT apex_test.expect_err('T11a','frozen sender cannot send', $$SELECT apex_test.xfer('T11-A','T11-B',5)$$, 'ACCOUNT_NOT_ACTIVE');
SELECT apex_test.expect_err('T11b','frozen receiver cannot receive', $$SELECT apex_test.xfer('T02-A','T11-A',5)$$, 'ACCOUNT_NOT_ACTIVE');
SELECT apex_test.expect_err('T11c','frozen account cannot be credited by a deposit', $$SELECT apex_test.dep('T11-A',5)$$, 'ACCOUNT_NOT_ACTIVE');
SELECT apex_test.expect_err('T11d','a customer may not change status', $$CALL sp_set_account_status(apex_test.acct('T11-A'), 'ACTIVE', apex_test.usr('cust4@apex.test'))$$, 'NOT_AUTHORIZED');
CALL sp_set_account_status(apex_test.acct('T11-A'), 'ACTIVE', apex_test.usr('compliance@apex.test'));
SELECT apex_test.check('T11e', 'after unfreezing the account can send again', apex_test.try_transfer('T11-A','T11-B',5) = 'OK');
SELECT apex_test.expect_err('T11f','an account with money cannot be closed', $$CALL sp_set_account_status(apex_test.acct('T11-A'), 'CLOSED', apex_test.usr('teller@apex.test'))$$, 'INVALID_STATE_CHANGE');
SELECT apex_test.check('T11g', 'status changes were written to the audit log (UPDATE records on accounts)',
  (SELECT count(*) >= 2 FROM ledger_audit_log WHERE entity_name = 'accounts' AND action_type = 'UPDATE' AND record_id = apex_test.acct('T11-A')::text));

-- ================= T05: idempotency ==============================================================
SELECT apex_test.mk('T05-A', 'cust6@apex.test', 'PKR', 1000) IS NOT NULL AS _ \gset
SELECT apex_test.mk('T05-B', 'cust7@apex.test') IS NOT NULL AS _ \gset
SELECT apex_test.xfer('T05-A','T05-B',100,'IDEM-KEY-0001') AS tx1 \gset
SELECT apex_test.xfer('T05-A','T05-B',100,'IDEM-KEY-0001') AS tx2 \gset
SELECT apex_test.check('T05a', 'same key + same payload returns the SAME transaction id', :'tx1' = :'tx2');
SELECT apex_test.check('T05b', 'the money moved exactly once (900 / 100, one transfer header)',
       apex_test.bal('T05-A') = 900 AND apex_test.bal('T05-B') = 100 AND
       (SELECT count(*) FROM transactions WHERE transaction_id = :'tx1') = 1);
SELECT apex_test.expect_err('T05c','same key + different amount', $$SELECT apex_test.xfer('T05-A','T05-B',101,'IDEM-KEY-0001')$$, 'IDEMPOTENCY_KEY_REUSED');
SELECT apex_test.expect_err('T05d','same key + different receiver', $$SELECT apex_test.xfer('T05-A','T02-B',100,'IDEM-KEY-0001')$$, 'IDEMPOTENCY_KEY_REUSED');
SELECT apex_test.check('T05e', 'keys are per user: the teller may use the same key text for a different request',
       apex_test.try_transfer('T05-A','T05-B',1,NULL) = 'OK' AND apex_test.xfer('T05-A','T05-B',2,'IDEM-KEY-0001','teller@apex.test') IS NOT NULL);
SELECT apex_test.expect_err('T05f','a failed request does not keep its key (insufficient funds)', $$SELECT apex_test.xfer('T05-B','T05-A',5000,'IDEM-KEY-0002')$$, 'INSUFFICIENT_FUNDS');
SELECT apex_test.dep('T05-B', 5000) IS NOT NULL AS _ \gset
SELECT apex_test.check('T05g', 'the same key can be used again after the failed attempt rolled back',
       apex_test.try_transfer('T05-B','T05-A',5000,'IDEM-KEY-0002') = 'OK');
SELECT apex_test.check('T05h', 'idempotency rows store a 64-hex SHA-256 request hash',
  (SELECT bool_and(request_hash ~ '^[0-9a-f]{64}$') FROM idempotency_keys));

-- ================= T06: reversal ==================================================================
SELECT apex_test.mk('T06-A', 'cust8@apex.test', 'PKR', 1000) IS NOT NULL AS _ \gset
SELECT apex_test.mk('T06-B', 'cust9@apex.test') IS NOT NULL AS _ \gset
SELECT apex_test.xfer('T06-A','T06-B',200) AS tx \gset
SELECT apex_test.rev(:'tx') AS rtx \gset
SELECT apex_test.check('T06a', 'reversal restores both balances (1000 / 0)', apex_test.bal('T06-A') = 1000 AND apex_test.bal('T06-B') = 0);
SELECT apex_test.check('T06b', 'original is now REVERSED; reversal is a new POSTED REVERSAL transaction with its own lines; nothing was deleted',
  (SELECT status FROM transactions WHERE transaction_id = :'tx') = 'REVERSED' AND
  (SELECT transaction_type || status FROM transactions WHERE transaction_id = :'rtx') = 'REVERSALPOSTED' AND
  (SELECT count(*) FROM journal_entries WHERE transaction_id = :'tx') = 2 AND
  (SELECT count(*) FROM journal_entries WHERE transaction_id = :'rtx') = 2);
SELECT apex_test.check('T06c', 'reversal lines mirror the original (debit<->credit, same accounts and amounts) and transaction_reversals links them',
  (SELECT count(*) = 2 FROM journal_entries o JOIN journal_entries r ON r.account_id = o.account_id AND r.amount = o.amount
     AND r.entry_type <> o.entry_type WHERE o.transaction_id = :'tx' AND r.transaction_id = :'rtx')
  AND (SELECT count(*) = 1 FROM transaction_reversals WHERE original_transaction_id = :'tx' AND reversal_transaction_id = :'rtx'));
SELECT apex_test.expect_err('T06d','second reversal of the same transaction', format($$SELECT apex_test.rev(%L)$$, :'tx'), 'NOT_REVERSIBLE');
SELECT apex_test.expect_err('T06e','a reversal cannot itself be reversed', format($$SELECT apex_test.rev(%L)$$, :'rtx'), 'NOT_REVERSIBLE');
SELECT apex_test.xfer('T06-A','T06-B',50) AS tx3 \gset
SELECT apex_test.expect_err('T06f','a teller may not reverse', format($$SELECT apex_test.rev(%L, 'teller@apex.test')$$, :'tx3'), 'NOT_AUTHORIZED');
SELECT apex_test.expect_err('T06g','unknown transaction', $$SELECT apex_test.rev('00000000-0000-0000-0000-00000000dead')$$, 'TRANSACTION_NOT_FOUND');
SELECT apex_test.check('T06h', 'a compliance officer may reverse', apex_test.rev(:'tx3', 'compliance@apex.test') IS NOT NULL);
-- the receiver already spent the money: reversing would overdraw him
SELECT apex_test.mk('T06-C', 'cust10@apex.test') IS NOT NULL AS _ \gset
SELECT apex_test.xfer('T06-A','T06-B',500) AS tx4 \gset
SELECT apex_test.xfer('T06-B','T06-C',500) IS NOT NULL AS _ \gset
SELECT apex_test.expect_err('T06i','reversal refused when the receiver already spent the money', format($$SELECT apex_test.rev(%L)$$, :'tx4'), 'REVERSAL_WOULD_OVERDRAW');
SELECT apex_test.check('T06j', 'the refused reversal left no trace (original still POSTED, balances unchanged)',
  (SELECT status FROM transactions WHERE transaction_id = :'tx4') = 'POSTED' AND apex_test.bal('T06-A') = 500 AND apex_test.bal('T06-B') = 0 AND apex_test.bal('T06-C') = 500);
SELECT apex_test.dep('T06-C', 100) AS dtx \gset
SELECT apex_test.rev(:'dtx') IS NOT NULL AS _ \gset
SELECT apex_test.check('T06k', 'a deposit can be reversed while the money is still there (balance back to 500)', apex_test.bal('T06-C') = 500);

-- ================= T13: deposit idempotency (same table and same rules as transfers) ================================
SELECT apex_test.mk('T13-A', 'cust10@apex.test') IS NOT NULL AS _ \gset
SELECT apex_test.mk('T13-B', 'cust11@apex.test') IS NOT NULL AS _ \gset
SELECT apex_test.dep('T13-A', 250, 'DEP-IDEM-0001') AS d1 \gset
SELECT apex_test.dep('T13-A', 250, 'DEP-IDEM-0001') AS d2 \gset
SELECT apex_test.check('T13a', 'deposit: same key + same payload returns the SAME transaction id', :'d1' = :'d2');
SELECT apex_test.check('T13b', 'the deposit was posted exactly once (balance 250, one DEPOSIT header, two journal lines)',
  apex_test.bal('T13-A') = 250 AND
  (SELECT count(*) FROM transactions WHERE transaction_id = :'d1' AND transaction_type = 'DEPOSIT') = 1 AND
  (SELECT count(*) FROM journal_entries WHERE transaction_id = :'d1') = 2 AND
  (SELECT count(*) FROM journal_entries WHERE account_id = apex_test.acct('T13-A')) = 1);
SELECT apex_test.expect_err('T13c','deposit: same key + different amount', $$SELECT apex_test.dep('T13-A', 251, 'DEP-IDEM-0001')$$, 'IDEMPOTENCY_KEY_REUSED');
SELECT apex_test.expect_err('T13d','deposit: same key + different account', $$SELECT apex_test.dep('T13-B', 250, 'DEP-IDEM-0001')$$, 'IDEMPOTENCY_KEY_REUSED');
SELECT apex_test.expect_err('T13e','deposit: same key + different description', $$SELECT apex_test.dep('T13-A', 250, 'DEP-IDEM-0001', 'teller@apex.test', 'other text')$$, 'IDEMPOTENCY_KEY_REUSED');
SELECT apex_test.xfer('T13-A', 'T13-B', 10, 'XOP-KEY-0001', 'teller@apex.test') IS NOT NULL AS _ \gset
SELECT apex_test.expect_err('T13f','a key already used by a TRANSFER cannot be reused for a DEPOSIT (operation is part of the fingerprint)', $$SELECT apex_test.dep('T13-A', 10, 'XOP-KEY-0001')$$, 'IDEMPOTENCY_KEY_REUSED');
SELECT apex_test.dep('T13-A', 7, 'XOP-KEY-0002') IS NOT NULL AS _ \gset
SELECT apex_test.expect_err('T13g','a key already used by a DEPOSIT cannot be reused for a TRANSFER', $$SELECT apex_test.xfer('T13-A', 'T13-B', 7, 'XOP-KEY-0002', 'teller@apex.test')$$, 'IDEMPOTENCY_KEY_REUSED');
SELECT apex_test.expect_err('T13h','deposit: NULL key is refused', $$CALL sp_deposit_funds(apex_test.acct('T13-A'), 5, apex_test.usr('teller@apex.test'), NULL, 'x', NULL)$$, 'IDEMPOTENCY_KEY_REQUIRED');
SELECT apex_test.expect_err('T13i','deposit: key shorter than 8 characters is refused', $$CALL sp_deposit_funds(apex_test.acct('T13-A'), 5, apex_test.usr('teller@apex.test'), 'short', 'x', NULL)$$, 'IDEMPOTENCY_KEY_REQUIRED');
CALL sp_set_account_status(apex_test.acct('T13-B'), 'FROZEN', apex_test.usr('teller@apex.test'));
SELECT apex_test.expect_err('T13j','a deposit refused after the key was reserved (frozen account) rolls the reservation back', $$SELECT apex_test.dep('T13-B', 5, 'FAIL-KEY-0001')$$, 'ACCOUNT_NOT_ACTIVE');
SELECT apex_test.check('T13k', 'no idempotency row and no journal line remain from the refused deposit',
  NOT EXISTS (SELECT 1 FROM idempotency_keys WHERE idempotency_key = 'FAIL-KEY-0001')
  AND NOT EXISTS (SELECT 1 FROM journal_entries WHERE account_id = apex_test.acct('T13-B') AND amount = 5));
CALL sp_set_account_status(apex_test.acct('T13-B'), 'ACTIVE', apex_test.usr('teller@apex.test'));
SELECT apex_test.dep('T13-B', 5, 'FAIL-KEY-0001') IS NOT NULL AS retried \gset
SELECT apex_test.check('T13l', 'the same key works after the failed attempt (retry after rollback): balance 10 + 5',
  :'retried' AND apex_test.bal('T13-B') = 15);
SELECT apex_test.expect_err('T13m','an unauthorised deposit (customer) is refused before any key is reserved', $$SELECT apex_test.dep('T13-A', 5, 'CUST-KEY-0001', 'cust10@apex.test')$$, 'NOT_AUTHORIZED');
SELECT apex_test.check('T13n', 'the refused customer deposit left no idempotency row', NOT EXISTS (SELECT 1 FROM idempotency_keys WHERE idempotency_key = 'CUST-KEY-0001'));
SELECT apex_test.dep('T13-A', 3, 'DEP-IDEM-0001', 'admin@apex.test') IS NOT NULL AS admin_ok \gset
SELECT apex_test.check('T13o', 'keys are per acting user: the admin may use the same key text for his own deposit',
  :'admin_ok' AND apex_test.bal('T13-A') = 250 - 10 + 7 + 3);
SELECT apex_test.check('T13p', 'stored response_status: deposit 201, transfer 200; stored body has no stale status field',
  (SELECT response_status FROM idempotency_keys WHERE idempotency_key = 'DEP-IDEM-0001' AND user_id = apex_test.usr('teller@apex.test')) = 201 AND
  (SELECT response_status FROM idempotency_keys WHERE idempotency_key = 'IDEM-KEY-0001' AND user_id = apex_test.usr('cust6@apex.test')) = 200 AND
  (SELECT bool_and(NOT response_body ? 'status') FROM idempotency_keys));
SELECT count(*) AS n_tx_before FROM transactions \gset
SELECT apex_test.bal('T13-A') AS bal_before \gset
SELECT apex_test.rev(:'d1') IS NOT NULL AS _ \gset
SELECT apex_test.dep('T13-A', 250, 'DEP-IDEM-0001') AS d3 \gset
SELECT apex_test.check('T13q', 'replay of a deposit that was reversed later: same id, status REVERSED, nothing posted again',
  :'d3' = :'d1' AND (SELECT status FROM transactions WHERE transaction_id = :'d3') = 'REVERSED'
  AND (SELECT count(*) FROM transactions) = :n_tx_before + 1                       -- only the reversal itself
  AND apex_test.bal('T13-A') = :bal_before - 250);

-- ================= T14: transfer replay returns the CURRENT status of the original =================================
SELECT apex_test.mk('T14-A', 'cust12@apex.test', 'PKR', 500) IS NOT NULL AS _ \gset
SELECT apex_test.mk('T14-B', 'cust13@apex.test') IS NOT NULL AS _ \gset
SELECT apex_test.xfer('T14-A', 'T14-B', 100, 'REPLAY-KEY-01') AS t1 \gset
SELECT apex_test.xfer('T14-A', 'T14-B', 100, 'REPLAY-KEY-01') AS t1r \gset
SELECT apex_test.check('T14a', 'replay while the original is still POSTED: same id, status POSTED',
  :'t1' = :'t1r' AND (SELECT status FROM transactions WHERE transaction_id = :'t1r') = 'POSTED');
SELECT apex_test.rev(:'t1') IS NOT NULL AS _ \gset
SELECT count(*) AS n_tx_before FROM transactions \gset
SELECT apex_test.xfer('T14-A', 'T14-B', 100, 'REPLAY-KEY-01') AS t1r2 \gset
SELECT apex_test.check('T14b', 'replay after the original was REVERSED: same id, status REVERSED, nothing posted, balances unchanged (500 / 0)',
  :'t1r2' = :'t1' AND (SELECT status FROM transactions WHERE transaction_id = :'t1r2') = 'REVERSED'
  AND (SELECT count(*) FROM transactions) = :n_tx_before AND apex_test.bal('T14-A') = 500 AND apex_test.bal('T14-B') = 0);
SELECT apex_test.expect_err('T14c','the same key with a different payload is still refused after the reversal', $$SELECT apex_test.xfer('T14-A', 'T14-B', 101, 'REPLAY-KEY-01')$$, 'IDEMPOTENCY_KEY_REUSED');
```

**`tests/03_commit_checks.sql`**

```sql
-- 03_commit_checks.sql  -- T04: the database itself refuses a bad posting, even when written with raw SQL (no procedure)
\set ON_ERROR_STOP off
\pset tuples_only on
\pset format unaligned

SELECT apex_test.mk('T04-A', 'cust1@apex.test', 'PKR', 100) IS NOT NULL AS _ \gset
SELECT apex_test.mk('T04-USD', 'cust13@apex.test', 'USD', 0) IS NOT NULL AS _ \gset
SELECT count(*) AS n_tx FROM transactions \gset
SELECT apex_test.usr('teller@apex.test') AS teller \gset
SELECT apex_test.acct('T04-A') AS a_pkr, apex_test.acct('T04-USD') AS a_usd \gset
SELECT ledger_account_id AS l_cash_pkr FROM ledger_accounts WHERE account_code = '1000-PKR' \gset
SELECT ledger_account_id AS l_dep_pkr  FROM ledger_accounts WHERE account_code = '2000-PKR' \gset
SELECT ledger_account_id AS l_dep_usd  FROM ledger_accounts WHERE account_code = '2000-USD' \gset

-- T04a: one-sided posting
BEGIN;
INSERT INTO transactions (reference_code, transaction_type, created_by) VALUES ('T04-ONESIDED', 'TRANSFER', :'teller');
INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount)
  SELECT transaction_id, :'l_dep_pkr', :'a_pkr', 'DEBIT', 100 FROM transactions WHERE reference_code = 'T04-ONESIDED';
COMMIT;
SELECT :'LAST_ERROR_MESSAGE' LIKE 'LEDGER_IMBALANCE%' AS ok \gset
SELECT apex_test.check('T04a', 'one-sided posting (a single DEBIT) is rejected at COMMIT', :'ok'::boolean);

-- T04b: header without lines
BEGIN;
INSERT INTO transactions (reference_code, transaction_type, created_by) VALUES ('T04-NOLINES', 'DEPOSIT', :'teller');
COMMIT;
SELECT :'LAST_ERROR_MESSAGE' LIKE 'LEDGER_IMBALANCE%' AS ok \gset
SELECT apex_test.check('T04b', 'transaction header with no journal lines is rejected at COMMIT', :'ok'::boolean);

-- T04c: totals are equal (100 = 100) but the currencies differ: each currency must balance on its own
BEGIN;
INSERT INTO transactions (reference_code, transaction_type, created_by) VALUES ('T04-CROSSCCY', 'DEPOSIT', :'teller');
INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount)
  SELECT transaction_id, :'l_cash_pkr', NULL, 'DEBIT', 100 FROM transactions WHERE reference_code = 'T04-CROSSCCY';
INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount)
  SELECT transaction_id, :'l_dep_usd', :'a_usd', 'CREDIT', 100 FROM transactions WHERE reference_code = 'T04-CROSSCCY';
COMMIT;
SELECT :'LAST_ERROR_MESSAGE' LIKE 'LEDGER_IMBALANCE%' AS ok \gset
SELECT apex_test.check('T04c', 'equal totals in two different currencies are rejected (per-currency balance)', :'ok'::boolean);

-- T04d: a line may not pair an account with the wrong ledger account (composite foreign key)
BEGIN;
INSERT INTO transactions (reference_code, transaction_type, created_by) VALUES ('T04-WRONGLEDGER', 'DEPOSIT', :'teller');
INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount)
  SELECT transaction_id, :'l_cash_pkr', :'a_pkr', 'CREDIT', 100 FROM transactions WHERE reference_code = 'T04-WRONGLEDGER';
ROLLBACK;
SELECT :'LAST_ERROR_SQLSTATE' = '23503' AS ok \gset
SELECT apex_test.check('T04d', 'account paired with the wrong ledger account is rejected immediately (FK violation 23503)', :'ok'::boolean);

-- T04e: a non-positive amount is rejected by the CHECK constraint
BEGIN;
INSERT INTO transactions (reference_code, transaction_type, created_by) VALUES ('T04-ZERO', 'DEPOSIT', :'teller');
INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount)
  SELECT transaction_id, :'l_cash_pkr', NULL, 'DEBIT', 0 FROM transactions WHERE reference_code = 'T04-ZERO';
ROLLBACK;
SELECT :'LAST_ERROR_SQLSTATE' = '23514' AS ok \gset
SELECT apex_test.check('T04e', 'a journal line with amount 0 is rejected (CHECK violation 23514)', :'ok'::boolean);

SELECT apex_test.check('T04f', 'none of the failed postings persisted', (SELECT count(*) FROM transactions) = :n_tx);

-- T04g: sanity - a correct raw posting does commit
BEGIN;
INSERT INTO transactions (reference_code, transaction_type, created_by) VALUES ('T04-GOOD', 'DEPOSIT', :'teller');
INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount)
  SELECT transaction_id, :'l_cash_pkr', NULL, 'DEBIT', 25 FROM transactions WHERE reference_code = 'T04-GOOD';
INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount)
  SELECT transaction_id, :'l_dep_pkr', :'a_pkr', 'CREDIT', 25 FROM transactions WHERE reference_code = 'T04-GOOD';
COMMIT;
SELECT apex_test.check('T04g', 'a balanced raw posting commits and changes the derived balance (100 -> 125)', apex_test.bal('T04-A') = 125);
```

**`tests/04_immutability_security.sql`**

```sql
-- 04_immutability_security.sql  -- T07 immutability, T10 roles and privileges
\set ON_ERROR_STOP off
\pset tuples_only on
\pset format unaligned

-- ================= T07: even a superuser cannot casually edit history (triggers) ===================
SELECT entry_id AS e FROM journal_entries ORDER BY entry_id LIMIT 1 \gset
SELECT log_id   AS l FROM ledger_audit_log ORDER BY log_id LIMIT 1 \gset
SELECT transaction_id AS t FROM transactions WHERE transaction_type = 'TRANSFER' AND status = 'POSTED' LIMIT 1 \gset
SELECT apex_test.expect_err('T07a','UPDATE of a journal line',   format($$UPDATE journal_entries SET amount = amount + 1 WHERE entry_id = %s$$, :'e'), 'IMMUTABLE_TABLE');
SELECT apex_test.expect_err('T07b','DELETE of a journal line',   format($$DELETE FROM journal_entries WHERE entry_id = %s$$, :'e'), 'IMMUTABLE_TABLE');
SELECT apex_test.expect_err('T07c','UPDATE of an audit record', format($$UPDATE ledger_audit_log SET executed_by = 'x' WHERE log_id = %s$$, :'l'), 'IMMUTABLE_TABLE');
SELECT apex_test.expect_err('T07d','DELETE of an audit record', format($$DELETE FROM ledger_audit_log WHERE log_id = %s$$, :'l'), 'IMMUTABLE_TABLE');
SELECT apex_test.expect_err('T07e','TRUNCATE of journal_entries', $$TRUNCATE journal_entries$$, 'IMMUTABLE_TABLE');
SELECT apex_test.expect_err('T07f','TRUNCATE of ledger_audit_log', $$TRUNCATE ledger_audit_log$$, 'IMMUTABLE_TABLE');
SELECT apex_test.expect_err('T07g','editing a posted transaction header', format($$UPDATE transactions SET description = 'edited' WHERE transaction_id = '%s'$$, :'t'), 'IMMUTABLE_TABLE');
SELECT apex_test.expect_err('T07h','DELETE of a transaction', format($$DELETE FROM transactions WHERE transaction_id = '%s'$$, :'t'), 'IMMUTABLE_TABLE');
SELECT apex_test.expect_err('T07i','moving a transaction from POSTED back to anything but REVERSED', format($$UPDATE transactions SET status = 'POSTED' WHERE transaction_id = '%s'$$, :'t'), 'IMMUTABLE_TABLE');

-- ================= T10: ordinary roles and privileges ===============================================
CREATE ROLE apex_nobody NOLOGIN;                     -- stands for PUBLIC: a role with no grants at all
SELECT apex_test.mk('T10-A', 'cust1@apex.test', 'PKR', 1000) IS NOT NULL AS _ \gset
SELECT apex_test.mk('T10-B', 'cust2@apex.test') IS NOT NULL AS _ \gset
SELECT apex_test.acct('T10-A') AS a, apex_test.acct('T10-B') AS b, apex_test.usr('cust1@apex.test') AS u, apex_test.usr('teller@apex.test') AS teller \gset
GRANT USAGE ON SCHEMA public TO apex_nobody;                                      -- so that function privileges, not schema visibility, are tested
GRANT USAGE ON SCHEMA apex_test TO apex_app_user, apex_auditor, apex_nobody;     -- only so the tests can reach their helpers
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA apex_test TO apex_app_user, apex_auditor, apex_nobody;

-- reconnect as a real login so that session_user is apex_app_user
\c apexledger_db apex_app_user
SELECT apex_test.expect_err('T10a','app role: direct DELETE on journal_entries', $$DELETE FROM journal_entries$$, 'SQLSTATE 42501');
SELECT apex_test.expect_err('T10b','app role: direct UPDATE on accounts',        $$UPDATE accounts SET status = 'CLOSED'$$, 'SQLSTATE 42501');
SELECT apex_test.expect_err('T10c','app role: direct INSERT on journal_entries', $$INSERT INTO journal_entries (transaction_id, ledger_account_id, entry_type, amount) SELECT transaction_id, ledger_account_id, 'DEBIT', 1 FROM journal_entries LIMIT 1$$, 'SQLSTATE 42501');
SELECT apex_test.expect_err('T10d','app role: cannot read password_hash',       $$SELECT password_hash FROM users$$, 'SQLSTATE 42501');
SELECT apex_test.expect_err('T10e','app role: cannot read the audit log directly', $$SELECT * FROM ledger_audit_log$$, 'SQLSTATE 42501');
SELECT apex_test.expect_err('T10f','app role: cannot read idempotency_keys',    $$SELECT * FROM idempotency_keys$$, 'SQLSTATE 42501');
SELECT apex_test.check('T10g', 'app role CAN read accounts and the balance view', (SELECT count(*) > 0 FROM v_account_balances));
CALL sp_execute_transfer(:'a', :'b', 10, :'u', 'T10-KEY-0001', 'via app role', NULL);
SELECT apex_test.check('T10h', 'app role CAN transfer through the procedure (SECURITY DEFINER writes the ledger and the audit log)', apex_test.bal('T10-B') = 10);
SELECT apex_test.check('T10i', 'app role can run both verifiers', (SELECT is_valid FROM fn_verify_audit_chain()) AND (SELECT count(*) = 0 FROM fn_verify_ledger_against_audit()));
\c apexledger_db postgres
SELECT apex_test.check('T10j', 'the audit record of that transfer shows the real login (session_user) apex_app_user',
  (SELECT count(*) = 2 FROM ledger_audit_log WHERE entity_name = 'journal_entries' AND executed_by = 'apex_app_user'));

SET ROLE apex_nobody;
SELECT apex_test.expect_err('T10k','a role with no grants cannot call sp_execute_transfer', format($$CALL sp_execute_transfer('%s','%s',1,'%s','NOBODY-KEY-01','',NULL)$$, :'a', :'b', :'u'), 'SQLSTATE 42501');
SELECT apex_test.expect_err('T10l','a role with no grants cannot run the fraud scan', $$SELECT * FROM fn_scan_fraud_rules()$$, 'SQLSTATE 42501');
RESET ROLE;

\c apexledger_db apex_auditor
SELECT apex_test.check('T10m', 'auditor role CAN read the audit log and run the verifier', (SELECT count(*) > 0 FROM ledger_audit_log) AND (SELECT is_valid FROM fn_verify_audit_chain()));
SELECT apex_test.expect_err('T10n','auditor role cannot post transfers', format($$CALL sp_execute_transfer('%s','%s',1,'%s','AUDITOR-KEY-1','',NULL)$$, :'a', :'b', :'u'), 'SQLSTATE 42501');
SELECT apex_test.expect_err('T10o','auditor role cannot read password_hash', $$SELECT password_hash FROM users$$, 'SQLSTATE 42501');
SELECT apex_test.expect_err('T10p','auditor role cannot delete audit records', $$DELETE FROM ledger_audit_log$$, 'SQLSTATE 42501');
\c apexledger_db postgres
DROP OWNED BY apex_nobody; DROP ROLE apex_nobody;
```

**`tests/05_fraud.sql`**

```sql
-- 05_fraud.sql  -- T08: fraud scan scenarios (all data is created through the real procedures, one transaction per statement)
\set ON_ERROR_STOP off
\pset tuples_only on
\pset format unaligned

-- S1 burst: 5 transfers of 10 from F1-A within seconds (rule: 5 in 60 s)         -> 1 VELOCITY_BURST alert
-- S2 below threshold: 4 transfers from F2-A                                       -> no alert
-- S3 chain C1 -> C2 -> C3 -> C4, 60,000 per hop                                    -> 1 LAYERING_CHAIN alert, 3 hops
-- S4 chain with hops of 40,000 (< 50,000)                                          -> no alert
-- S5 chain of only 2 hops (60,000)                                                 -> no alert
-- S6 chain D1 -> D2 -> D3 -> D4 -> D5                                              -> ONE alert for the whole chain, 4 hops
-- S7 ring E1 -> E2 -> E3 -> E1 (60,000)                                            -> no alert (rings are NOT claimed)
SELECT apex_test.mk('F1-A','cust1@apex.test','PKR',1000), apex_test.mk('F1-B','cust2@apex.test'),
       apex_test.mk('F2-A','cust3@apex.test','PKR',1000), apex_test.mk('F2-B','cust4@apex.test') \gset
SELECT $$SELECT apex_test.xfer('F1-A','F1-B',10)$$ FROM generate_series(1,5) \gexec
SELECT $$SELECT apex_test.xfer('F2-A','F2-B',10)$$ FROM generate_series(1,4) \gexec

SELECT format($$SELECT apex_test.mk('%s%s','cust%s@apex.test')$$, p, g, 4 + g) FROM unnest(ARRAY['C','G','D']) p, generate_series(1,5) g
 WHERE (p = 'C' AND g <= 4) OR (p = 'G' AND g <= 4) OR (p = 'D' AND g <= 5) \gexec
SELECT apex_test.mk('H1','cust5@apex.test'), apex_test.mk('H2','cust6@apex.test'), apex_test.mk('H3','cust7@apex.test') \gset
SELECT apex_test.dep('C1', 60000), apex_test.dep('G1', 40000), apex_test.dep('H1', 60000), apex_test.dep('D1', 60000) \gset
SELECT format($$SELECT apex_test.xfer('C%s','C%s',60000)$$, g, g+1) FROM generate_series(1,3) g \gexec
SELECT format($$SELECT apex_test.xfer('G%s','G%s',40000)$$, g, g+1) FROM generate_series(1,3) g \gexec
SELECT format($$SELECT apex_test.xfer('H%s','H%s',60000)$$, g, g+1) FROM generate_series(1,2) g \gexec
SELECT format($$SELECT apex_test.xfer('D%s','D%s',60000)$$, g, g+1) FROM generate_series(1,4) g \gexec
SELECT apex_test.mk('E1','cust1@apex.test','PKR',60000), apex_test.mk('E2','cust2@apex.test'), apex_test.mk('E3','cust3@apex.test') \gset
SELECT $$SELECT apex_test.xfer('E1','E2',60000)$$ \gexec
SELECT $$SELECT apex_test.xfer('E2','E3',60000)$$ \gexec
SELECT $$SELECT apex_test.xfer('E3','E1',60000)$$ \gexec

SELECT string_agg(rule_code || '=' || alerts_recorded, ',' ORDER BY rule_code) AS first_scan FROM fn_scan_fraud_rules() \gset
SELECT apex_test.check('T08a', 'scan 1 records 1 velocity alert and 2 chain alerts (S3 and S6): ' || :'first_scan',
                       :'first_scan' = 'LAYERING_CHAIN=2,VELOCITY_BURST=1');
SELECT apex_test.check('T08b', 'velocity alert is for F1-A, raised at the 5th transfer, evidence explains it',
  (SELECT count(*) = 1 AND bool_and(a.account_id = apex_test.acct('F1-A') AND (evidence_data->>'transfers_in_window')::int = 5
          AND (evidence_data->>'total_amount')::numeric = 50 AND (evidence_data->>'threshold')::int = 5)
   FROM fraud_alerts a JOIN fraud_rules r USING (rule_id) WHERE r.rule_code = 'VELOCITY_BURST'));
SELECT apex_test.check('T08c', 'no alert for 4 transfers (below the threshold)',
  NOT EXISTS (SELECT 1 FROM fraud_alerts WHERE account_id = apex_test.acct('F2-A')));
SELECT apex_test.check('T08d', 'S3: one 3-hop chain alert whose path is C1 -> C2 -> C3 -> C4',
  (SELECT count(*) = 1 AND bool_and((evidence_data->>'hops')::int = 3 AND evidence_data->'account_path' = '["C1","C2","C3","C4"]'::jsonb)
   FROM fraud_alerts WHERE account_id = apex_test.acct('C1')));
SELECT apex_test.check('T08e', 'S6: ONE alert for the 4-hop chain D1..D5 (the sub-chains starting at D2, D3 are not alerted again)',
  (SELECT count(*) = 1 AND bool_and((evidence_data->>'hops')::int = 4) FROM fraud_alerts
   WHERE account_id IN (SELECT account_id FROM accounts WHERE account_number LIKE 'D_')));
SELECT apex_test.check('T08f', 'S4 (small hops), S5 (2 hops) and S7 (ring) produce no chain alert',
  NOT EXISTS (SELECT 1 FROM fraud_alerts WHERE account_id IN (SELECT account_id FROM accounts WHERE account_number ~ '^(G|H|E)[0-9]$')));
SELECT apex_test.check('T08g', 'every alert carries a rule, an account and a transaction (explainable, linkable)',
  (SELECT bool_and(rule_id IS NOT NULL AND account_id IS NOT NULL AND transaction_id IS NOT NULL AND jsonb_typeof(evidence_data) = 'object') FROM fraud_alerts));

SELECT string_agg(rule_code || '=' || alerts_recorded, ',' ORDER BY rule_code) AS second_scan FROM fn_scan_fraud_rules() \gset
SELECT apex_test.check('T08h', 'scanning again creates no duplicates: ' || :'second_scan', :'second_scan' = 'LAYERING_CHAIN=0,VELOCITY_BURST=0');
SELECT apex_test.xfer('F1-A','F1-B',10) IS NOT NULL AS _ \gset
SELECT string_agg(rule_code || '=' || alerts_recorded, ',' ORDER BY rule_code) AS third_scan FROM fn_scan_fraud_rules() \gset
SELECT apex_test.check('T08i', 'a 6th transfer inside the same burst raises no second alert: ' || :'third_scan', :'third_scan' = 'LAYERING_CHAIN=0,VELOCITY_BURST=0');
UPDATE fraud_rules SET is_enabled = false WHERE rule_code = 'VELOCITY_BURST';
SELECT apex_test.check('T08j', 'a disabled rule is skipped (only LAYERING_CHAIN is reported)', (SELECT count(*) = 1 AND min(rule_code) = 'LAYERING_CHAIN' FROM fn_scan_fraud_rules()));
UPDATE fraud_rules SET is_enabled = true WHERE rule_code = 'VELOCITY_BURST';
UPDATE fraud_alerts SET alert_status = 'DISMISSED' WHERE alert_id = (SELECT min(alert_id) FROM fraud_alerts);
SELECT apex_test.check('T08k', 'alert triage works: an alert can move OPEN -> DISMISSED', (SELECT count(*) = 1 FROM fraud_alerts WHERE alert_status = 'DISMISSED'));

-- ================= T08l-T08s: REVERSED transfers are not fraud evidence ============================================
-- R1  velocity: 5 transfers of 10, the first one is REVERSED before any scan        -> 4 active edges   -> no alert
-- R2  chain R2-1 -> R2-2 -> R2-3 -> R2-4 (3 hops of 60,000), last hop REVERSED      -> 2 active hops    -> no alert
-- R3  the same 3-hop chain, not reversed (control)                                  -> 1 LAYERING_CHAIN alert
-- R4  velocity burst of 5, not reversed before the scan (control)                   -> 1 VELOCITY_BURST alert; the alert's
--     transaction (the 5th transfer) is reversed AFTER the scan                     -> the alert must stay as history
SELECT apex_test.mk('R1-A','cust1@apex.test','PKR',1000), apex_test.mk('R1-B','cust2@apex.test'),
       apex_test.mk('R4-A','cust3@apex.test','PKR',1000), apex_test.mk('R4-B','cust4@apex.test') \gset
SELECT format($$SELECT apex_test.mk('R%s-%s','cust%s@apex.test')$$, c, g, 4 + g) FROM unnest(ARRAY[2, 3]) c, generate_series(1,4) g \gexec
SELECT apex_test.dep('R2-1', 60000), apex_test.dep('R3-1', 60000) \gset
SELECT apex_test.xfer('R1-A','R1-B',10) AS r1t1 \gset
SELECT $$SELECT apex_test.xfer('R1-A','R1-B',10)$$ FROM generate_series(1,4) \gexec
SELECT apex_test.xfer('R2-1','R2-2',60000) AS r2h1 \gset
SELECT apex_test.xfer('R2-2','R2-3',60000) AS r2h2 \gset
SELECT apex_test.xfer('R2-3','R2-4',60000) AS r2h3 \gset
SELECT apex_test.xfer('R3-1','R3-2',60000) AS r3h1 \gset
SELECT apex_test.xfer('R3-2','R3-3',60000) AS r3h2 \gset
SELECT apex_test.xfer('R3-3','R3-4',60000) AS r3h3 \gset
SELECT $$SELECT apex_test.xfer('R4-A','R4-B',10)$$ FROM generate_series(1,4) \gexec
SELECT apex_test.xfer('R4-A','R4-B',10) AS r4t5 \gset

SELECT apex_test.check('T08l', 'before the reversals all qualifying transfers are active edges (R1: 5, R2: 3, R3: 3, R4: 5)',
  (SELECT count(*) FILTER (WHERE from_account = apex_test.acct('R1-A')) = 5
      AND count(*) FILTER (WHERE from_account IN (SELECT account_id FROM accounts WHERE account_number LIKE 'R2-_')) = 3
      AND count(*) FILTER (WHERE from_account IN (SELECT account_id FROM accounts WHERE account_number LIKE 'R3-_')) = 3
      AND count(*) FILTER (WHERE from_account = apex_test.acct('R4-A')) = 5
   FROM v_transfer_edges));
SELECT apex_test.rev(:'r1t1') AS r1rev \gset
SELECT apex_test.rev(:'r2h3') AS r2rev \gset
SELECT apex_test.check('T08m', 'a reversed transfer is no longer an edge, and its REVERSAL transaction never was',
  (SELECT count(*) FROM v_transfer_edges WHERE from_account = apex_test.acct('R1-A')) = 4
  AND NOT EXISTS (SELECT 1 FROM v_transfer_edges WHERE transaction_id IN (:'r1t1', :'r2h3', :'r1rev', :'r2rev'))
  AND (SELECT count(*) FROM v_transfer_edges WHERE from_account IN (SELECT account_id FROM accounts WHERE account_number LIKE 'R2-_')) = 2);

SELECT string_agg(rule_code || '=' || alerts_recorded, ',' ORDER BY rule_code) AS scan_r FROM fn_scan_fraud_rules() \gset
SELECT apex_test.check('T08n', 'scan after the reversals: only the two controls alert: ' || :'scan_r', :'scan_r' = 'LAYERING_CHAIN=1,VELOCITY_BURST=1');
SELECT apex_test.check('T08o', 'VELOCITY_BURST: R1 (5 sent, 1 reversed = 4 active) raised no alert; the R4 control did',
  NOT EXISTS (SELECT 1 FROM fraud_alerts WHERE account_id = apex_test.acct('R1-A'))
  AND (SELECT count(*) FROM fraud_alerts WHERE account_id = apex_test.acct('R4-A')) = 1);
SELECT apex_test.check('T08p', 'LAYERING_CHAIN: R2 (last hop reversed = 2 active hops) raised no alert; the R3 control did (3 hops)',
  NOT EXISTS (SELECT 1 FROM fraud_alerts WHERE account_id = apex_test.acct('R2-1'))
  AND (SELECT count(*) = 1 AND bool_and((evidence_data->>'hops')::int = 3) FROM fraud_alerts WHERE account_id = apex_test.acct('R3-1')));
SELECT apex_test.check('T08q', 'no alert (as alert transaction or inside its evidence) refers to a transfer reversed before the scan',
  NOT EXISTS (SELECT 1 FROM fraud_alerts WHERE transaction_id IN (:'r1t1', :'r2h3')
              OR evidence_data::text LIKE '%' || :'r1t1' || '%' OR evidence_data::text LIKE '%' || :'r2h3' || '%'));

-- historical alerts: reversing a transaction AFTER an alert was recorded never deletes or edits the alert
SELECT count(*) AS n_alerts_before FROM fraud_alerts \gset
SELECT apex_test.rev(:'r4t5') IS NOT NULL AS _ \gset
SELECT apex_test.rev(:'r3h3') IS NOT NULL AS _ \gset
SELECT string_agg(rule_code || '=' || alerts_recorded, ',' ORDER BY rule_code) AS scan_r2 FROM fn_scan_fraud_rules() \gset
SELECT apex_test.check('T08r', 'alerts recorded earlier survive a later reversal of their transaction: kept, still OPEN, not duplicated; rescan adds none',
  (SELECT count(*) FROM fraud_alerts) = :n_alerts_before AND :'scan_r2' = 'LAYERING_CHAIN=0,VELOCITY_BURST=0'
  AND (SELECT alert_status FROM fraud_alerts WHERE transaction_id = :'r4t5') = 'OPEN'
  AND (SELECT alert_status FROM fraud_alerts WHERE transaction_id = :'r3h1') = 'OPEN');
SELECT apex_test.check('T08s', 'the reviewer can see that an alert''s transaction was reversed (alert JOIN transactions shows REVERSED)',
  (SELECT t.status FROM fraud_alerts a JOIN transactions t USING (transaction_id) WHERE a.transaction_id = :'r4t5') = 'REVERSED');
```

**`tests/06_audit.sql`**

```sql
-- 06_audit.sql  -- T09: audit chain verification and tamper detection.  Tampering uses a superuser with
-- session_replication_role = replica (which switches user triggers off, as a privileged DBA could) and is rolled back.
\set ON_ERROR_STOP off
\pset tuples_only on
\pset format unaligned

SELECT is_valid AS ok, total_records AS n, head_hash AS saved_head FROM fn_verify_audit_chain() \gset
SELECT apex_test.check('T09a', 'untouched chain verifies (' || :'n' || ' records)', :'ok'::boolean AND :'n'::int > 50);
SELECT apex_test.check('T09b', 'ledger matches the audit log: no missing, extra or differing journal rows', (SELECT count(*) = 0 FROM fn_verify_ledger_against_audit()));
SELECT apex_test.check('T09c', 'the chain starts at the genesis value and every record links to its predecessor',
  (SELECT previous_hash = fn_audit_genesis() FROM ledger_audit_log ORDER BY log_id LIMIT 1) AND
  (SELECT count(*) = 0 FROM (SELECT previous_hash, lag(current_hash) OVER (ORDER BY log_id) AS p FROM ledger_audit_log) x WHERE p IS NOT NULL AND previous_hash <> p));
SELECT apex_test.check('T09d', 'transaction status changes (POSTED -> REVERSED) are audited',
  (SELECT count(*) >= 1 FROM ledger_audit_log WHERE entity_name = 'transactions' AND action_type = 'UPDATE' AND new_state->>'status' = 'REVERSED'));
SELECT log_id AS mid FROM ledger_audit_log ORDER BY log_id OFFSET 20 LIMIT 1 \gset
SELECT l.record_id::bigint AS mid_entry FROM ledger_audit_log l WHERE l.entity_name = 'journal_entries' ORDER BY log_id OFFSET 10 LIMIT 1 \gset
SELECT set_config('apex.mid_entry', :'mid_entry', false) \gset

-- T09e: someone edits the content of an audit record
BEGIN;
SET LOCAL session_replication_role = replica;
UPDATE ledger_audit_log SET new_state = jsonb_set(coalesce(new_state, '{}'), '{tampered}', 'true') WHERE log_id = :mid;
SELECT apex_test.check('T09e', 'edited audit record: first broken log_id is exactly the edited one, HASH_MISMATCH',
  (SELECT NOT is_valid AND broken_log_id = :mid AND error_message LIKE 'HASH_MISMATCH%' FROM fn_verify_audit_chain()));
ROLLBACK;

-- T09f: someone deletes an audit record from the middle
BEGIN;
SET LOCAL session_replication_role = replica;
DELETE FROM ledger_audit_log WHERE log_id = :mid;
SELECT apex_test.check('T09f', 'deleted audit record: the next record reports LINK_BROKEN',
  (SELECT NOT is_valid AND broken_log_id = (SELECT min(log_id) FROM ledger_audit_log WHERE log_id > :mid) AND error_message LIKE 'LINK_BROKEN%' FROM fn_verify_audit_chain()));
ROLLBACK;

-- T09g: someone changes a ledger line but leaves the audit log alone: chain still intact, ledger check catches it
BEGIN;
SET LOCAL session_replication_role = replica;
UPDATE journal_entries SET amount = amount + 50 WHERE entry_id = :mid_entry;
SELECT apex_test.check('T09g', 'edited journal line: chain alone stays valid, fn_verify_ledger_against_audit reports ROW_DIFFERS_FROM_AUDIT for that entry',
  (SELECT is_valid FROM fn_verify_audit_chain()) AND
  (SELECT count(*) = 1 AND min(problem) = 'ROW_DIFFERS_FROM_AUDIT' AND min(entry_id) = :mid_entry FROM fn_verify_ledger_against_audit()));
ROLLBACK;

-- T09h: someone deletes a ledger line
BEGIN;
SET LOCAL session_replication_role = replica;
DELETE FROM journal_entries WHERE entry_id = :mid_entry;
SELECT apex_test.check('T09h', 'deleted journal line: reported as LEDGER_ROW_MISSING',
  (SELECT count(*) = 1 AND min(problem) = 'LEDGER_ROW_MISSING' FROM fn_verify_ledger_against_audit()));
ROLLBACK;

-- T09i: someone inserts a ledger line behind the audit trigger's back
BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount)
  SELECT transaction_id, ledger_account_id, account_id, 'CREDIT', 1 FROM journal_entries WHERE entry_id = :mid_entry;
SELECT apex_test.check('T09i', 'unaudited journal line: reported as NO_AUDIT_RECORD',
  (SELECT count(*) = 1 AND min(problem) = 'NO_AUDIT_RECORD' FROM fn_verify_ledger_against_audit()));
ROLLBACK;

-- T09j: the honest limit.  A privileged user edits a ledger line AND rewrites + re-hashes the whole audit chain from there.
BEGIN;
SET LOCAL session_replication_role = replica;
UPDATE journal_entries SET amount = amount + 50 WHERE entry_id = :mid_entry;
DO $$
DECLARE r RECORD; v_prev TEXT; v_new JSONB; v_hash TEXT;
BEGIN
    SELECT previous_hash INTO v_prev FROM ledger_audit_log WHERE entity_name = 'journal_entries'
       AND record_id = current_setting('apex.mid_entry') AND action_type = 'INSERT';
    FOR r IN SELECT * FROM ledger_audit_log WHERE log_id >= (SELECT log_id FROM ledger_audit_log
               WHERE entity_name = 'journal_entries' AND record_id = current_setting('apex.mid_entry') AND action_type = 'INSERT')
             ORDER BY log_id LOOP
        v_new := r.new_state;
        IF r.entity_name = 'journal_entries' AND r.record_id = current_setting('apex.mid_entry') THEN
            v_new := (SELECT to_jsonb(je) FROM journal_entries je WHERE entry_id = r.record_id::bigint);
        END IF;
        v_hash := fn_audit_hash(r.log_id, r.entity_name, r.record_id, r.action_type, r.previous_state, v_new, r.executed_by, r.recorded_at, v_prev);
        UPDATE ledger_audit_log SET new_state = v_new, previous_hash = v_prev, current_hash = v_hash WHERE log_id = r.log_id;
        v_prev := v_hash;
    END LOOP;
END $$;
SELECT is_valid AS ok2, head_hash AS new_head FROM fn_verify_audit_chain() \gset
SELECT apex_test.check('T09j', 'LIMIT (expected): a privileged full rewrite passes BOTH verifiers, but the head hash no longer equals the one saved outside the database',
  :'ok2'::boolean AND (SELECT count(*) = 0 FROM fn_verify_ledger_against_audit()) AND :'new_head' <> :'saved_head');
ROLLBACK;

SELECT apex_test.check('T09k', 'after all tampering rolled back the chain verifies again with the original head hash',
  (SELECT is_valid AND head_hash = :'saved_head' FROM fn_verify_audit_chain()));
```

**`tests/07_concurrency.sh`** *(Linux / macOS / Git Bash / WSL)*

```bash
#!/usr/bin/env bash
# 07_concurrency.sh  -- C1..C9: concurrency experiments with pgbench against apexledger_db.
# Run AFTER the SQL tests (needs the apex_test helper schema from 00_helpers.sql). Needs PGHOST/PGPORT/PGUSER (superuser).
set -uo pipefail
DB=apexledger_db
Q="psql -X -q -At -d $DB"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
# pgbench -n (no vacuum), 8 clients, report failures by kind; prints the line with deadlock failures
pgb() { pgbench -n -d "$DB" -c "$1" -j 2 -t "$2" --failures-detailed -f "$3" ${4:+-f "$4"} 2>&1; }
chk() { $Q -c "SELECT apex_test.check('$1', '$2', $3)"; }

# ---------- C1: 8 clients race to spend 1000 with 300-transfers: the row lock lets exactly 3 through
$Q -c "SELECT apex_test.mk('C1-A','cust1@apex.test','PKR',1000), apex_test.mk('C1-B','cust2@apex.test')" >/dev/null
echo "SELECT apex_test.try_transfer('C1-A','C1-B',300);" > $T/c1.sql
pgb 8 5 $T/c1.sql > $T/c1.out
chk C1 "overdraft race, locked procedure: exactly 3 of 40 attempts of 300 succeed; balance 100, never negative" \
    "apex_test.bal('C1-A') = 100 AND (SELECT count(*) FROM v_transfer_edges WHERE from_account = apex_test.acct('C1-A')) = 3"

# ---------- C2: the same race WITHOUT locking (check-then-act on the derived balance): the account is overdrawn
$Q -c "SELECT apex_test.mk('C2-A','cust3@apex.test','PKR',1000), apex_test.mk('C2-B','cust4@apex.test')" >/dev/null
echo "SELECT apex_test.unsafe_transfer('C2-A','C2-B',300);" > $T/c2.sql
pgb 8 3 $T/c2.sql > $T/c2.out
chk C2 "EXPERIMENT, unlocked check-then-act: more than 3 transfers get through and the balance goes negative (overdraft hazard shown)" \
    "apex_test.bal('C2-A') < 0"
$Q -c "SELECT format('       (C2 detail: final balance %s after %s transfers of 300 from an account holding 1000)', apex_test.bal('C2-A'), (SELECT count(*) FROM v_transfer_edges WHERE from_account = apex_test.acct('C2-A')))"

# ---------- C3: bidirectional transfers between the same two accounts, through the real procedure: no deadlock
$Q -c "SELECT apex_test.mk('C3-A','cust5@apex.test','PKR',100000), apex_test.mk('C3-B','cust6@apex.test','PKR',100000)" >/dev/null
echo "SELECT apex_test.try_transfer('C3-A','C3-B',10);" > $T/c3a.sql
echo "SELECT apex_test.try_transfer('C3-B','C3-A',10);" > $T/c3b.sql
pgb 8 50 $T/c3a.sql $T/c3b.sql > $T/c3.out
DL=$(grep -E "number of deadlock failures" $T/c3.out | head -1 | awk '{print $(NF-1)}'); DL=${DL:-0}
chk C3 "400 bidirectional A<->B transfers through sp_execute_transfer: 0 deadlock failures (observed: $DL); money conserved" \
    "$DL = 0 AND apex_test.bal('C3-A') + apex_test.bal('C3-B') = 200000"

# ---------- C4: the lock ORDER is what matters: unordered locking deadlocks, ordered locking does not
$Q -c "SELECT apex_test.mk('C4-A','cust7@apex.test'), apex_test.mk('C4-B','cust8@apex.test')" >/dev/null
echo "SELECT apex_test.lock_pair('C4-A','C4-B',false);" > $T/c4u1.sql
echo "SELECT apex_test.lock_pair('C4-B','C4-A',false);" > $T/c4u2.sql
pgb 8 20 $T/c4u1.sql $T/c4u2.sql > $T/c4u.out
DLU=$(grep -E "number of deadlock failures" $T/c4u.out | head -1 | awk '{print $(NF-1)}'); DLU=${DLU:-0}
echo "SELECT apex_test.lock_pair('C4-A','C4-B',true);" > $T/c4o1.sql
echo "SELECT apex_test.lock_pair('C4-B','C4-A',true);" > $T/c4o2.sql
pgb 8 20 $T/c4o1.sql $T/c4o2.sql > $T/c4o.out
DLO=$(grep -E "number of deadlock failures" $T/c4o.out | head -1 | awk '{print $(NF-1)}'); DLO=${DLO:-0}
chk C4a "EXPERIMENT, locks taken in request order (A,B vs B,A): PostgreSQL detects deadlocks (observed: $DLU)" "$DLU > 0"
chk C4b "locks taken smallest-id first (the rule used by the procedures): 0 deadlocks (observed: $DLO)" "$DLO = 0"

# ---------- C7: daily limit (1000) with single limit 400: only 2 of 40 attempts of 400 may succeed
$Q -c "SELECT apex_test.mk('C7-A','cust9@apex.test','PKR',5000), apex_test.mk('C7-B','cust10@apex.test')" >/dev/null
$Q -c "UPDATE accounts SET single_transfer_limit = 400, daily_transfer_limit = 1000 WHERE account_number = 'C7-A'"
echo "SELECT apex_test.try_transfer('C7-A','C7-B',400);" > $T/c7.sql
pgb 8 5 $T/c7.sql > $T/c7.out
chk C7 "daily limit under concurrency: exactly 2 of 40 concurrent attempts succeed (800 sent, 1200 refused)" \
    "(SELECT count(*) FROM v_transfer_edges WHERE from_account = apex_test.acct('C7-A')) = 2 AND apex_test.bal('C7-A') = 4200"

# ---------- C8: eight clients replay ONE idempotency key: exactly one transfer
$Q -c "SELECT apex_test.mk('C8-A','cust11@apex.test','PKR',1000), apex_test.mk('C8-B','cust12@apex.test')" >/dev/null
echo "SELECT apex_test.try_transfer('C8-A','C8-B',100,'SAME-KEY-C8-0001');" > $T/c8.sql
pgb 8 5 $T/c8.sql > $T/c8.out
chk C8 "40 concurrent requests with the same idempotency key and payload: exactly one transfer, one key row" \
    "apex_test.bal('C8-A') = 900 AND (SELECT count(*) FROM v_transfer_edges WHERE from_account = apex_test.acct('C8-A')) = 1 AND (SELECT count(*) FROM idempotency_keys WHERE idempotency_key = 'SAME-KEY-C8-0001') = 1"

# ---------- C9: eight clients replay ONE deposit idempotency key: exactly one deposit
$Q -c "SELECT apex_test.mk('C9-A','cust13@apex.test')" >/dev/null
echo "SELECT apex_test.dep('C9-A',100,'SAME-KEY-C9-0001');" > $T/c9.sql
pgb 8 5 $T/c9.sql > $T/c9.out
chk C9 "40 concurrent deposits with the same idempotency key and payload: exactly one deposit, balance 100, one key row" \
    "apex_test.bal('C9-A') = 100 AND (SELECT count(*) FROM journal_entries WHERE account_id = apex_test.acct('C9-A')) = 1 AND (SELECT count(*) FROM idempotency_keys WHERE idempotency_key = 'SAME-KEY-C9-0001') = 1"

# ---------- C5 / C6: after ALL of the above, the invariants still hold
chk C5 "after the concurrent run the audit chain verifies, the ledger matches the audit log, and there are no forks (every previous_hash used once)" \
    "(SELECT is_valid FROM fn_verify_audit_chain()) AND (SELECT count(*) = 0 FROM fn_verify_ledger_against_audit()) AND (SELECT count(*) = count(DISTINCT previous_hash) FROM ledger_audit_log)"
chk C6 "after the concurrent run: every transaction is balanced, and customer PKR balances equal vault cash (nothing created or lost)" \
    "NOT EXISTS (SELECT 1 FROM journal_entries GROUP BY transaction_id HAVING sum(CASE entry_type WHEN 'DEBIT' THEN amount ELSE -amount END) <> 0) AND (SELECT sum(balance) FROM v_account_balances WHERE currency_code = 'PKR') = (SELECT sum(CASE entry_type WHEN 'DEBIT' THEN amount ELSE -amount END) FROM journal_entries je JOIN ledger_accounts la USING (ledger_account_id) WHERE la.account_code = '1000-PKR')"
```

**`tests/07_concurrency.ps1`** *(Windows PowerShell native — not yet executed)*

```powershell
# 07_concurrency.ps1  -- C1..C9: concurrency experiments with pgbench on Windows PowerShell.
# Run AFTER the SQL tests (needs apex_test from 00_helpers.sql). Needs PGHOST/PGPORT/PGUSER (superuser).
$ErrorActionPreference = "Continue"
$Db = "apexledger_db"
$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("apex_conc_" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TmpDir | Out-Null

function Write-Sql([string]$Name, [string]$Sql) {
    $Path = Join-Path $TmpDir $Name
    [System.IO.File]::WriteAllText($Path, $Sql + "`n", [System.Text.UTF8Encoding]::new($false))
    return $Path
}
function Q([string]$Sql) { & psql -X -q -w -At -d $Db -c $Sql }
function Chk([string]$Id, [string]$Desc, [string]$Cond) { Q "SELECT apex_test.check('$Id', '$Desc', $Cond)" }
function Get-Deadlocks([string]$Text) {
    if ($Text -match "number of deadlock failures:\s+(\d+)") { return [int]$Matches[1] }
    return 0
}

try {
    # ---------- C1
    Q "SELECT apex_test.mk('C1-A','cust1@apex.test','PKR',1000), apex_test.mk('C1-B','cust2@apex.test')" | Out-Null
    $f = Write-Sql "c1.sql" "SELECT apex_test.try_transfer('C1-A','C1-B',300);"
    & pgbench -n -d $Db -c 8 -j 2 -t 5 --failures-detailed -f $f 2>&1 | Out-Null
    Chk C1 "overdraft race, locked procedure: exactly 3 of 40 attempts of 300 succeed; balance 100, never negative" `
        "apex_test.bal('C1-A') = 100 AND (SELECT count(*) FROM v_transfer_edges WHERE from_account = apex_test.acct('C1-A')) = 3"

    # ---------- C2
    Q "SELECT apex_test.mk('C2-A','cust3@apex.test','PKR',1000), apex_test.mk('C2-B','cust4@apex.test')" | Out-Null
    $f = Write-Sql "c2.sql" "SELECT apex_test.unsafe_transfer('C2-A','C2-B',300);"
    & pgbench -n -d $Db -c 8 -j 2 -t 3 --failures-detailed -f $f 2>&1 | Out-Null
    Chk C2 "EXPERIMENT, unlocked check-then-act: more than 3 transfers get through and the balance goes negative (overdraft hazard shown)" `
        "apex_test.bal('C2-A') < 0"

    # ---------- C3
    Q "SELECT apex_test.mk('C3-A','cust5@apex.test','PKR',100000), apex_test.mk('C3-B','cust6@apex.test','PKR',100000)" | Out-Null
    $fa = Write-Sql "c3a.sql" "SELECT apex_test.try_transfer('C3-A','C3-B',10);"
    $fb = Write-Sql "c3b.sql" "SELECT apex_test.try_transfer('C3-B','C3-A',10);"
    $out = (& pgbench -n -d $Db -c 8 -j 2 -t 50 --failures-detailed -f $fa -f $fb 2>&1) -join "`n"
    $DL = Get-Deadlocks $out
    Chk C3 "400 bidirectional A<->B transfers through sp_execute_transfer: 0 deadlock failures (observed: $DL); money conserved" `
        "$DL = 0 AND apex_test.bal('C3-A') + apex_test.bal('C3-B') = 200000"

    # ---------- C4
    Q "SELECT apex_test.mk('C4-A','cust7@apex.test'), apex_test.mk('C4-B','cust8@apex.test')" | Out-Null
    $fu1 = Write-Sql "c4u1.sql" "SELECT apex_test.lock_pair('C4-A','C4-B',false);"
    $fu2 = Write-Sql "c4u2.sql" "SELECT apex_test.lock_pair('C4-B','C4-A',false);"
    $outU = (& pgbench -n -d $Db -c 8 -j 2 -t 20 --failures-detailed -f $fu1 -f $fu2 2>&1) -join "`n"
    $DLU = Get-Deadlocks $outU
    $fo1 = Write-Sql "c4o1.sql" "SELECT apex_test.lock_pair('C4-A','C4-B',true);"
    $fo2 = Write-Sql "c4o2.sql" "SELECT apex_test.lock_pair('C4-B','C4-A',true);"
    $outO = (& pgbench -n -d $Db -c 8 -j 2 -t 20 --failures-detailed -f $fo1 -f $fo2 2>&1) -join "`n"
    $DLO = Get-Deadlocks $outO
    Chk C4a "EXPERIMENT, locks taken in request order (A,B vs B,A): PostgreSQL detects deadlocks (observed: $DLU)" "$DLU > 0"
    Chk C4b "locks taken smallest-id first (the rule used by the procedures): 0 deadlocks (observed: $DLO)" "$DLO = 0"

    # ---------- C7
    Q "SELECT apex_test.mk('C7-A','cust9@apex.test','PKR',5000), apex_test.mk('C7-B','cust10@apex.test')" | Out-Null
    Q "UPDATE accounts SET single_transfer_limit = 400, daily_transfer_limit = 1000 WHERE account_number = 'C7-A'" | Out-Null
    $f = Write-Sql "c7.sql" "SELECT apex_test.try_transfer('C7-A','C7-B',400);"
    & pgbench -n -d $Db -c 8 -j 2 -t 5 --failures-detailed -f $f 2>&1 | Out-Null
    Chk C7 "daily limit under concurrency: exactly 2 of 40 concurrent attempts succeed (800 sent, 1200 refused)" `
        "(SELECT count(*) FROM v_transfer_edges WHERE from_account = apex_test.acct('C7-A')) = 2 AND apex_test.bal('C7-A') = 4200"

    # ---------- C8
    Q "SELECT apex_test.mk('C8-A','cust11@apex.test','PKR',1000), apex_test.mk('C8-B','cust12@apex.test')" | Out-Null
    $f = Write-Sql "c8.sql" "SELECT apex_test.try_transfer('C8-A','C8-B',100,'SAME-KEY-C8-0001');"
    & pgbench -n -d $Db -c 8 -j 2 -t 5 --failures-detailed -f $f 2>&1 | Out-Null
    Chk C8 "40 concurrent requests with the same idempotency key and payload: exactly one transfer, one key row" `
        "apex_test.bal('C8-A') = 900 AND (SELECT count(*) FROM v_transfer_edges WHERE from_account = apex_test.acct('C8-A')) = 1 AND (SELECT count(*) FROM idempotency_keys WHERE idempotency_key = 'SAME-KEY-C8-0001') = 1"

    # ---------- C9
    Q "SELECT apex_test.mk('C9-A','cust13@apex.test')" | Out-Null
    $f = Write-Sql "c9.sql" "SELECT apex_test.dep('C9-A',100,'SAME-KEY-C9-0001');"
    & pgbench -n -d $Db -c 8 -j 2 -t 5 --failures-detailed -f $f 2>&1 | Out-Null
    Chk C9 "40 concurrent deposits with the same idempotency key and payload: exactly one deposit, balance 100, one key row" `
        "apex_test.bal('C9-A') = 100 AND (SELECT count(*) FROM journal_entries WHERE account_id = apex_test.acct('C9-A')) = 1 AND (SELECT count(*) FROM idempotency_keys WHERE idempotency_key = 'SAME-KEY-C9-0001') = 1"

    # ---------- C5 / C6
    Chk C5 "after the concurrent run the audit chain verifies, the ledger matches the audit log, and there are no forks (every previous_hash used once)" `
        "(SELECT is_valid FROM fn_verify_audit_chain()) AND (SELECT count(*) = 0 FROM fn_verify_ledger_against_audit()) AND (SELECT count(*) = count(DISTINCT previous_hash) FROM ledger_audit_log)"
    Chk C6 "after the concurrent run: every transaction is balanced, and customer PKR balances equal vault cash (nothing created or lost)" `
        "NOT EXISTS (SELECT 1 FROM journal_entries GROUP BY transaction_id HAVING sum(CASE entry_type WHEN 'DEBIT' THEN amount ELSE -amount END) <> 0) AND (SELECT sum(balance) FROM v_account_balances WHERE currency_code = 'PKR') = (SELECT sum(CASE entry_type WHEN 'DEBIT' THEN amount ELSE -amount END) FROM journal_entries je JOIN ledger_accounts la USING (ledger_account_id) WHERE la.account_code = '1000-PKR')"
}
finally {
    Remove-Item -Recurse -Force $TmpDir -ErrorAction SilentlyContinue
}
```

**`tests/08_benchmark_load.sql`**

```sql
-- 08_benchmark_load.sql  -- bulk synthetic data for the EXPLAIN experiments: 500 accounts, 50,000 transfers = 100,000 journal lines
-- RUN ONLY ON A SCRATCH DATABASE:  ./build.sh apexledger_bench && psql -d apexledger_bench -f tests/08_benchmark_load.sql
-- It switches user triggers off (session_replication_role = replica) for speed, so audit rows are NOT written for this data.
\set ON_ERROR_STOP on
SET session_replication_role = replica;
SET client_min_messages = warning;

INSERT INTO accounts (customer_id, ledger_account_id, account_number, account_type)
SELECT (SELECT customer_id FROM customers ORDER BY national_id LIMIT 1 OFFSET (g % 12)),
       (SELECT ledger_account_id FROM ledger_accounts WHERE account_code = '2000-PKR'),
       'B-' || lpad(g::text, 4, '0'), 'CHECKING'
FROM generate_series(1, 500) g;

CREATE TEMP TABLE gen AS
SELECT g AS n, gen_random_uuid() AS tx,
       timestamptz '2026-01-01 00:00+00' + random() * interval '330 days' AS ts,
       1 + floor(random() * 500)::int AS ai, 1 + floor(random() * 500)::int AS bi,
       round((1 + random() * 999)::numeric, 2) AS amt
FROM generate_series(1, 50000) g;
UPDATE gen SET bi = 1 + (ai % 500) WHERE ai = bi;

INSERT INTO transactions (transaction_id, reference_code, transaction_type, description, created_by, created_at)
SELECT tx, 'BENCH-' || n, 'TRANSFER', 'synthetic', (SELECT user_id FROM users WHERE email = 'teller@apex.test'), ts FROM gen;

WITH acc AS (SELECT account_number, account_id, ledger_account_id FROM accounts WHERE account_number LIKE 'B-%')
INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount, created_at)
SELECT g.tx, a.ledger_account_id, a.account_id, 'DEBIT',  g.amt, g.ts FROM gen g JOIN acc a ON a.account_number = 'B-' || lpad(g.ai::text, 4, '0')
UNION ALL
SELECT g.tx, b.ledger_account_id, b.account_id, 'CREDIT', g.amt, g.ts FROM gen g JOIN acc b ON b.account_number = 'B-' || lpad(g.bi::text, 4, '0');

VACUUM (ANALYZE);                                   -- sets the visibility map so index-only scans are possible
SELECT count(*) AS journal_lines, count(DISTINCT transaction_id) AS transactions FROM journal_entries;
```

**`tests/08_benchmark_queries.sql`**

```sql
-- 08_benchmark_queries.sql  -- EXPLAIN (ANALYZE, BUFFERS) experiments on the scratch database apexledger_bench
-- Each experiment runs the query twice (the first run warms the cache; read the second) and is repeated without the index
-- (DROP INDEX is transactional, so ROLLBACK brings the index back).  Record YOUR numbers; do not copy anyone else's.
\set ON_ERROR_STOP on
\pset tuples_only on
SET max_parallel_workers_per_gather = 0;      -- keeps plans comparable and simple
SELECT account_id AS acc FROM journal_entries GROUP BY account_id ORDER BY count(*) DESC LIMIT 1 \gset
SELECT transaction_id AS tx FROM journal_entries WHERE entry_id = 1000 \gset

\echo '=== Q1  account statement for one month: WITH idx_journal_account_created'
EXPLAIN (ANALYZE, BUFFERS) SELECT created_at, entry_type, amount FROM journal_entries
 WHERE account_id = :'acc' AND created_at >= '2026-06-01' AND created_at < '2026-07-01' ORDER BY created_at DESC;
EXPLAIN (ANALYZE, BUFFERS) SELECT created_at, entry_type, amount FROM journal_entries
 WHERE account_id = :'acc' AND created_at >= '2026-06-01' AND created_at < '2026-07-01' ORDER BY created_at DESC;
\echo '=== Q1  the same query WITHOUT the index'
BEGIN;
DROP INDEX idx_journal_account_created;
EXPLAIN (ANALYZE, BUFFERS) SELECT created_at, entry_type, amount FROM journal_entries
 WHERE account_id = :'acc' AND created_at >= '2026-06-01' AND created_at < '2026-07-01' ORDER BY created_at DESC;
EXPLAIN (ANALYZE, BUFFERS) SELECT created_at, entry_type, amount FROM journal_entries
 WHERE account_id = :'acc' AND created_at >= '2026-06-01' AND created_at < '2026-07-01' ORDER BY created_at DESC;
ROLLBACK;

\echo '=== Q2  partition pruning: one month with the date filter vs the same aggregate without it'
EXPLAIN (ANALYZE, BUFFERS) SELECT count(*), sum(amount) FROM journal_entries WHERE created_at >= '2026-06-01' AND created_at < '2026-07-01';
EXPLAIN (ANALYZE, BUFFERS) SELECT count(*), sum(amount) FROM journal_entries WHERE created_at >= '2026-06-01' AND created_at < '2026-07-01';
EXPLAIN (ANALYZE, BUFFERS) SELECT count(*), sum(amount) FROM journal_entries WHERE date_trunc('month', created_at) = '2026-06-01';

\echo '=== Q3  all lines of one transaction (balance trigger, receipt, reversal): WITH idx_journal_transaction'
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM journal_entries WHERE transaction_id = :'tx';
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM journal_entries WHERE transaction_id = :'tx';
\echo '=== Q3  the same query WITHOUT the index'
BEGIN;
DROP INDEX idx_journal_transaction;
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM journal_entries WHERE transaction_id = :'tx';
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM journal_entries WHERE transaction_id = :'tx';
ROLLBACK;
```

**`tests/09_backup_restore.sh`** *(Linux / macOS / Git Bash / WSL)*

```bash
#!/usr/bin/env bash
# 09_backup_restore.sh  -- T12: logical backup and restore into a fresh database, then compare.
# Needs PGHOST/PGPORT/PGUSER (superuser).  The roles apex_owner/apex_app_user/apex_auditor must already exist (cluster-wide objects).
set -uo pipefail
SRC=apexledger_db; DST=apexledger_restored; DUMP=$(mktemp -u).dump
trap 'rm -f "$DUMP"' EXIT
Q="psql -X -q -At"
pg_dump -Fc -d $SRC -f "$DUMP" || { echo "FAIL T12 - pg_dump failed"; exit 1; }
$Q -d postgres -c "DROP DATABASE IF EXISTS $DST" -c "CREATE DATABASE $DST OWNER apex_owner" || { echo "FAIL T12 - could not create $DST"; exit 1; }
pg_restore -d $DST --no-owner --role=apex_owner "$DUMP" 2>&1 | grep -v "^$" | head -5
stats="SELECT (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND NOT c.relispartition)
  || '|' || (SELECT count(*) FROM transactions) || '|' || (SELECT count(*) FROM journal_entries) || '|' || (SELECT count(*) FROM ledger_audit_log)
  || '|' || (SELECT coalesce(sum(balance),0) FROM v_account_balances) || '|' || (SELECT head_hash FROM fn_verify_audit_chain())"
A=$($Q -d $SRC -c "$stats"); B=$($Q -d $DST -c "$stats")
V=$($Q -d $DST -c "SELECT is_valid FROM fn_verify_audit_chain()")
if [ "$A" = "$B" ] && [ "$V" = "t" ]; then R=PASS; else R=FAIL; fi
echo "$R T12 - restored copy has the same 14 tables, row counts, balance total and audit head hash, and its chain verifies ($B)"
$Q -d postgres -c "DROP DATABASE IF EXISTS $DST"
```

**`tests/09_backup_restore.ps1`** *(Windows PowerShell native — not yet executed)*

```powershell
# 09_backup_restore.ps1  -- T12: logical backup and restore into a fresh database on Windows PowerShell.
$ErrorActionPreference = "Continue"
$Src = "apexledger_db"
$Dst = "apexledger_restored"
$Dump = Join-Path ([System.IO.Path]::GetTempPath()) ("apex_" + [System.Guid]::NewGuid().ToString("N") + ".dump")

$StatsQuery = @"
SELECT (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND NOT c.relispartition)
  || '|' || (SELECT count(*) FROM transactions) || '|' || (SELECT count(*) FROM journal_entries) || '|' || (SELECT count(*) FROM ledger_audit_log)
  || '|' || (SELECT coalesce(sum(balance),0) FROM v_account_balances) || '|' || (SELECT head_hash FROM fn_verify_audit_chain())
"@

function Scalar([string]$Db, [string]$Sql) { "$(& psql -X -q -w -At -d $Db -c $Sql)".Trim() }   # null-safe

try {
    & pg_dump -Fc -d $Src -f $Dump
    if ($LASTEXITCODE -ne 0) { Write-Output "FAIL T12 - pg_dump failed (exit $LASTEXITCODE)"; return }
    & psql -X -q -w -At -d postgres -c "DROP DATABASE IF EXISTS $Dst" -c "CREATE DATABASE $Dst OWNER apex_owner" | Out-Null
    if ($LASTEXITCODE -ne 0) { Write-Output "FAIL T12 - could not create $Dst (exit $LASTEXITCODE)"; return }
    $RestoreLog = & pg_restore -d $Dst --no-owner --role=apex_owner $Dump 2>&1     # read ALL output; never cut the pipe early
    if ($LASTEXITCODE -ne 0) { Write-Host "pg_restore exit code $LASTEXITCODE (the comparison below decides):"; $RestoreLog | Select-Object -First 5 | ForEach-Object { Write-Host "$_" } }

    $A = Scalar $Src $StatsQuery
    $B = Scalar $Dst $StatsQuery
    $V = Scalar $Dst "SELECT is_valid FROM fn_verify_audit_chain()"

    $Res = if ($A -ne "" -and $A -eq $B -and $V -eq "t") { "PASS" } else { "FAIL" }
    Write-Output "$Res T12 - restored copy has the same 14 tables, row counts, balance total and audit head hash, and its chain verifies ($B)"
}
finally {
    & psql -X -q -w -At -d postgres -c "DROP DATABASE IF EXISTS $Dst" | Out-Null
    Remove-Item -Force $Dump -ErrorAction SilentlyContinue
}
```

**`tests/concurrency_async.py`**

```python
"""concurrency_async.py - OPTIONAL Python/asyncio version of experiment C1 (the proposal names asyncio/pytest).
Needs a database WITH demo funds (sql/08_demo_funds.sql).  ACC-0005 holds 100,000: ten concurrent transfers of 30,000
must let exactly 3 through (balance 10,000) - never an overdraft.
Run:  APEX_DSN=postgresql://apex_app_user:change_me_app@localhost:5432/apexledger_db python tests/concurrency_async.py"""
import asyncio, os, uuid
import asyncpg

DSN = os.environ.get("APEX_DSN", "postgresql://apex_app_user:change_me_app@localhost:5432/apexledger_db")

async def one(pool, sender, receiver, owner):
    async with pool.acquire() as c:
        try:
            await c.fetchrow("CALL sp_execute_transfer($1, $2, 30000, $3, $4, '', NULL)", sender, receiver, owner, str(uuid.uuid4()))
            return "OK"
        except asyncpg.exceptions.RaiseError as e:
            return str(e).split(":")[0]

async def main():
    pool = await asyncpg.create_pool(DSN, min_size=10, max_size=10)
    async with pool.acquire() as c:
        row = await c.fetchrow("""SELECT s.account_id AS s, r.account_id AS r, cu.user_id AS u
                                  FROM accounts s JOIN customers cu ON cu.customer_id = s.customer_id,
                                       accounts r
                                  WHERE s.account_number = 'ACC-0005' AND r.account_number = 'ACC-0006'""")
        results = await asyncio.gather(*[one(pool, row["s"], row["r"], row["u"]) for _ in range(10)])
        bal = await c.fetchval("SELECT fn_account_balance($1)", row["s"])
    ok = results.count("OK")
    print(f"results: {sorted(results)}  final balance: {bal}")
    print(("PASS" if ok == 3 and bal == 10000 else "FAIL"), "C1-async - exactly 3 of 10 concurrent transfers succeed; balance 10000.00")
    await pool.close()

asyncio.run(main())
```


## Appendix C. API and dashboard

**`api/requirements.txt`**

```text
fastapi>=0.110
uvicorn>=0.29
asyncpg>=0.29
httpx>=0.27
```

**`api/db.py`**

```python
"""db.py - connection pool and error mapping. The API holds NO financial logic: it only calls stored procedures."""
import os
import asyncpg
from fastapi import HTTPException

DSN = os.environ.get("APEX_DSN", "postgresql://apex_app_user:change_me_app@localhost:5432/apexledger_db")
pool: asyncpg.Pool | None = None

# business-error code (text before ':' in the RAISE message) -> HTTP status
HTTP_STATUS = {
    "INVALID_AMOUNT": 422, "SELF_TRANSFER": 422, "CURRENCY_MISMATCH": 422, "IDEMPOTENCY_KEY_REQUIRED": 422,
    "NOT_AUTHORIZED": 403,
    "ACCOUNT_NOT_FOUND": 404, "TRANSACTION_NOT_FOUND": 404,
    "ACCOUNT_NOT_ACTIVE": 409, "INSUFFICIENT_FUNDS": 409, "LIMIT_EXCEEDED": 409, "IDEMPOTENCY_KEY_REUSED": 409,
    "NOT_REVERSIBLE": 409, "REVERSAL_WOULD_OVERDRAW": 409, "INVALID_STATE_CHANGE": 409, "LEDGER_IMBALANCE": 409,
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
```

**`api/main.py`**

```python
"""main.py - the 8 endpoints (deposits and transfers both require an Idempotency-Key header). Run:  APEX_DSN=... python -m uvicorn main:app --port 8000   (from the api/ folder)
There is no login: the caller names the acting user's e-mail and the DATABASE decides, by role, whether that user may act."""
import json
from contextlib import asynccontextmanager
from decimal import Decimal
from uuid import UUID
from fastapi import FastAPI, Header, HTTPException, Query
from pydantic import BaseModel, Field
import db


@asynccontextmanager
async def lifespan(app):
    await db.start()
    yield
    await db.stop()


app = FastAPI(title="ApexLedger API", lifespan=lifespan)


class DepositIn(BaseModel):
    account_number: str
    amount: Decimal = Field(gt=0)
    acting_user_email: str
    description: str = "Cash deposit"


class TransferIn(BaseModel):
    sender_account: str
    receiver_account: str
    amount: Decimal = Field(gt=0)
    acting_user_email: str
    description: str = ""


class ReverseIn(BaseModel):
    reason: str
    acting_user_email: str


@app.get("/api/v1/accounts")
async def list_accounts():
    async with db.pool.acquire() as c:
        rows = await c.fetch("SELECT account_number, full_name, currency_code, status, balance FROM v_account_balances ORDER BY account_number")
    return [{**dict(r), "balance": str(r["balance"])} for r in rows]


@app.get("/api/v1/accounts/{number}/statement")
async def statement(number: str, days: int = Query(31, ge=1, le=366)):
    """Always filtered by date, so PostgreSQL can prune partitions and use idx_journal_account_created."""
    async with db.pool.acquire() as c:
        aid = await db.account_id(c, number)
        rows = await c.fetch(
            """SELECT je.created_at, je.entry_type, je.amount, t.transaction_type, t.reference_code, t.transaction_id
               FROM journal_entries je JOIN transactions t USING (transaction_id)
               WHERE je.account_id = $1 AND je.created_at >= now() - make_interval(days => $2)
               ORDER BY je.created_at DESC""", aid, days)
        bal = await c.fetchval("SELECT fn_account_balance($1)", aid)
    return {"account_number": number, "balance": str(bal),
            "lines": [{**dict(r), "amount": str(r["amount"]), "transaction_id": str(r["transaction_id"]),
                       "created_at": r["created_at"].isoformat()} for r in rows]}


async def current_status(c, tx_id) -> str:
    """The CURRENT status of a transaction (POSTED or REVERSED). Used by every idempotent response so that a replay of a
    request whose transaction was reversed later says REVERSED, not a stale POSTED."""
    return await c.fetchval("SELECT status FROM transactions WHERE transaction_id = $1", tx_id)


@app.post("/api/v1/deposits", status_code=201)
async def deposit(body: DepositIn, idempotency_key: str = Header(..., alias="Idempotency-Key", min_length=8)):
    """Idempotent like transfers: the key is reserved by the database inside the deposit transaction.
    A replay (same key, same payload) returns the original transaction and posts nothing; same key with another payload -> 409."""
    async with db.pool.acquire() as c:
        try:
            r = await c.fetchrow("CALL sp_deposit_funds($1, $2, $3, $4, $5, NULL)", await db.account_id(c, body.account_number),
                                 body.amount, await db.user_id(c, body.acting_user_email), idempotency_key, body.description)
            tx = r["p_transaction_id"]
            return {"transaction_id": str(tx), "status": await current_status(c, tx)}
        except Exception as e:
            if isinstance(e, HTTPException):
                raise
            raise db.to_http(e)


@app.post("/api/v1/transfers")
async def transfer(body: TransferIn, idempotency_key: str = Header(..., alias="Idempotency-Key", min_length=8)):
    async with db.pool.acquire() as c:
        try:
            r = await c.fetchrow("CALL sp_execute_transfer($1, $2, $3, $4, $5, $6, NULL)",
                                 await db.account_id(c, body.sender_account), await db.account_id(c, body.receiver_account),
                                 body.amount, await db.user_id(c, body.acting_user_email), idempotency_key, body.description)
            tx = r["p_transaction_id"]
            return {"transaction_id": str(tx), "status": await current_status(c, tx)}
        except Exception as e:
            if isinstance(e, HTTPException):
                raise
            raise db.to_http(e)


@app.post("/api/v1/transfers/{tx_id}/reverse")
async def reverse(tx_id: UUID, body: ReverseIn):
    async with db.pool.acquire() as c:
        try:
            r = await c.fetchrow("CALL sp_reverse_transaction($1, $2, $3, NULL)", tx_id, body.reason,
                                 await db.user_id(c, body.acting_user_email))
        except Exception as e:
            if isinstance(e, HTTPException):
                raise
            raise db.to_http(e)
    return {"reversal_transaction_id": str(r["p_reversal_transaction_id"])}


@app.post("/api/v1/fraud/scan")
async def fraud_scan():
    async with db.pool.acquire() as c:
        rows = await c.fetch("SELECT rule_code, alerts_recorded FROM fn_scan_fraud_rules()")
    return [dict(r) for r in rows]


@app.get("/api/v1/fraud/alerts")
async def fraud_alerts(status: str | None = None):
    async with db.pool.acquire() as c:
        rows = await c.fetch(
            """SELECT a.alert_id, r.rule_code, r.severity, ac.account_number, a.transaction_id, t.status AS transaction_status, a.alert_status, a.evidence_data::text AS evidence, a.detected_at
               FROM fraud_alerts a JOIN fraud_rules r USING (rule_id) JOIN accounts ac USING (account_id)
               JOIN transactions t USING (transaction_id)
               WHERE ($1::text IS NULL OR a.alert_status = $1) ORDER BY a.alert_id DESC LIMIT 200""", status)
    return [{**dict(r), "transaction_id": str(r["transaction_id"]), "evidence": json.loads(r["evidence"]),
             "detected_at": r["detected_at"].isoformat()} for r in rows]


@app.get("/api/v1/audit/verify")
async def audit_verify():
    async with db.pool.acquire() as c:
        chain = await c.fetchrow("SELECT is_valid, total_records, broken_log_id, error_message, head_hash FROM fn_verify_audit_chain()")
        ledger = await c.fetch("SELECT entry_id, problem FROM fn_verify_ledger_against_audit() LIMIT 100")
    return {"chain": dict(chain), "ledger_problems": [dict(r) for r in ledger]}
```

**`api/smoke_test.py`**

```python
"""smoke_test.py - 15 end-to-end checks of the API against a freshly built, UNFUNDED apexledger_db.
Run from api/:  APEX_DSN=postgresql://apex_app_user:change_me_app@localhost:5432/apexledger_db python smoke_test.py"""
import uuid
from fastapi.testclient import TestClient
from main import app

results = []
def check(name, ok):
    results.append(ok); print(("PASS " if ok else "FAIL ") + name)

with TestClient(app) as c:
    P = "/api/v1"
    r = c.get(f"{P}/accounts"); check("A1 list accounts (13 seeded)", r.status_code == 200 and len(r.json()) == 13)
    dkey = str(uuid.uuid4())
    dbody = {"account_number": "ACC-0001", "amount": "1000.00", "acting_user_email": "teller@apex.test"}
    r = c.post(f"{P}/deposits", json=dbody, headers={"Idempotency-Key": dkey})
    check("A2 teller deposits 1000", r.status_code == 201 and "transaction_id" in r.json() and r.json()["status"] == "POSTED")
    dep_tx = r.json()["transaction_id"]
    r = c.post(f"{P}/deposits", json={"account_number": "ACC-0001", "amount": "5.00", "acting_user_email": "cust1@apex.test"},
               headers={"Idempotency-Key": str(uuid.uuid4())})
    check("A3 customer deposit -> 403 NOT_AUTHORIZED", r.status_code == 403 and r.json()["detail"]["code"] == "NOT_AUTHORIZED")
    key = str(uuid.uuid4())
    body = {"sender_account": "ACC-0001", "receiver_account": "ACC-0002", "amount": "300.00", "acting_user_email": "cust1@apex.test", "description": "rent"}
    r1 = c.post(f"{P}/transfers", json=body, headers={"Idempotency-Key": key})
    check("A4 transfer 300 -> 200", r1.status_code == 200 and r1.json()["status"] == "POSTED")
    r2 = c.post(f"{P}/transfers", json=body, headers={"Idempotency-Key": key})
    check("A5 retry with same key returns the SAME transaction id", r2.status_code == 200 and r2.json()["transaction_id"] == r1.json()["transaction_id"])
    r = c.post(f"{P}/transfers", json={**body, "amount": "301.00"}, headers={"Idempotency-Key": key})
    check("A6 same key, different payload -> 409 IDEMPOTENCY_KEY_REUSED", r.status_code == 409 and r.json()["detail"]["code"] == "IDEMPOTENCY_KEY_REUSED")
    r = c.post(f"{P}/transfers", json=body)
    check("A7 missing Idempotency-Key header -> 422", r.status_code == 422)
    r = c.post(f"{P}/transfers", json={**body, "amount": "5000.00"}, headers={"Idempotency-Key": str(uuid.uuid4())})
    check("A8 insufficient funds -> 409", r.status_code == 409 and r.json()["detail"]["code"] == "INSUFFICIENT_FUNDS")
    r = c.post(f"{P}/transfers", json={**body, "receiver_account": "ACC-USD1"}, headers={"Idempotency-Key": str(uuid.uuid4())})
    check("A9 currency mismatch -> 422", r.status_code == 422 and r.json()["detail"]["code"] == "CURRENCY_MISMATCH")
    r = c.get(f"{P}/accounts/ACC-0001/statement")
    check("A10 statement shows balance 700.00 and 2 lines", r.status_code == 200 and r.json()["balance"] == "700.00" and len(r.json()["lines"]) == 2)
    r = c.post(f"{P}/transfers/{r1.json()['transaction_id']}/reverse", json={"reason": "dispute", "acting_user_email": "cust1@apex.test"})
    check("A11 customer may not reverse -> 403", r.status_code == 403)
    r = c.post(f"{P}/transfers/{r1.json()['transaction_id']}/reverse", json={"reason": "dispute", "acting_user_email": "admin@apex.test"})
    check("A12 admin reverses -> 200", r.status_code == 200 and "reversal_transaction_id" in r.json())
    r = c.post(f"{P}/fraud/scan"); check("A13 fraud scan runs", r.status_code == 200 and {x["rule_code"] for x in r.json()} == {"VELOCITY_BURST", "LAYERING_CHAIN"})
    r = c.get(f"{P}/fraud/alerts"); check("A14 alerts endpoint answers", r.status_code == 200 and isinstance(r.json(), list))
    r = c.get(f"{P}/audit/verify")
    check("A15 audit verification: chain intact, no ledger problems", r.status_code == 200 and r.json()["chain"]["is_valid"] and r.json()["ledger_problems"] == [])
    # ---- v3.3: deposit idempotency, replay status, fraud alerts expose the transaction status -----------------
    r = c.post(f"{P}/deposits", json=dbody, headers={"Idempotency-Key": dkey})
    check("A16 deposit replay (same key, same payload) -> 201, SAME transaction id", r.status_code == 201 and r.json()["transaction_id"] == dep_tx)
    r = c.get(f"{P}/accounts/ACC-0001/statement")
    check("A17 the replayed deposit was posted only once (1000 deposit - 300 transfer + 300 reversal = 1000.00, 3 lines)", r.json()["balance"] == "1000.00" and len(r.json()["lines"]) == 3)
    r = c.post(f"{P}/deposits", json={**dbody, "amount": "1001.00"}, headers={"Idempotency-Key": dkey})
    check("A18 deposit: same key, different payload -> 409 IDEMPOTENCY_KEY_REUSED", r.status_code == 409 and r.json()["detail"]["code"] == "IDEMPOTENCY_KEY_REUSED")
    r = c.post(f"{P}/deposits", json=dbody)
    check("A19 deposit without Idempotency-Key header -> 422", r.status_code == 422)
    r = c.post(f"{P}/transfers", json=body, headers={"Idempotency-Key": key})
    check("A20 transfer replay AFTER the reversal returns the same id with status REVERSED (nothing re-posted)",
          r.status_code == 200 and r.json()["transaction_id"] == r1.json()["transaction_id"] and r.json()["status"] == "REVERSED")
    r = c.post(f"{P}/transfers", json={**body, "acting_user_email": "teller@apex.test"}, headers={"Idempotency-Key": dkey})
    check("A21 a key the teller already used for a deposit cannot be reused by the teller for a transfer -> 409", r.status_code == 409 and r.json()["detail"]["code"] == "IDEMPOTENCY_KEY_REUSED")
    r = c.post(f"{P}/deposits", json=dbody, headers={"Idempotency-Key": "short"})
    check("A22 deposit with a key shorter than 8 characters -> 422", r.status_code == 422)
    r = c.get(f"{P}/fraud/alerts")
    check("A23 every alert row carries its transaction's current status", r.status_code == 200 and all(a["transaction_status"] in ("POSTED", "REVERSED") for a in r.json()))
print(f"{sum(results)}/{len(results)} passed")
```

**`ui/requirements.txt`**

```text
streamlit>=1.52
requests>=2.31
```

**`ui/app.py`**

```python
"""app.py - ApexLedger demonstration dashboard.  Run:  APEX_API=http://localhost:8000 streamlit run app.py
Three tabs only: Transfer, Fraud, Audit.  All logic lives in the database; this page just calls the API."""
import os
import uuid
import requests
import streamlit as st

API = os.environ.get("APEX_API", "http://localhost:8000") + "/api/v1"
st.set_page_config(page_title="ApexLedger", layout="wide")
st.title("ApexLedger - demonstration dashboard")


def call(method, path, **kw):
    try:
        r = requests.request(method, API + path, timeout=30, **kw)
        return r.status_code, r.json()
    except Exception as e:                                           # API not running, etc.
        return 0, {"detail": {"code": "API_UNREACHABLE", "message": str(e)}}


def show_error(code, body):
    d = body.get("detail", body)
    st.error(f"{code}: {d.get('code', '')} - {d.get('message', d)}" if isinstance(d, dict) else f"{code}: {d}")


tab_transfer, tab_fraud, tab_audit = st.tabs(["Transfer", "Fraud", "Audit"])

with tab_transfer:
    code, accounts = call("GET", "/accounts")
    if code != 200:
        show_error(code, accounts)
        accounts = []
    st.subheader("Accounts and derived balances")
    accounts_box = st.empty()
    accounts_box.dataframe(accounts, width="stretch")
    numbers = [a["account_number"] for a in accounts] or [""]
    users = ["cust1@apex.test", "cust2@apex.test"] + [f"cust{i}@apex.test" for i in range(3, 14)] + [
        "teller@apex.test", "admin@apex.test", "compliance@apex.test"
    ]
    refreshed = False

    left, right = st.columns(2)
    with left:
        st.subheader("Transfer")
        sender = st.selectbox("From", numbers, key="from")
        receiver = st.selectbox("To", numbers, index=min(1, len(numbers) - 1), key="to")
        amount = st.number_input("Amount", min_value=0.01, value=100.00, step=10.00, format="%.2f")
        actor = st.selectbox("Acting as", users, key="actor")
        if "idem" not in st.session_state:
            st.session_state.idem = str(uuid.uuid4())
        st.caption(f"Idempotency key for this form: {st.session_state.idem}  (press Send twice to see the duplicate suppressed)")
        if st.button("Send"):
            code, body = call("POST", "/transfers", headers={"Idempotency-Key": st.session_state.idem},
                              json={"sender_account": sender, "receiver_account": receiver, "amount": f"{amount:.2f}", "acting_user_email": actor})
            if code == 200:
                st.success(f"Transaction {body['transaction_id']} ({body['status']})")
                refreshed = True
            else:
                show_error(code, body)
        if st.button("New idempotency key"):
            st.session_state.idem = str(uuid.uuid4())
            st.rerun()
    with right:
        st.subheader("Deposit (teller)")
        d_acc = st.selectbox("Account", numbers, key="dacc")
        d_amt = st.number_input("Deposit amount", min_value=0.01, value=1000.00, step=100.00, format="%.2f")
        if "didem" not in st.session_state:
            st.session_state.didem = str(uuid.uuid4())
        st.caption(f"Idempotency key for this deposit form: {st.session_state.didem}")
        if st.button("Deposit"):
            code, body = call("POST", "/deposits", headers={"Idempotency-Key": st.session_state.didem},
                              json={"account_number": d_acc, "amount": f"{d_amt:.2f}", "acting_user_email": "teller@apex.test"})
            if code == 201:
                st.success(f"Transaction {body['transaction_id']} ({body['status']})")
                refreshed = True
            else:
                show_error(code, body)
        if st.button("New deposit key"):
            st.session_state.didem = str(uuid.uuid4())
            st.rerun()

    with st.expander("Account statement & transaction reversal"):
        st_acc = st.selectbox("Statement account", numbers, key="stmt_acc")
        if st.button("Load statement"):
            scode, sbody = call("GET", f"/accounts/{st_acc}/statement?days=31")
            if scode == 200:
                st.caption(f"Derived balance: {sbody['balance']}")
                st.dataframe(sbody["lines"], width="stretch")
            else:
                show_error(scode, sbody)
        rev_tx = st.text_input("Transaction ID to reverse", key="rev_tx")
        rev_reason = st.text_input("Reversal reason", value="Customer dispute", key="rev_reason")
        rev_actor = st.selectbox("Authorized by", ["admin@apex.test", "compliance@apex.test", "teller@apex.test"], key="rev_actor")
        if st.button("Reverse transaction"):
            rcode, rbody = call("POST", f"/transfers/{rev_tx.strip()}/reverse",
                                json={"reason": rev_reason, "acting_user_email": rev_actor})
            if rcode == 200:
                st.success(f"Reversal {rbody['reversal_transaction_id']}")
                refreshed = True
            else:
                show_error(rcode, rbody)

    if refreshed:
        rc, new_accounts = call("GET", "/accounts")
        if rc == 200:
            accounts_box.dataframe(new_accounts, width="stretch")

with tab_fraud:
    if st.button("Run fraud scan"):
        code, body = call("POST", "/fraud/scan")
        st.write(body) if code == 200 else show_error(code, body)
    code, alerts = call("GET", "/fraud/alerts")
    if code == 200:
        st.dataframe([{k: v for k, v in a.items() if k != "evidence"} for a in alerts], width="stretch")
        for a in alerts[:10]:
            with st.expander(f"Alert {a['alert_id']} - {a['rule_code']} - {a['account_number']}"):
                st.json(a["evidence"])
    else:
        show_error(code, alerts)

with tab_audit:
    if st.button("Verify audit chain"):
        code, body = call("GET", "/audit/verify")
        if code != 200:
            show_error(code, body)
        else:
            chain = body["chain"]
            (st.success if chain["is_valid"] else st.error)(f"{chain['error_message']}  (records: {chain['total_records']}, broken log_id: {chain['broken_log_id']})")
            st.code(f"head hash (copy this somewhere outside the database): {chain['head_hash']}")
            st.write("Ledger vs audit log:", "no problems" if not body["ledger_problems"] else body["ledger_problems"])
```

**`ui/ui_test.py`**

```python
"""ui_test.py - 5 headless checks with Streamlit's AppTest (no browser).
Needs the API running on APEX_API (default :8000) and a database WITH the demo funds (sql/08_demo_funds.sql): ACC-0001 sends to ACC-0002 as cust1."""
import os
from streamlit.testing.v1 import AppTest

UI_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "app.py")
res = []
def check(n, ok): res.append(ok); print(("PASS " if ok else "FAIL ") + n)

at = AppTest.from_file(UI_FILE, default_timeout=30).run()
check("U1 page renders three tabs without exception", not at.exception and [t.label for t in at.tabs] == ["Transfer", "Fraud", "Audit"])
at.session_state["idem"] = "UI-TEST-KEY-0001"
[b for b in at.button if b.label == "Send"][0].click().run()
first = [x.value for x in at.success]
check("U2 Send posts a transfer through the API and shows its transaction id", not at.exception and len(first) == 1 and first[0].startswith("Transaction "))
[b for b in at.button if b.label == "Send"][0].click().run()
second = [x.value for x in at.success]
check("U3 pressing Send again with the same key shows the SAME transaction id (duplicate suppressed)", not at.exception and second == first)
[b for b in at.button if b.label == "Verify audit chain"][0].click().run()
check("U4 audit tab verifies the chain and shows a green result", not at.exception and any("Chain intact" in s.value for s in at.success))
at.session_state["didem"] = "UI-TEST-DEPKEY-0001"
[b for b in at.button if b.label == "Deposit"][0].click().run()
d1 = [x.value for x in at.success]
[b for b in at.button if b.label == "Deposit"][0].click().run()
d2 = [x.value for x in at.success]
check("U5 pressing Deposit twice with the same key shows the SAME transaction id (deposit idempotency)",
      not at.exception and len(d1) == 1 and d1[0].startswith("Transaction ") and "(POSTED)" in d1[0] and d2 == d1)
print(f"{sum(res)}/{len(res)} passed")
```


## Appendix D. Setup and running

**Linux / macOS / Git Bash / WSL.** `export PGHOST=localhost PGPORT=5432 PGUSER=postgres`, then `./build.sh` (rebuilds `apexledger_db`) and `./run_all.sh`. `./build.sh apexledger_bench` builds a scratch copy for the benchmark.

**`build.sh`**

```bash
#!/usr/bin/env bash
# build.sh [dbname]  -- rebuild the database from scratch.  Needs PGHOST/PGPORT/PGUSER of a superuser.
# With no argument it builds apexledger_db; with a name (e.g. apexledger_bench) it builds a scratch copy.
set -euo pipefail
cd "$(dirname "$0")/sql"
DB="${1:-apexledger_db}"
PSQL="psql -X -q -v ON_ERROR_STOP=1"
$PSQL -d postgres -v dbname="$DB" -f 01_roles_db.sql
for f in 02_schema 03_triggers 04_routines 05_fraud_audit_fns 06_security 07_seed; do
  $PSQL -d "$DB" -f "$f.sql"
done
echo "built $DB"
```

**`run_all.sh`**

```bash
#!/usr/bin/env bash
# run_all.sh  -- rebuild apexledger_db, then run every automated test; prints PASS/FAIL lines and a summary.
# Needs PGHOST/PGPORT/PGUSER of a superuser (e.g. export PGUSER=postgres).
set -uo pipefail
cd "$(dirname "$0")"
PSQL="psql -X -q -d apexledger_db"
./build.sh apexledger_db > /dev/null || { echo "ERROR: build failed"; exit 1; }
$PSQL -v ON_ERROR_STOP=1 -f tests/00_helpers.sql || { echo "ERROR: helper schema failed"; exit 1; }
OUT=$(mktemp); trap 'rm -f "$OUT"' EXIT
{
  for f in 01_structure 02_money 03_commit_checks 04_immutability_security 05_fraud 06_audit; do
    $PSQL -f tests/$f.sql 2>&1 | grep -E '^(PASS|FAIL)'
  done
  bash tests/07_concurrency.sh 2>&1 | grep -E '^(PASS|FAIL)'
  bash tests/09_backup_restore.sh 2>&1 | grep -E '^(PASS|FAIL)'
} | tee "$OUT"
PASS=$(grep -c '^PASS' "$OUT" || true); FAIL=$(grep -c '^FAIL' "$OUT" || true)
echo "SUMMARY: $PASS PASS, $FAIL FAIL"
[ "$FAIL" -eq 0 ] && [ "$PASS" -gt 0 ]          # exit code 1 if anything failed or nothing passed
```

**Windows native (PowerShell — no Git Bash or WSL required).** Install PostgreSQL 16 (the installer includes `psql`, `pgbench`, `pg_dump`, `pg_restore`) and add `C:\Program Files\PostgreSQL\16\bin` to `PATH`.

**One-time authentication setup (Windows).** The test file `tests\04_immutability_security.sql` switches sessions with `\c apexledger_db apex_app_user` and `\c apexledger_db apex_auditor`, and `pgbench`, `pg_dump` and `pg_restore` connect repeatedly, so every login must work **without a password prompt**. On Windows the standard way is the password file `%APPDATA%\postgresql\pgpass.conf` (that folder does not exist on a fresh installation). `setup_pgpass.ps1` creates it:

* it creates the folder if needed and writes the file as **ASCII, not UTF-16** (PowerShell 5.1's `>` operator writes UTF-16, which libpq silently ignores);
* it asks for the `postgres` superuser password with hidden input and never prints or stores it anywhere else, adds the three `apex_*` demo role passwords (classroom placeholders that `01_roles_db.sql` also uses; change both together for anything real), escapes `\` and `:` in passwords, and replaces only its own entries when re-run;
* the host and port written to the file come from `$env:PGHOST` (default `localhost`) and `$env:PGPORT` (default `5432`; the installer picks 5433 if another PostgreSQL already owns 5432). **The scripts and the file must use the same host name**: an entry for `localhost` is not used for `127.0.0.1`;
* it finishes with a non-interactive login test of the superuser. `build.ps1` and `run_all.ps1` use `psql -w` (never prompt) and, before running tests, check that `apex_app_user` and `apex_auditor` can log in; a missing entry therefore gives a clear message instead of a hung window. `pgpass.conf` permissions are not checked by libpq on Windows.

If PowerShell refuses to run scripts, allow them for the current window only: `Set-ExecutionPolicy -Scope Process Bypass`. Put `PGHOST`, `PGPORT` and `PGUSER` in the session (`$env:PGHOST="localhost"; $env:PGPORT="5432"; $env:PGUSER="postgres"`), then run `.\setup_pgpass.ps1` once, then `.\build.ps1` and `.\run_all.ps1`.

**Encoding and locale.** `01_roles_db.sql` creates the database with `ENCODING 'UTF8' TEMPLATE template0`. Using `template0` avoids inheriting a non-UTF8 `template1` (the typical Windows `WIN1252` case); its preflight stops with a message if the server is older than 16 or, on a non-Windows cluster, if the locale cannot host UTF8. All project files are ASCII, so the console code page does not matter. Git users: `.gitattributes` keeps `*.sh`, `*.sql` and `*.py` as LF so Bash scripts do not break on Windows checkouts.

**`setup_pgpass.ps1`** *(not yet executed)*

```powershell
# setup_pgpass.ps1 -- one-time Windows setup: lets psql / pgbench / pg_dump log in WITHOUT a password prompt.
#   * creates %APPDATA%\postgresql\ if it does not exist, and pgpass.conf inside it (or the file named by $env:PGPASSFILE)
#   * asks for the postgres superuser password (hidden input; it is never printed and never stored in the repository)
#   * adds the three demo role passwords from sql\01_roles_db.sql (classroom placeholders, change them for anything real)
#   * safe to re-run: it replaces only its own entries (same host:port:*:user) and keeps every other line
# Needs the same host/port the scripts use: $env:PGHOST (default localhost) and $env:PGPORT (default 5432).
param([string]$SuperUser = "postgres")
$ErrorActionPreference = "Stop"
$HostName = if ($env:PGHOST) { $env:PGHOST } else { "localhost" }
$Port     = if ($env:PGPORT) { $env:PGPORT } else { "5432" }
$File     = if ($env:PGPASSFILE) { $env:PGPASSFILE } else { Join-Path $env:APPDATA "postgresql\pgpass.conf" }

$Secure = Read-Host -Prompt "Password of PostgreSQL user '$SuperUser' (input hidden)" -AsSecureString
$Bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($Secure)
try { $SuperPw = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($Bstr) }
finally { [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($Bstr) }
if ([string]::IsNullOrEmpty($SuperPw)) { Write-Host "ERROR: empty password, nothing written."; exit 1 }

function Esc([string]$s) { $s.Replace('\', '\\').Replace(':', '\:') }       # pgpass escaping: \ and :
$Entries = [ordered]@{
    $SuperUser     = $SuperPw
    "apex_owner"   = "change_me_owner"
    "apex_app_user" = "change_me_app"
    "apex_auditor" = "change_me_auditor"
}
$Dir = Split-Path -Parent $File
if (-not (Test-Path $Dir)) { New-Item -ItemType Directory -Path $Dir -Force | Out-Null }

$Keep = @()
if (Test-Path $File) {
    $Mine = @($Entries.Keys | ForEach-Object { "{0}:{1}:*:{2}:" -f $HostName, $Port, $_ })
    $Keep = @(Get-Content -Path $File | Where-Object { $l = $_; $l.Trim() -ne "" -and -not ($Mine | Where-Object { $l.StartsWith($_) }) })
}
$New = foreach ($k in $Entries.Keys) { "{0}:{1}:*:{2}:{3}" -f $HostName, $Port, $k, (Esc $Entries[$k]) }
$Text = (($Keep + $New) -join "`r`n") + "`r`n"
# ASCII, no BOM: PowerShell 5.1 redirection (>) would write UTF-16 and libpq would silently ignore the file
[System.IO.File]::WriteAllText($File, $Text, [System.Text.ASCIIEncoding]::new())
Write-Host "Wrote $($New.Count) entries for ${HostName}:${Port} to $File (passwords not shown)."

# self-check, non-interactive (-w): the superuser must now be able to connect
$env:PGPASSFILE = $File
& psql -X -q -w -At -h $HostName -p $Port -U $SuperUser -d postgres -c "SELECT 'superuser login OK'" 
if ($LASTEXITCODE -ne 0) { Write-Host "Superuser login failed: check the password, host and port (PostgreSQL may be listening on another port, e.g. 5433)."; exit 1 }
Write-Host "The three apex_* roles are created later by build.ps1; run .\run_all.ps1 afterwards (it re-checks their logins)."
```

**`.gitattributes`**

```text
*.sh text eol=lf
*.sql text eol=lf
*.py text eol=lf
*.ps1 text eol=crlf
```

**`build.ps1`** *(not yet executed)*

```powershell
# build.ps1 [dbname]  -- rebuild apexledger_db (or a scratch copy) on Windows PowerShell.
# Needs a PostgreSQL superuser that can log in WITHOUT a password prompt: see setup_pgpass.ps1 / Appendix D.
param([string]$Db = "apexledger_db")
$ErrorActionPreference = "Continue"
$SqlDir = Join-Path $PSScriptRoot "sql"
$PsqlArgs = @("-X", "-q", "-w", "-v", "ON_ERROR_STOP=1")      # -w: never prompt for a password, fail instead of hanging

if (-not (Get-Command psql -ErrorAction SilentlyContinue)) {
    Write-Host "ERROR: psql was not found on PATH (add C:\Program Files\PostgreSQL\16\bin)."; exit 1
}
& psql @PsqlArgs -At -d postgres -c "SELECT 1" | Out-Null
if ($LASTEXITCODE -ne 0) {
    Write-Host "ERROR: cannot connect to PostgreSQL without a prompt. Check PGHOST / PGPORT / PGUSER and run .\setup_pgpass.ps1 (Appendix D)."; exit 1
}

& psql @PsqlArgs -d postgres -v "dbname=$Db" -f (Join-Path $SqlDir "01_roles_db.sql")
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

foreach ($f in @("02_schema", "03_triggers", "04_routines", "05_fraud_audit_fns", "06_security", "07_seed")) {
    & psql @PsqlArgs -d $Db -f (Join-Path $SqlDir "$f.sql")
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
Write-Host "built $Db"
```

**`run_all.ps1`** *(not yet executed)*

```powershell
# run_all.ps1  -- rebuild apexledger_db and run SQL, concurrency (pgbench), and backup/restore tests on Windows.
# Prints every PASS/FAIL line, then a summary; the exit code is 1 if anything failed or nothing passed.
$ErrorActionPreference = "Continue"
$Root = $PSScriptRoot
$Tests = Join-Path $Root "tests"

& (Join-Path $Root "build.ps1") "apexledger_db" | Out-Null
if ($LASTEXITCODE -ne 0) { Write-Host "ERROR: build failed (exit $LASTEXITCODE)"; exit 1 }

# the test files switch sessions with \c to apex_app_user / apex_auditor: make sure those logins need no prompt
foreach ($r in @("apex_app_user", "apex_auditor")) {
    & psql -X -q -w -At -d apexledger_db -U $r -c "SELECT 1" 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Host "ERROR: role $r cannot log in without a prompt. Run .\setup_pgpass.ps1 (Appendix D) and retry."; exit 1
    }
}

& psql -X -q -w -d apexledger_db -v ON_ERROR_STOP=1 -f (Join-Path $Tests "00_helpers.sql")
if ($LASTEXITCODE -ne 0) { Write-Host "ERROR: helper schema failed (exit $LASTEXITCODE)"; exit 1 }

$All = New-Object System.Collections.Generic.List[string]
function Add-Results($Lines) {
    foreach ($l in $Lines) { Write-Output $l; $All.Add([string]$l) }
}
foreach ($f in @("01_structure", "02_money", "03_commit_checks", "04_immutability_security", "05_fraud", "06_audit")) {
    Add-Results (& psql -X -q -w -d apexledger_db -f (Join-Path $Tests "$f.sql") 2>&1 |
        Select-String -Pattern "^(PASS|FAIL)" | ForEach-Object { $_.Line })
}
Add-Results (& (Join-Path $Tests "07_concurrency.ps1") 2>&1 | Select-String -Pattern "^(PASS|FAIL)" | ForEach-Object { $_.Line })
Add-Results (& (Join-Path $Tests "09_backup_restore.ps1") 2>&1 | Select-String -Pattern "^(PASS|FAIL)" | ForEach-Object { $_.Line })

$Pass = @($All | Where-Object { $_ -match "^PASS" }).Count
$Fail = @($All | Where-Object { $_ -match "^FAIL" }).Count
Write-Output ("SUMMARY: {0} PASS, {1} FAIL" -f $Pass, $Fail)
if ($Fail -gt 0 -or $Pass -eq 0) { exit 1 }
```

**Inventory check (14 tables).** `SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND NOT c.relispartition ORDER BY 1;` returns `accounts, currencies, customers, fraud_alerts, fraud_rules, idempotency_keys, journal_entries, ledger_accounts, ledger_audit_log, roles, transaction_reversals, transactions, user_roles, users`.
