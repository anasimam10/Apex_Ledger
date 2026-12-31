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
