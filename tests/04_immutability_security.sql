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

SELECT current_database() AS db \gset
-- reconnect as a real login so that session_user is apex_app_user
\c :db apex_app_user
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
\c :db postgres
SELECT apex_test.check('T10j', 'the audit record of that transfer shows the real login (session_user) apex_app_user',
  (SELECT count(*) = 2 FROM ledger_audit_log WHERE entity_name = 'journal_entries' AND executed_by = 'apex_app_user'));

SET ROLE apex_nobody;
SELECT apex_test.expect_err('T10k','a role with no grants cannot call sp_execute_transfer', format($$CALL sp_execute_transfer('%s','%s',1,'%s','NOBODY-KEY-01','',NULL)$$, :'a', :'b', :'u'), 'SQLSTATE 42501');
SELECT apex_test.expect_err('T10l','a role with no grants cannot run the fraud scan', $$SELECT * FROM fn_scan_fraud_rules()$$, 'SQLSTATE 42501');
RESET ROLE;

\c :db apex_auditor
SELECT apex_test.check('T10m', 'auditor role CAN read the audit log and run the verifier', (SELECT count(*) > 0 FROM ledger_audit_log) AND (SELECT is_valid FROM fn_verify_audit_chain()));
SELECT apex_test.expect_err('T10n','auditor role cannot post transfers', format($$CALL sp_execute_transfer('%s','%s',1,'%s','AUDITOR-KEY-1','',NULL)$$, :'a', :'b', :'u'), 'SQLSTATE 42501');
SELECT apex_test.expect_err('T10o','auditor role cannot read password_hash', $$SELECT password_hash FROM users$$, 'SQLSTATE 42501');
SELECT apex_test.expect_err('T10p','auditor role cannot delete audit records', $$DELETE FROM ledger_audit_log$$, 'SQLSTATE 42501');
\c :db postgres
DROP OWNED BY apex_nobody; DROP ROLE apex_nobody;
