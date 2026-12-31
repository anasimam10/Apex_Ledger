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
