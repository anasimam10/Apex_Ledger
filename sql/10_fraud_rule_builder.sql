-- 10_fraud_rule_builder.sql -- Additive, non-destructive migration for Admin Visual Fraud Rule Builder.
-- Preserves EXACTLY 14 logical tables, existing VELOCITY_BURST & LAYERING_CHAIN rules, and all existing alerts.
\set ON_ERROR_STOP on
BEGIN;
SET ROLE apex_owner;
SET client_min_messages = warning;

-- 1. Additive column on existing fraud_rules table (no new tables)
ALTER TABLE fraud_rules ADD COLUMN IF NOT EXISTS rule_config JSONB;

-- 2. Audit trigger on fraud_rules reusing existing fn_audit_row() & SHA-256 ledger_audit_log
DROP TRIGGER IF EXISTS trg_audit_fraud_rules ON fraud_rules;
CREATE TRIGGER trg_audit_fraud_rules
    AFTER INSERT OR UPDATE ON fraud_rules
    FOR EACH ROW EXECUTE FUNCTION fn_audit_row('fraud_rules', 'rule_id');

-- 3. Safe, non-dynamic condition evaluator for supported fields and operators
CREATE OR REPLACE FUNCTION fn_eval_rule_condition(
    p_field             TEXT,
    p_operator          TEXT,
    p_threshold         NUMERIC,
    p_tx_amount         NUMERIC,
    p_tx_count          BIGINT,
    p_total_amount      NUMERIC,
    p_unique_recipients BIGINT
) RETURNS BOOLEAN
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
    v_lhs NUMERIC;
BEGIN
    v_lhs := CASE p_field
        WHEN 'tx_amount'         THEN p_tx_amount
        WHEN 'tx_count'          THEN p_tx_count::numeric
        WHEN 'total_amount'      THEN p_total_amount
        WHEN 'unique_recipients' THEN p_unique_recipients::numeric
        ELSE NULL
    END;
    IF v_lhs IS NULL OR p_threshold IS NULL THEN
        RETURN FALSE;
    END IF;

    RETURN CASE p_operator
        WHEN '>'  THEN v_lhs >  p_threshold
        WHEN '<'  THEN v_lhs <  p_threshold
        WHEN '>=' THEN v_lhs >= p_threshold
        WHEN '<=' THEN v_lhs <= p_threshold
        WHEN '='  THEN v_lhs =  p_threshold
        WHEN '!=' THEN v_lhs <> p_threshold
        ELSE FALSE
    END;
END $$;

-- 4. Validation helper for structured rule_config JSONB
CREATE OR REPLACE FUNCTION fn_validate_rule_config(p_config JSONB) RETURNS VOID
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
    v_logic TEXT;
    v_conds JSONB;
    v_c     JSONB;
    v_field TEXT;
    v_op    TEXT;
    v_val   NUMERIC;
BEGIN
    IF p_config IS NULL OR jsonb_typeof(p_config) <> 'object' THEN
        RAISE EXCEPTION 'INVALID_INPUT: rule_config must be a JSON object';
    END IF;
    IF coalesce(p_config->>'rule_type', '') <> 'CONFIGURABLE' THEN
        RAISE EXCEPTION 'INVALID_INPUT: rule_type must be CONFIGURABLE';
    END IF;
    v_logic := upper(coalesce(p_config->>'logic', ''));
    IF v_logic NOT IN ('AND', 'OR') THEN
        RAISE EXCEPTION 'INVALID_INPUT: logic must be AND or OR';
    END IF;
    v_conds := p_config->'conditions';
    IF v_conds IS NULL OR jsonb_typeof(v_conds) <> 'array' OR jsonb_array_length(v_conds) < 1 OR jsonb_array_length(v_conds) > 10 THEN
        RAISE EXCEPTION 'INVALID_INPUT: conditions must contain between 1 and 10 items';
    END IF;

    FOR v_c IN SELECT value FROM jsonb_array_elements(v_conds) LOOP
        v_field := coalesce(v_c->>'field', '');
        v_op    := coalesce(v_c->>'operator', '');
        IF v_field NOT IN ('tx_amount', 'tx_count', 'total_amount', 'unique_recipients') THEN
            RAISE EXCEPTION 'INVALID_INPUT: unsupported condition field %', v_field;
        END IF;
        IF v_op NOT IN ('>', '<', '>=', '<=', '=', '!=') THEN
            RAISE EXCEPTION 'INVALID_INPUT: unsupported operator %', v_op;
        END IF;
        BEGIN
            v_val := (v_c->>'value')::numeric;
        EXCEPTION WHEN OTHERS THEN
            RAISE EXCEPTION 'INVALID_INPUT: condition value must be numeric';
        END;
        IF v_val IS NULL OR v_val < 0 THEN
            RAISE EXCEPTION 'INVALID_INPUT: condition value must be >= 0';
        END IF;
    END LOOP;
END $$;

-- 5. ADMIN-only stored procedures for creating, editing, and enabling/disabling fraud rules
CREATE OR REPLACE PROCEDURE sp_create_fraud_rule(
    p_user_id        UUID,
    p_rule_name      VARCHAR,
    p_severity       VARCHAR,
    p_window_seconds INT,
    p_is_enabled     BOOLEAN,
    p_rule_config    JSONB,
    INOUT p_rule_id  INT DEFAULT NULL
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_code VARCHAR(30);
    v_sev  VARCHAR(8) := upper(trim(coalesce(p_severity, '')));
    v_name VARCHAR(100) := trim(coalesce(p_rule_name, ''));
BEGIN
    IF NOT fn_has_role(p_user_id, 'ADMIN') THEN
        RAISE EXCEPTION 'NOT_AUTHORIZED: fraud rule management requires the ADMIN role';
    END IF;
    IF length(v_name) < 3 THEN
        RAISE EXCEPTION 'INVALID_INPUT: rule_name must be at least 3 characters';
    END IF;
    IF v_sev NOT IN ('LOW', 'MEDIUM', 'HIGH') THEN
        RAISE EXCEPTION 'INVALID_INPUT: severity must be LOW, MEDIUM, or HIGH';
    END IF;
    IF p_window_seconds IS NULL OR p_window_seconds <= 0 THEN
        RAISE EXCEPTION 'INVALID_INPUT: window_seconds must be > 0';
    END IF;

    PERFORM fn_validate_rule_config(p_rule_config);

    LOOP
        v_code := 'CUSTOM_' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
        EXIT WHEN NOT EXISTS (SELECT 1 FROM fraud_rules WHERE rule_code = v_code);
    END LOOP;

    INSERT INTO fraud_rules (rule_code, rule_name, min_count, min_amount, window_seconds, severity, is_enabled, rule_config)
    VALUES (v_code, v_name, 2, 0, p_window_seconds, v_sev, coalesce(p_is_enabled, TRUE), p_rule_config)
    RETURNING rule_id INTO p_rule_id;
END $$;

CREATE OR REPLACE PROCEDURE sp_update_fraud_rule(
    p_user_id        UUID,
    p_rule_id        INT,
    p_rule_name      VARCHAR,
    p_severity       VARCHAR,
    p_window_seconds INT,
    p_min_count      INT,
    p_min_amount     NUMERIC,
    p_is_enabled     BOOLEAN,
    p_rule_config    JSONB
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_existing fraud_rules;
    v_sev      VARCHAR(8) := upper(trim(coalesce(p_severity, '')));
    v_name     VARCHAR(100) := trim(coalesce(p_rule_name, ''));
BEGIN
    IF NOT fn_has_role(p_user_id, 'ADMIN') THEN
        RAISE EXCEPTION 'NOT_AUTHORIZED: fraud rule management requires the ADMIN role';
    END IF;
    SELECT * INTO v_existing FROM fraud_rules WHERE rule_id = p_rule_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'RULE_NOT_FOUND: fraud rule % not found', p_rule_id;
    END IF;
    IF length(v_name) < 3 THEN
        RAISE EXCEPTION 'INVALID_INPUT: rule_name must be at least 3 characters';
    END IF;
    IF v_sev NOT IN ('LOW', 'MEDIUM', 'HIGH') THEN
        RAISE EXCEPTION 'INVALID_INPUT: severity must be LOW, MEDIUM, or HIGH';
    END IF;
    IF p_window_seconds IS NULL OR p_window_seconds <= 0 THEN
        RAISE EXCEPTION 'INVALID_INPUT: window_seconds must be > 0';
    END IF;

    IF v_existing.rule_code IN ('VELOCITY_BURST', 'LAYERING_CHAIN') THEN
        IF p_min_count IS NULL OR p_min_count < 2 THEN
            RAISE EXCEPTION 'INVALID_INPUT: min_count must be >= 2';
        END IF;
        IF p_min_amount IS NULL OR p_min_amount < 0 THEN
            RAISE EXCEPTION 'INVALID_INPUT: min_amount must be >= 0';
        END IF;
        UPDATE fraud_rules
        SET rule_name      = v_name,
            min_count      = p_min_count,
            min_amount     = p_min_amount,
            window_seconds = p_window_seconds,
            severity       = v_sev,
            is_enabled     = coalesce(p_is_enabled, v_existing.is_enabled),
            rule_config    = CASE WHEN p_rule_config IS NOT NULL THEN p_rule_config ELSE v_existing.rule_config END
        WHERE rule_id = p_rule_id;
    ELSE
        IF p_rule_config IS NOT NULL THEN
            PERFORM fn_validate_rule_config(p_rule_config);
        END IF;
        UPDATE fraud_rules
        SET rule_name      = v_name,
            window_seconds = p_window_seconds,
            severity       = v_sev,
            is_enabled     = coalesce(p_is_enabled, v_existing.is_enabled),
            rule_config    = coalesce(p_rule_config, v_existing.rule_config)
        WHERE rule_id = p_rule_id;
    END IF;
END $$;

CREATE OR REPLACE PROCEDURE sp_set_fraud_rule_enabled(
    p_user_id    UUID,
    p_rule_id    INT,
    p_is_enabled BOOLEAN
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    IF NOT fn_has_role(p_user_id, 'ADMIN') THEN
        RAISE EXCEPTION 'NOT_AUTHORIZED: fraud rule management requires the ADMIN role';
    END IF;
    UPDATE fraud_rules
    SET is_enabled  = p_is_enabled,
        rule_config = CASE
            WHEN rule_config IS NOT NULL THEN jsonb_set(rule_config, '{updated_by_id}', to_jsonb(p_user_id::text))
            ELSE jsonb_build_object('rule_type', 'BUILTIN', 'updated_by_id', p_user_id::text)
        END
    WHERE rule_id = p_rule_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'RULE_NOT_FOUND: fraud rule % not found', p_rule_id;
    END IF;
END $$;

-- 6. Upgrade fn_scan_fraud_rules() to preserve VELOCITY_BURST & LAYERING_CHAIN
--    while dynamically evaluating all enabled CONFIGURABLE rules per currency.
CREATE OR REPLACE FUNCTION fn_scan_fraud_rules() RETURNS TABLE (rule_code VARCHAR, alerts_recorded INT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    r fraud_rules;
    n INT;
    v_logic TEXT;
BEGIN
    -- rule 1: VELOCITY_BURST (preserved) ----------------------------------------------------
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
        ), flagged AS (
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

    -- rule 2: LAYERING_CHAIN (preserved) ----------------------------------------------------
    SELECT * INTO r FROM fraud_rules fr WHERE fr.rule_code = 'LAYERING_CHAIN' AND fr.is_enabled;
    IF FOUND THEN
        WITH RECURSIVE chain AS (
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
            SELECT c.origin, e.to_account, c.started_at, e.created_at, c.first_tx, c.hops + 1,
                   c.path || e.to_account, c.txs || e.transaction_id
            FROM chain c
            JOIN v_transfer_edges e ON e.from_account = c.tip
                 AND e.created_at > c.last_at
                 AND e.created_at <= c.started_at + make_interval(secs => r.window_seconds)
                 AND e.amount >= r.min_amount
            WHERE NOT (e.to_account = ANY (c.path)) AND c.hops < 5
        ), best AS (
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

    -- configurable visual-builder rules (evaluated dynamically per currency) ------------------
    FOR r IN
        SELECT * FROM fraud_rules fr
        WHERE fr.is_enabled
          AND fr.rule_config IS NOT NULL
          AND fr.rule_config->>'rule_type' = 'CONFIGURABLE'
        ORDER BY fr.rule_id
    LOOP
        v_logic := upper(coalesce(r.rule_config->>'logic', 'AND'));

        WITH base AS (
            SELECT e.transaction_id,
                   e.from_account,
                   e.to_account,
                   e.amount AS tx_amount,
                   e.created_at,
                   la.currency_code
            FROM v_transfer_edges e
            JOIN accounts a ON a.account_id = e.from_account
            JOIN ledger_accounts la ON la.ledger_account_id = a.ledger_account_id
        ),
        win_metrics AS (
            SELECT b.transaction_id,
                   b.from_account,
                   b.currency_code,
                   b.tx_amount,
                   b.created_at,
                   count(*) OVER win AS tx_count,
                   sum(b.tx_amount) OVER win AS total_amount,
                   (SELECT count(DISTINCT b2.to_account)
                    FROM base b2
                    WHERE b2.from_account = b.from_account
                      AND b2.currency_code = b.currency_code
                      AND b2.created_at >= b.created_at - make_interval(secs => r.window_seconds)
                      AND b2.created_at <= b.created_at) AS unique_recipients,
                   (SELECT coalesce(jsonb_agg(sub.transaction_id ORDER BY sub.created_at DESC, sub.transaction_id DESC), '[]'::jsonb)
                    FROM (
                        SELECT b2.transaction_id, b2.created_at
                        FROM base b2
                        WHERE b2.from_account = b.from_account
                          AND b2.currency_code = b.currency_code
                          AND b2.created_at >= b.created_at - make_interval(secs => r.window_seconds)
                          AND b2.created_at <= b.created_at
                        ORDER BY b2.created_at DESC, b2.transaction_id DESC
                        LIMIT 25
                    ) sub) AS window_tx_ids,
                   min(b.created_at) OVER win AS window_start
            FROM base b
            WINDOW win AS (
                PARTITION BY b.from_account, b.currency_code
                ORDER BY b.created_at
                RANGE BETWEEN make_interval(secs => r.window_seconds) PRECEDING AND CURRENT ROW
            )
        ),
        evaluated AS (
            SELECT m.*,
                   CASE
                       WHEN v_logic = 'AND' THEN (
                           SELECT bool_and(fn_eval_rule_condition(
                               cond->>'field',
                               cond->>'operator',
                               (cond->>'value')::numeric,
                               m.tx_amount,
                               m.tx_count,
                               m.total_amount,
                               m.unique_recipients
                           ))
                           FROM jsonb_array_elements(r.rule_config->'conditions') cond
                       )
                       ELSE (
                           SELECT bool_or(fn_eval_rule_condition(
                               cond->>'field',
                               cond->>'operator',
                               (cond->>'value')::numeric,
                               m.tx_amount,
                               m.tx_count,
                               m.total_amount,
                               m.unique_recipients
                           ))
                           FROM jsonb_array_elements(r.rule_config->'conditions') cond
                       )
                   END AS matched
            FROM win_metrics m
        ),
        window_edges AS (
            SELECT ev.*,
                   max(ev.created_at) FILTER (WHERE ev.matched IS TRUE) OVER (
                       PARTITION BY ev.from_account, ev.currency_code
                       ORDER BY ev.created_at, ev.transaction_id
                       ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
                   ) AS prev_match_at
            FROM evaluated ev
        ),
        ins AS (
            INSERT INTO fraud_alerts (rule_id, account_id, transaction_id, evidence_data)
            SELECT r.rule_id,
                   w.from_account,
                   w.transaction_id,
                   jsonb_build_object(
                       'rule', r.rule_code,
                       'rule_id', r.rule_id,
                       'rule_name', r.rule_name,
                       'severity', r.severity,
                       'logic', v_logic,
                       'window_seconds', r.window_seconds,
                       'currency_code', w.currency_code,
                       'conditions', r.rule_config->'conditions',
                       'measured', jsonb_build_object(
                           'tx_amount', w.tx_amount,
                           'tx_count', w.tx_count,
                           'total_amount', w.total_amount,
                           'unique_recipients', w.unique_recipients,
                           'window_start', w.window_start,
                           'window_end', w.created_at
                       ),
                       'window_tx_count', w.tx_count,
                       'window_transaction_ids_capped', (w.tx_count > 25),
                       'window_transaction_ids', w.window_tx_ids,
                       'transaction_ids', w.window_tx_ids
                   )
            FROM window_edges w
            WHERE w.matched IS TRUE
              AND (
                  w.prev_match_at IS NULL
                  OR w.created_at > w.prev_match_at + make_interval(secs => r.window_seconds)
              )
            ON CONFLICT (rule_id, account_id, transaction_id) DO NOTHING
            RETURNING 1
        )
        SELECT count(*) INTO n FROM ins;
        rule_code := r.rule_code;
        alerts_recorded := n;
        RETURN NEXT;
    END LOOP;
END $$;

REVOKE ALL ON FUNCTION fn_eval_rule_condition(TEXT, TEXT, NUMERIC, NUMERIC, BIGINT, NUMERIC, BIGINT),
                       fn_validate_rule_config(JSONB) FROM PUBLIC;
REVOKE ALL ON PROCEDURE sp_create_fraud_rule(UUID, VARCHAR, VARCHAR, INT, BOOLEAN, JSONB, INT),
                        sp_update_fraud_rule(UUID, INT, VARCHAR, VARCHAR, INT, INT, NUMERIC, BOOLEAN, JSONB),
                        sp_set_fraud_rule_enabled(UUID, INT, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON PROCEDURE sp_create_fraud_rule(UUID, VARCHAR, VARCHAR, INT, BOOLEAN, JSONB, INT),
                           sp_update_fraud_rule(UUID, INT, VARCHAR, VARCHAR, INT, INT, NUMERIC, BOOLEAN, JSONB),
                           sp_set_fraud_rule_enabled(UUID, INT, BOOLEAN) TO apex_app_user;
COMMIT;
