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

-- ---------------------------------------------------------------------------------------
-- Read-only audit feed for the API/UI: exposes audit metadata without granting direct
-- SELECT on ledger_audit_log to apex_app_user (preserving T10e).
-- ---------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_recent_audit_events(p_limit INT DEFAULT 50, p_entity TEXT DEFAULT NULL)
RETURNS TABLE (
    log_id BIGINT, entity_name VARCHAR, record_id TEXT, action_type VARCHAR,
    previous_state JSONB, new_state JSONB, executed_by TEXT, recorded_at TIMESTAMPTZ,
    previous_hash CHAR(64), current_hash CHAR(64)
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT l.log_id, l.entity_name, l.record_id, l.action_type,
           l.previous_state, l.new_state, l.executed_by, l.recorded_at,
           l.previous_hash, l.current_hash
    FROM ledger_audit_log l
    WHERE p_entity IS NULL OR l.entity_name = p_entity
    ORDER BY l.log_id DESC
    LIMIT LEAST(GREATEST(coalesce(p_limit, 50), 1), 200)
$$;
