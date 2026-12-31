-- 08_benchmark_queries.sql  -- EXPLAIN (ANALYZE, BUFFERS) experiments on the scratch database apexledger_bench
-- Each experiment runs the query twice (the first run warms the cache; read the second) and is repeated without the index
-- (DROP INDEX is transactional, so ROLLBACK brings the index back).  Record YOUR numbers; do not copy anyone else's.
\set ON_ERROR_STOP on
\pset tuples_only on
SET max_parallel_workers_per_gather = 0;      -- keeps plans comparable and simple
SELECT account_id AS acc FROM journal_entries GROUP BY account_id ORDER BY count(*) DESC LIMIT 1 \gset
SELECT transaction_id AS tx FROM journal_entries WHERE entry_id = 1000 \gset

\echo '=== Q1  account statement for one month: WITH idx_journal_account_created'
EXPLAIN (ANALYZE, BUFFERS) SELECT created_at, entry_type, amount FROM journal_entries
 WHERE account_id = :'acc' AND created_at >= '2026-06-01' AND created_at < '2026-07-01' ORDER BY created_at DESC;
EXPLAIN (ANALYZE, BUFFERS) SELECT created_at, entry_type, amount FROM journal_entries
 WHERE account_id = :'acc' AND created_at >= '2026-06-01' AND created_at < '2026-07-01' ORDER BY created_at DESC;
\echo '=== Q1  the same query WITHOUT the index'
BEGIN;
DROP INDEX idx_journal_account_created;
EXPLAIN (ANALYZE, BUFFERS) SELECT created_at, entry_type, amount FROM journal_entries
 WHERE account_id = :'acc' AND created_at >= '2026-06-01' AND created_at < '2026-07-01' ORDER BY created_at DESC;
EXPLAIN (ANALYZE, BUFFERS) SELECT created_at, entry_type, amount FROM journal_entries
 WHERE account_id = :'acc' AND created_at >= '2026-06-01' AND created_at < '2026-07-01' ORDER BY created_at DESC;
ROLLBACK;

\echo '=== Q2  partition pruning: one month with the date filter vs the same aggregate without it'
EXPLAIN (ANALYZE, BUFFERS) SELECT count(*), sum(amount) FROM journal_entries WHERE created_at >= '2026-06-01' AND created_at < '2026-07-01';
EXPLAIN (ANALYZE, BUFFERS) SELECT count(*), sum(amount) FROM journal_entries WHERE created_at >= '2026-06-01' AND created_at < '2026-07-01';
EXPLAIN (ANALYZE, BUFFERS) SELECT count(*), sum(amount) FROM journal_entries WHERE date_trunc('month', created_at) = '2026-06-01';

\echo '=== Q3  all lines of one transaction (balance trigger, receipt, reversal): WITH idx_journal_transaction'
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM journal_entries WHERE transaction_id = :'tx';
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM journal_entries WHERE transaction_id = :'tx';
\echo '=== Q3  the same query WITHOUT the index'
BEGIN;
DROP INDEX idx_journal_transaction;
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM journal_entries WHERE transaction_id = :'tx';
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM journal_entries WHERE transaction_id = :'tx';
ROLLBACK;
