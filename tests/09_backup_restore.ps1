# 09_backup_restore.ps1 [Src]  -- T12: logical backup and restore into a unique temporary database on Windows PowerShell.
param([string]$Src = "apexledger_v34_test")
$ErrorActionPreference = "Continue"
$Dst = "apexledger_restored_" + [System.Guid]::NewGuid().ToString("N").Substring(0, 8)
$Dump = Join-Path ([System.IO.Path]::GetTempPath()) ("apex_" + [System.Guid]::NewGuid().ToString("N") + ".dump")
$CreatedDst = $false

$StatsQuery = @"
SELECT (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND NOT c.relispartition)
  || '|' || (SELECT count(*) FROM transactions) || '|' || (SELECT count(*) FROM journal_entries) || '|' || (SELECT count(*) FROM ledger_audit_log)
  || '|' || (SELECT coalesce(sum(balance),0) FROM v_account_balances) || '|' || (SELECT head_hash FROM fn_verify_audit_chain())
"@

function Scalar([string]$Db, [string]$Sql) { "$(& psql -X -q -w -At -d $Db -c $Sql)".Trim() }   # null-safe

try {
    & pg_dump -Fc -d $Src -f $Dump
    if ($LASTEXITCODE -ne 0) { Write-Output "FAIL T12 - pg_dump failed (exit $LASTEXITCODE)"; return }
    & psql -X -q -w -At -d postgres -c "DROP DATABASE IF EXISTS $Dst" -c "CREATE DATABASE $Dst OWNER apex_owner" | Out-Null
    if ($LASTEXITCODE -ne 0) { Write-Output "FAIL T12 - could not create $Dst (exit $LASTEXITCODE)"; return }
    $CreatedDst = $true
    $RestoreLog = & pg_restore -d $Dst --no-owner --role=apex_owner $Dump 2>&1     # read ALL output; never cut the pipe early
    if ($LASTEXITCODE -ne 0) { Write-Host "pg_restore exit code $LASTEXITCODE (the comparison below decides):"; $RestoreLog | Select-Object -First 5 | ForEach-Object { Write-Host "$_" } }

    $A = Scalar $Src $StatsQuery
    $B = Scalar $Dst $StatsQuery
    $V = Scalar $Dst "SELECT is_valid FROM fn_verify_audit_chain()"

    $Res = if ($A -ne "" -and $A -eq $B -and $V -eq "t") { "PASS" } else { "FAIL" }
    Write-Output "$Res T12 - restored copy has the same 14 tables, row counts, balance total and audit head hash, and its chain verifies ($B)"
}
finally {
    if ($CreatedDst) {
        & psql -X -q -w -At -d postgres -c "DROP DATABASE IF EXISTS $Dst" | Out-Null
    }
    Remove-Item -Force $Dump -ErrorAction SilentlyContinue
}
