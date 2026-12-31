-- 09_auth.sql -- Phase A authentication helpers & v3.4 ADMIN-only account status policy.
-- Preserves EXACTLY 14 logical tables, no extra columns, no new extensions (uses pgcrypto).
\set ON_ERROR_STOP on
SET ROLE apex_owner;
SET client_min_messages = warning;

-- Authenticate a user by email and password inside PostgreSQL without exposing users.password_hash
-- to apex_app_user (preserving T10d).
CREATE OR REPLACE FUNCTION fn_authenticate_user(p_email VARCHAR, p_password TEXT)
RETURNS TABLE (
    user_id   UUID,
    email     VARCHAR,
    is_active BOOLEAN,
    full_name VARCHAR,
    roles     VARCHAR[]
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT u.user_id,
           u.email,
           u.is_active,
           c.full_name,
           coalesce(
               array_agg(r.role_name ORDER BY r.role_name) FILTER (WHERE r.role_name IS NOT NULL),
               ARRAY[]::varchar[]
           ) AS roles
    FROM users u
    LEFT JOIN customers c ON c.user_id = u.user_id
    LEFT JOIN user_roles ur ON ur.user_id = u.user_id
    LEFT JOIN roles r ON r.role_id = ur.role_id
    WHERE lower(u.email) = lower(trim(p_email))
      AND u.is_active = TRUE
      AND p_password IS NOT NULL
      AND u.password_hash = crypt(p_password, u.password_hash)
    GROUP BY u.user_id, u.email, u.is_active, c.full_name
$$;

-- Fetch live user status and roles from PostgreSQL on each authenticated request
-- so cookie payloads never hold trusted role claims and deactivated users lose access immediately.
CREATE OR REPLACE FUNCTION fn_get_user_session_profile(p_user_id UUID)
RETURNS TABLE (
    user_id   UUID,
    email     VARCHAR,
    is_active BOOLEAN,
    full_name VARCHAR,
    roles     VARCHAR[]
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT u.user_id,
           u.email,
           u.is_active,
           c.full_name,
           coalesce(
               array_agg(r.role_name ORDER BY r.role_name) FILTER (WHERE r.role_name IS NOT NULL),
               ARRAY[]::varchar[]
           ) AS roles
    FROM users u
    LEFT JOIN customers c ON c.user_id = u.user_id
    LEFT JOIN user_roles ur ON ur.user_id = u.user_id
    LEFT JOIN roles r ON r.role_id = ur.role_id
    WHERE u.user_id = p_user_id
    GROUP BY u.user_id, u.email, u.is_active, c.full_name
$$;

-- v3.4 policy: account freeze/activate/close is ADMIN-only, preserving existing state checks & audit trigger.
CREATE OR REPLACE PROCEDURE sp_set_account_status(p_account_id UUID, p_new_status VARCHAR, p_user_id UUID)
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

REVOKE ALL ON FUNCTION fn_authenticate_user(VARCHAR, TEXT), fn_get_user_session_profile(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_authenticate_user(VARCHAR, TEXT), fn_get_user_session_profile(UUID) TO apex_app_user;

-- Self-service customer onboarding: creates a user with ONLY the CUSTOMER role, a customer profile,
-- and an ACTIVE banking account with zero initial balance (derived strictly from journal_entries).
CREATE OR REPLACE FUNCTION fn_register_customer(
    p_email        VARCHAR,
    p_password     TEXT,
    p_full_name    VARCHAR,
    p_national_id  VARCHAR,
    p_currency_code CHAR(3) DEFAULT 'PKR',
    p_account_type VARCHAR DEFAULT 'CHECKING'
)
RETURNS TABLE (
    user_id        UUID,
    email          VARCHAR,
    full_name      VARCHAR,
    account_number VARCHAR,
    currency_code  CHAR(3),
    account_status VARCHAR
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_email      VARCHAR := lower(trim(coalesce(p_email, '')));
    v_name       VARCHAR := trim(coalesce(p_full_name, ''));
    v_nid        VARCHAR := trim(coalesce(p_national_id, ''));
    v_ccy        CHAR(3) := upper(trim(coalesce(p_currency_code, 'PKR')))::char(3);
    v_acct_type  VARCHAR := upper(trim(coalesce(p_account_type, 'CHECKING')));
    v_role_id    INT;
    v_ledger_id  UUID;
    v_user_id    UUID;
    v_cust_id    UUID;
    v_acct_num   VARCHAR(34);
BEGIN
    IF position('@' IN v_email) <= 1 OR length(v_email) < 5 THEN
        RAISE EXCEPTION 'INVALID_INPUT: please enter a valid email address';
    END IF;
    IF p_password IS NULL OR length(p_password) < 8 THEN
        RAISE EXCEPTION 'INVALID_INPUT: password must be at least 8 characters';
    END IF;
    IF length(v_name) < 2 THEN
        RAISE EXCEPTION 'INVALID_INPUT: full name must be at least 2 characters';
    END IF;
    IF length(v_nid) < 4 THEN
        RAISE EXCEPTION 'INVALID_INPUT: national ID must be at least 4 characters';
    END IF;
    IF v_acct_type NOT IN ('CHECKING', 'SAVINGS') THEN
        RAISE EXCEPTION 'INVALID_INPUT: account type must be CHECKING or SAVINGS';
    END IF;

    SELECT la.ledger_account_id INTO v_ledger_id
    FROM ledger_accounts la
    JOIN currencies cur ON cur.currency_code = la.currency_code
    WHERE la.account_code = '2000-' || v_ccy AND la.is_active AND cur.is_active;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'INVALID_INPUT: unsupported or inactive currency %', v_ccy;
    END IF;

    IF EXISTS (SELECT 1 FROM users u WHERE lower(u.email) = v_email) THEN
        RAISE EXCEPTION 'EMAIL_EXISTS: an account with this email already exists';
    END IF;
    IF EXISTS (SELECT 1 FROM customers c WHERE c.national_id = v_nid) THEN
        RAISE EXCEPTION 'NATIONAL_ID_EXISTS: this national ID is already registered';
    END IF;

    SELECT r.role_id INTO v_role_id FROM roles r WHERE r.role_name = 'CUSTOMER';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ROLE_NOT_FOUND: CUSTOMER role is not seeded';
    END IF;

    INSERT INTO users (email, password_hash, is_active)
    VALUES (v_email, crypt(p_password, gen_salt('bf')), TRUE)
    RETURNING users.user_id INTO v_user_id;

    INSERT INTO user_roles (user_id, role_id) VALUES (v_user_id, v_role_id);

    INSERT INTO customers (user_id, national_id, full_name, kyc_status, risk_score)
    VALUES (v_user_id, v_nid, v_name, 'VERIFIED', 0)
    RETURNING customers.customer_id INTO v_cust_id;

    LOOP
        v_acct_num := 'ACC-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
        EXIT WHEN NOT EXISTS (SELECT 1 FROM accounts a WHERE a.account_number = v_acct_num);
    END LOOP;

    INSERT INTO accounts (customer_id, ledger_account_id, account_number, account_type, status)
    VALUES (v_cust_id, v_ledger_id, v_acct_num, v_acct_type, 'ACTIVE');

    RETURN QUERY SELECT v_user_id, v_email, v_name, v_acct_num, v_ccy, 'ACTIVE'::varchar;
END $$;

REVOKE ALL ON FUNCTION fn_register_customer(VARCHAR, TEXT, VARCHAR, VARCHAR, CHAR, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_register_customer(VARCHAR, TEXT, VARCHAR, VARCHAR, CHAR, VARCHAR) TO apex_app_user;
