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