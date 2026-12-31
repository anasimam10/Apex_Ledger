# 07_concurrency.ps1 [Db]  -- C1..C9: concurrency experiments with pgbench on Windows PowerShell.
# Run AFTER the SQL tests (needs apex_test from 00_helpers.sql). Needs PGHOST/PGPORT/PGUSER (superuser).
param([string]$Db = "apexledger_v34_test")
$ErrorActionPreference = "Continue"
$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("apex_conc_" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TmpDir | Out-Null

function Write-Sql([string]$Name, [string]$Sql) {
    $Path = Join-Path $TmpDir $Name
    [System.IO.File]::WriteAllText($Path, $Sql + "`n", [System.Text.UTF8Encoding]::new($false))
    return $Path
}
function Q([string]$Sql) { & psql -X -q -w -At -d $Db -c $Sql }
function Chk([string]$Id, [string]$Desc, [string]$Cond) { Q "SELECT apex_test.check('$Id', '$Desc', $Cond)" }
function Get-Deadlocks([string]$Text) {
    if ($Text -match "number of deadlock failures:\s+(\d+)") { return [int]$Matches[1] }
    return 0
}

try {
    # ---------- C1
    Q "SELECT apex_test.mk('C1-A','cust1@apex.test','PKR',1000), apex_test.mk('C1-B','cust2@apex.test')" | Out-Null
    $f = Write-Sql "c1.sql" "SELECT apex_test.try_transfer('C1-A','C1-B',300);"
    & pgbench -n -c 8 -j 2 -t 5 --failures-detailed -f $f $Db 2>&1 | Out-Null
    Chk C1 "overdraft race, locked procedure: exactly 3 of 40 attempts of 300 succeed; balance 100, never negative" `
        "apex_test.bal('C1-A') = 100 AND (SELECT count(*) FROM v_transfer_edges WHERE from_account = apex_test.acct('C1-A')) = 3"

    # ---------- C2
    Q "SELECT apex_test.mk('C2-A','cust3@apex.test','PKR',1000), apex_test.mk('C2-B','cust4@apex.test')" | Out-Null
    $f = Write-Sql "c2.sql" "SELECT apex_test.unsafe_transfer('C2-A','C2-B',300);"
    & pgbench -n -c 8 -j 2 -t 3 --failures-detailed -f $f $Db 2>&1 | Out-Null
    Chk C2 "EXPERIMENT, unlocked check-then-act: more than 3 transfers get through and the balance goes negative (overdraft hazard shown)" `
        "apex_test.bal('C2-A') < 0"

    # ---------- C3
    Q "SELECT apex_test.mk('C3-A','cust5@apex.test','PKR',100000), apex_test.mk('C3-B','cust6@apex.test','PKR',100000)" | Out-Null
    $fa = Write-Sql "c3a.sql" "SELECT apex_test.try_transfer('C3-A','C3-B',10);"
    $fb = Write-Sql "c3b.sql" "SELECT apex_test.try_transfer('C3-B','C3-A',10);"
    $out = (& pgbench -n -c 8 -j 2 -t 50 --failures-detailed -f $fa -f $fb $Db 2>&1) -join "`n"
    $DL = Get-Deadlocks $out
    Chk C3 "400 bidirectional A<->B transfers through sp_execute_transfer: 0 deadlock failures (observed: $DL); money conserved" `
        "$DL = 0 AND apex_test.bal('C3-A') + apex_test.bal('C3-B') = 200000"

    # ---------- C4
    Q "SELECT apex_test.mk('C4-A','cust7@apex.test'), apex_test.mk('C4-B','cust8@apex.test')" | Out-Null
    $fu1 = Write-Sql "c4u1.sql" "SELECT apex_test.lock_pair('C4-A','C4-B',false);"
    $fu2 = Write-Sql "c4u2.sql" "SELECT apex_test.lock_pair('C4-B','C4-A',false);"
    $outU = (& pgbench -n -c 8 -j 2 -t 20 --failures-detailed -f $fu1 -f $fu2 $Db 2>&1) -join "`n"
    $DLU = Get-Deadlocks $outU
    $fo1 = Write-Sql "c4o1.sql" "SELECT apex_test.lock_pair('C4-A','C4-B',true);"
    $fo2 = Write-Sql "c4o2.sql" "SELECT apex_test.lock_pair('C4-B','C4-A',true);"
    $outO = (& pgbench -n -c 8 -j 2 -t 20 --failures-detailed -f $fo1 -f $fo2 $Db 2>&1) -join "`n"
    $DLO = Get-Deadlocks $outO
    Chk C4a "EXPERIMENT, locks taken in request order (A,B vs B,A): PostgreSQL detects deadlocks (observed: $DLU)" "$DLU > 0"
    Chk C4b "locks taken smallest-id first (the rule used by the procedures): 0 deadlocks (observed: $DLO)" "$DLO = 0"

    # ---------- C7
    Q "SELECT apex_test.mk('C7-A','cust9@apex.test','PKR',5000), apex_test.mk('C7-B','cust10@apex.test')" | Out-Null
    Q "UPDATE accounts SET single_transfer_limit = 400, daily_transfer_limit = 1000 WHERE account_number = 'C7-A'" | Out-Null
    $f = Write-Sql "c7.sql" "SELECT apex_test.try_transfer('C7-A','C7-B',400);"
    & pgbench -n -c 8 -j 2 -t 5 --failures-detailed -f $f $Db 2>&1 | Out-Null
    Chk C7 "daily limit under concurrency: exactly 2 of 40 concurrent attempts succeed (800 sent, 1200 refused)" `
        "(SELECT count(*) FROM v_transfer_edges WHERE from_account = apex_test.acct('C7-A')) = 2 AND apex_test.bal('C7-A') = 4200"

    # ---------- C8
    Q "SELECT apex_test.mk('C8-A','cust11@apex.test','PKR',1000), apex_test.mk('C8-B','cust12@apex.test')" | Out-Null
    $f = Write-Sql "c8.sql" "SELECT apex_test.try_transfer('C8-A','C8-B',100,'SAME-KEY-C8-0001');"
    & pgbench -n -c 8 -j 2 -t 5 --failures-detailed -f $f $Db 2>&1 | Out-Null
    Chk C8 "40 concurrent requests with the same idempotency key and payload: exactly one transfer, one key row" `
        "apex_test.bal('C8-A') = 900 AND (SELECT count(*) FROM v_transfer_edges WHERE from_account = apex_test.acct('C8-A')) = 1 AND (SELECT count(*) FROM idempotency_keys WHERE idempotency_key = 'SAME-KEY-C8-0001') = 1"

    # ---------- C9
    Q "SELECT apex_test.mk('C9-A','cust13@apex.test')" | Out-Null
    $f = Write-Sql "c9.sql" "SELECT apex_test.dep('C9-A',100,'SAME-KEY-C9-0001');"
    & pgbench -n -c 8 -j 2 -t 5 --failures-detailed -f $f $Db 2>&1 | Out-Null
    Chk C9 "40 concurrent deposits with the same idempotency key and payload: exactly one deposit, balance 100, one key row" `
        "apex_test.bal('C9-A') = 100 AND (SELECT count(*) FROM journal_entries WHERE account_id = apex_test.acct('C9-A')) = 1 AND (SELECT count(*) FROM idempotency_keys WHERE idempotency_key = 'SAME-KEY-C9-0001') = 1"

    # ---------- C5 / C6
    Chk C5 "after the concurrent run the audit chain verifies, the ledger matches the audit log, and there are no forks (every previous_hash used once)" `
        "(SELECT is_valid FROM fn_verify_audit_chain()) AND (SELECT count(*) = 0 FROM fn_verify_ledger_against_audit()) AND (SELECT count(*) = count(DISTINCT previous_hash) FROM ledger_audit_log)"
    Chk C6 "after the concurrent run: every transaction is balanced, and customer PKR balances equal vault cash (nothing created or lost)" `
        "NOT EXISTS (SELECT 1 FROM journal_entries GROUP BY transaction_id HAVING sum(CASE entry_type WHEN 'DEBIT' THEN amount ELSE -amount END) <> 0) AND (SELECT sum(balance) FROM v_account_balances WHERE currency_code = 'PKR') = (SELECT sum(CASE entry_type WHEN 'DEBIT' THEN amount ELSE -amount END) FROM journal_entries je JOIN ledger_accounts la USING (ledger_account_id) WHERE la.account_code = '1000-PKR')"
}
finally {
    Remove-Item -Recurse -Force $TmpDir -ErrorAction SilentlyContinue
}
