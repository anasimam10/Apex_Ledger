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
