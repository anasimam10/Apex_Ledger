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