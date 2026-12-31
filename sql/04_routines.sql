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
-- ACCOUNT STATUS  (ADMIN only in v3.4):  ACTIVE <-> FROZEN,  ACTIVE/FROZEN -> CLOSED (zero balance)
-- ---------------------------------------------------------------------------------------
CREATE PROCEDURE sp_set_account_status(p_account_id UUID, p_new_status VARCHAR, p_user_id UUID)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_old TEXT;
BEGIN
    IF NOT fn_has_role(p_user_id, 'ADMIN') THEN
        RAISE EXCEPTION 'NOT_AUTHORIZED: status changes require the ADMIN role';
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
