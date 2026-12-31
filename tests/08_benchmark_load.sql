-- 08_benchmark_load.sql  -- bulk synthetic data for the EXPLAIN experiments: 500 accounts, 50,000 transfers = 100,000 journal lines
-- RUN ONLY ON A SCRATCH DATABASE:  ./build.sh apexledger_bench && psql -d apexledger_bench -f tests/08_benchmark_load.sql
-- It switches user triggers off (session_replication_role = replica) for speed, so audit rows are NOT written for this data.
\set ON_ERROR_STOP on
SET session_replication_role = replica;
SET client_min_messages = warning;

INSERT INTO accounts (customer_id, ledger_account_id, account_number, account_type)
SELECT (SELECT customer_id FROM customers ORDER BY national_id LIMIT 1 OFFSET (g % 12)),
       (SELECT ledger_account_id FROM ledger_accounts WHERE account_code = '2000-PKR'),
       'B-' || lpad(g::text, 4, '0'), 'CHECKING'
FROM generate_series(1, 500) g;

CREATE TEMP TABLE gen AS
SELECT g AS n, gen_random_uuid() AS tx,
       timestamptz '2026-01-01 00:00+00' + random() * interval '330 days' AS ts,
       1 + floor(random() * 500)::int AS ai, 1 + floor(random() * 500)::int AS bi,
       round((1 + random() * 999)::numeric, 2) AS amt
FROM generate_series(1, 50000) g;
UPDATE gen SET bi = 1 + (ai % 500) WHERE ai = bi;

INSERT INTO transactions (transaction_id, reference_code, transaction_type, description, created_by, created_at)
SELECT tx, 'BENCH-' || n, 'TRANSFER', 'synthetic', (SELECT user_id FROM users WHERE email = 'teller@apex.test'), ts FROM gen;

WITH acc AS (SELECT account_number, account_id, ledger_account_id FROM accounts WHERE account_number LIKE 'B-%')
INSERT INTO journal_entries (transaction_id, ledger_account_id, account_id, entry_type, amount, created_at)
SELECT g.tx, a.ledger_account_id, a.account_id, 'DEBIT',  g.amt, g.ts FROM gen g JOIN acc a ON a.account_number = 'B-' || lpad(g.ai::text, 4, '0')
UNION ALL
SELECT g.tx, b.ledger_account_id, b.account_id, 'CREDIT', g.amt, g.ts FROM gen g JOIN acc b ON b.account_number = 'B-' || lpad(g.bi::text, 4, '0');

VACUUM (ANALYZE);                                   -- sets the visibility map so index-only scans are possible
SELECT count(*) AS journal_lines, count(DISTINCT transaction_id) AS transactions FROM journal_entries;
