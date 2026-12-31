#!/usr/bin/env bash
# 07_concurrency.sh [dbname]  -- C1..C9: concurrency experiments with pgbench against a scratch database.
# Run AFTER the SQL tests (needs the apex_test helper schema from 00_helpers.sql). Needs PGHOST/PGPORT/PGUSER (superuser).
set -uo pipefail
DB="${1:-apexledger_v34_test}"
Q="psql -X -q -At -d $DB"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
# pgbench -n (no vacuum), 8 clients, report failures by kind; prints the line with deadlock failures
pgb() { pgbench -n -c "$1" -j 2 -t "$2" --failures-detailed -f "$3" ${4:+-f "$4"} "$DB" 2>&1; }
chk() { $Q -c "SELECT apex_test.check('$1', '$2', $3)"; }

# ---------- C1: 8 clients race to spend 1000 with 300-transfers: the row lock lets exactly 3 through
$Q -c "SELECT apex_test.mk('C1-A','cust1@apex.test','PKR',1000), apex_test.mk('C1-B','cust2@apex.test')" >/dev/null
echo "SELECT apex_test.try_transfer('C1-A','C1-B',300);" > $T/c1.sql
pgb 8 5 $T/c1.sql > $T/c1.out
chk C1 "overdraft race, locked procedure: exactly 3 of 40 attempts of 300 succeed; balance 100, never negative" \
    "apex_test.bal('C1-A') = 100 AND (SELECT count(*) FROM v_transfer_edges WHERE from_account = apex_test.acct('C1-A')) = 3"

# ---------- C2: the same race WITHOUT locking (check-then-act on the derived balance): the account is overdrawn
$Q -c "SELECT apex_test.mk('C2-A','cust3@apex.test','PKR',1000), apex_test.mk('C2-B','cust4@apex.test')" >/dev/null
echo "SELECT apex_test.unsafe_transfer('C2-A','C2-B',300);" > $T/c2.sql
pgb 8 3 $T/c2.sql > $T/c2.out
chk C2 "EXPERIMENT, unlocked check-then-act: more than 3 transfers get through and the balance goes negative (overdraft hazard shown)" \
    "apex_test.bal('C2-A') < 0"
$Q -c "SELECT format('       (C2 detail: final balance %s after %s transfers of 300 from an account holding 1000)', apex_test.bal('C2-A'), (SELECT count(*) FROM v_transfer_edges WHERE from_account = apex_test.acct('C2-A')))"

# ---------- C3: bidirectional transfers between the same two accounts, through the real procedure: no deadlock
$Q -c "SELECT apex_test.mk('C3-A','cust5@apex.test','PKR',100000), apex_test.mk('C3-B','cust6@apex.test','PKR',100000)" >/dev/null
echo "SELECT apex_test.try_transfer('C3-A','C3-B',10);" > $T/c3a.sql
echo "SELECT apex_test.try_transfer('C3-B','C3-A',10);" > $T/c3b.sql
pgb 8 50 $T/c3a.sql $T/c3b.sql > $T/c3.out
DL=$(grep -E "number of deadlock failures" $T/c3.out | head -1 | awk '{print $(NF-1)}'); DL=${DL:-0}
chk C3 "400 bidirectional A<->B transfers through sp_execute_transfer: 0 deadlock failures (observed: $DL); money conserved" \
    "$DL = 0 AND apex_test.bal('C3-A') + apex_test.bal('C3-B') = 200000"

# ---------- C4: the lock ORDER is what matters: unordered locking deadlocks, ordered locking does not
$Q -c "SELECT apex_test.mk('C4-A','cust7@apex.test'), apex_test.mk('C4-B','cust8@apex.test')" >/dev/null
echo "SELECT apex_test.lock_pair('C4-A','C4-B',false);" > $T/c4u1.sql
echo "SELECT apex_test.lock_pair('C4-B','C4-A',false);" > $T/c4u2.sql
pgb 8 20 $T/c4u1.sql $T/c4u2.sql > $T/c4u.out
DLU=$(grep -E "number of deadlock failures" $T/c4u.out | head -1 | awk '{print $(NF-1)}'); DLU=${DLU:-0}
echo "SELECT apex_test.lock_pair('C4-A','C4-B',true);" > $T/c4o1.sql
echo "SELECT apex_test.lock_pair('C4-B','C4-A',true);" > $T/c4o2.sql
pgb 8 20 $T/c4o1.sql $T/c4o2.sql > $T/c4o.out
DLO=$(grep -E "number of deadlock failures" $T/c4o.out | head -1 | awk '{print $(NF-1)}'); DLO=${DLO:-0}
chk C4a "EXPERIMENT, locks taken in request order (A,B vs B,A): PostgreSQL detects deadlocks (observed: $DLU)" "$DLU > 0"
chk C4b "locks taken smallest-id first (the rule used by the procedures): 0 deadlocks (observed: $DLO)" "$DLO = 0"

# ---------- C7: daily limit (1000) with single limit 400: only 2 of 40 attempts of 400 may succeed
$Q -c "SELECT apex_test.mk('C7-A','cust9@apex.test','PKR',5000), apex_test.mk('C7-B','cust10@apex.test')" >/dev/null
$Q -c "UPDATE accounts SET single_transfer_limit = 400, daily_transfer_limit = 1000 WHERE account_number = 'C7-A'"
echo "SELECT apex_test.try_transfer('C7-A','C7-B',400);" > $T/c7.sql
pgb 8 5 $T/c7.sql > $T/c7.out
chk C7 "daily limit under concurrency: exactly 2 of 40 concurrent attempts succeed (800 sent, 1200 refused)" \
    "(SELECT count(*) FROM v_transfer_edges WHERE from_account = apex_test.acct('C7-A')) = 2 AND apex_test.bal('C7-A') = 4200"

# ---------- C8: eight clients replay ONE idempotency key: exactly one transfer
$Q -c "SELECT apex_test.mk('C8-A','cust11@apex.test','PKR',1000), apex_test.mk('C8-B','cust12@apex.test')" >/dev/null
echo "SELECT apex_test.try_transfer('C8-A','C8-B',100,'SAME-KEY-C8-0001');" > $T/c8.sql
pgb 8 5 $T/c8.sql > $T/c8.out
chk C8 "40 concurrent requests with the same idempotency key and payload: exactly one transfer, one key row" \
    "apex_test.bal('C8-A') = 900 AND (SELECT count(*) FROM v_transfer_edges WHERE from_account = apex_test.acct('C8-A')) = 1 AND (SELECT count(*) FROM idempotency_keys WHERE idempotency_key = 'SAME-KEY-C8-0001') = 1"

# ---------- C9: eight clients replay ONE deposit idempotency key: exactly one deposit
$Q -c "SELECT apex_test.mk('C9-A','cust13@apex.test')" >/dev/null
echo "SELECT apex_test.dep('C9-A',100,'SAME-KEY-C9-0001');" > $T/c9.sql
pgb 8 5 $T/c9.sql > $T/c9.out
chk C9 "40 concurrent deposits with the same idempotency key and payload: exactly one deposit, balance 100, one key row" \
    "apex_test.bal('C9-A') = 100 AND (SELECT count(*) FROM journal_entries WHERE account_id = apex_test.acct('C9-A')) = 1 AND (SELECT count(*) FROM idempotency_keys WHERE idempotency_key = 'SAME-KEY-C9-0001') = 1"

# ---------- C5 / C6: after ALL of the above, the invariants still hold
chk C5 "after the concurrent run the audit chain verifies, the ledger matches the audit log, and there are no forks (every previous_hash used once)" \
    "(SELECT is_valid FROM fn_verify_audit_chain()) AND (SELECT count(*) = 0 FROM fn_verify_ledger_against_audit()) AND (SELECT count(*) = count(DISTINCT previous_hash) FROM ledger_audit_log)"
chk C6 "after the concurrent run: every transaction is balanced, and customer PKR balances equal vault cash (nothing created or lost)" \
    "NOT EXISTS (SELECT 1 FROM journal_entries GROUP BY transaction_id HAVING sum(CASE entry_type WHEN 'DEBIT' THEN amount ELSE -amount END) <> 0) AND (SELECT sum(balance) FROM v_account_balances WHERE currency_code = 'PKR') = (SELECT sum(CASE entry_type WHEN 'DEBIT' THEN amount ELSE -amount END) FROM journal_entries je JOIN ledger_accounts la USING (ledger_account_id) WHERE la.account_code = '1000-PKR')"
