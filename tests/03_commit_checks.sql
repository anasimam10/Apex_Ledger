-- 03_commit_checks.sql  -- T04: the database itself refuses a bad posting, even when written with raw SQL (no procedure)
\set ON_ERROR_STOP off
\pset tuples_only on
\pset format unaligned

SELECT apex_test.mk('T04-A', 'cust1@apex.test', 'PKR', 100) IS NOT NULL AS _ \gset
SELECT apex_test.mk('T04-USD', 'cust13@apex.test', 'USD', 0) IS NOT NULL AS _ \gset
SELECT count(*) AS n_tx FROM transactions \gset
SELECT apex_test.usr('teller@apex.test') AS teller \gset
SELECT apex_test.acct('T04-A') AS a_pkr, apex_test.acct('T04-USD') AS a_usd \gset
SELECT ledger_account_id AS l_cash_pkr FROM ledger_accounts WHERE account_code = '1000-PKR' \gset
SELECT ledger_account_id AS l_dep_pkr  FROM ledger_accounts WHERE account_code = '2000-PKR' \gset
SELECT ledger_account_id AS l_dep_usd  FROM ledger_accounts WHERE account_code = '2000-USD' \gset

-- T04a: one-sided posting
BEGIN;
INSERT INTO transactions (reference_code, transaction_type, created_by) VALUES ('T04-ONESIDED', 'TRANSFER', :'teller');
INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount)
  SELECT transaction_id, :'l_dep_pkr', :'a_pkr', 'DEBIT', 100 FROM transactions WHERE reference_code = 'T04-ONESIDED';
COMMIT;
SELECT :'LAST_ERROR_MESSAGE' LIKE 'LEDGER_IMBALANCE%' AS ok \gset
SELECT apex_test.check('T04a', 'one-sided posting (a single DEBIT) is rejected at COMMIT', :'ok'::boolean);

-- T04b: header without lines
BEGIN;
INSERT INTO transactions (reference_code, transaction_type, created_by) VALUES ('T04-NOLINES', 'DEPOSIT', :'teller');
COMMIT;
SELECT :'LAST_ERROR_MESSAGE' LIKE 'LEDGER_IMBALANCE%' AS ok \gset
SELECT apex_test.check('T04b', 'transaction header with no journal lines is rejected at COMMIT', :'ok'::boolean);

-- T04c: totals are equal (100 = 100) but the currencies differ: each currency must balance on its own
BEGIN;
INSERT INTO transactions (reference_code, transaction_type, created_by) VALUES ('T04-CROSSCCY', 'DEPOSIT', :'teller');
INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount)
  SELECT transaction_id, :'l_cash_pkr', NULL, 'DEBIT', 100 FROM transactions WHERE reference_code = 'T04-CROSSCCY';
INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount)
  SELECT transaction_id, :'l_dep_usd', :'a_usd', 'CREDIT', 100 FROM transactions WHERE reference_code = 'T04-CROSSCCY';
COMMIT;
SELECT :'LAST_ERROR_MESSAGE' LIKE 'LEDGER_IMBALANCE%' AS ok \gset
SELECT apex_test.check('T04c', 'equal totals in two different currencies are rejected (per-currency balance)', :'ok'::boolean);

-- T04d: a line may not pair an account with the wrong ledger account (composite foreign key)
BEGIN;
INSERT INTO transactions (reference_code, transaction_type, created_by) VALUES ('T04-WRONGLEDGER', 'DEPOSIT', :'teller');
INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount)
  SELECT transaction_id, :'l_cash_pkr', :'a_pkr', 'CREDIT', 100 FROM transactions WHERE reference_code = 'T04-WRONGLEDGER';
ROLLBACK;
SELECT :'LAST_ERROR_SQLSTATE' = '23503' AS ok \gset
SELECT apex_test.check('T04d', 'account paired with the wrong ledger account is rejected immediately (FK violation 23503)', :'ok'::boolean);

-- T04e: a non-positive amount is rejected by the CHECK constraint
BEGIN;
INSERT INTO transactions (reference_code, transaction_type, created_by) VALUES ('T04-ZERO', 'DEPOSIT', :'teller');
INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount)
  SELECT transaction_id, :'l_cash_pkr', NULL, 'DEBIT', 0 FROM transactions WHERE reference_code = 'T04-ZERO';
ROLLBACK;
SELECT :'LAST_ERROR_SQLSTATE' = '23514' AS ok \gset
SELECT apex_test.check('T04e', 'a journal line with amount 0 is rejected (CHECK violation 23514)', :'ok'::boolean);

SELECT apex_test.check('T04f', 'none of the failed postings persisted', (SELECT count(*) FROM transactions) = :n_tx);

-- T04g: sanity - a correct raw posting does commit
BEGIN;
INSERT INTO transactions (reference_code, transaction_type, created_by) VALUES ('T04-GOOD', 'DEPOSIT', :'teller');
INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount)
  SELECT transaction_id, :'l_cash_pkr', NULL, 'DEBIT', 25 FROM transactions WHERE reference_code = 'T04-GOOD';
INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount)
  SELECT transaction_id, :'l_dep_pkr', :'a_pkr', 'CREDIT', 25 FROM transactions WHERE reference_code = 'T04-GOOD';
COMMIT;
SELECT apex_test.check('T04g', 'a balanced raw posting commits and changes the derived balance (100 -> 125)', apex_test.bal('T04-A') = 125);
