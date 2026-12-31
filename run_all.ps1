# run_all.ps1 [dbname]  -- rebuild a scratch database and run SQL, concurrency (pgbench), and backup/restore tests on Windows.
# Protected databases (apexledger_db, apexledger_test) require -ForceProtected.
param(
    [string]$Db = "apexledger_v34_test",
    [switch]$ForceProtected
)
$ErrorActionPreference = "Continue"
$ProtectedDbs = @("apexledger_db", "apexledger_test")
if (($ProtectedDbs -contains $Db) -and -not $ForceProtected) {
    Write-Host "REFUSED: '$Db' is a protected database. Use apexledger_v34_test or pass -ForceProtected with explicit authorization."
    exit 2
}
$Root = $PSScriptRoot
$Tests = Join-Path $Root "tests"

if ($ForceProtected) {
    & (Join-Path $Root "build.ps1") -Db $Db -ForceProtected | Out-Null
} else {
    & (Join-Path $Root "build.ps1") -Db $Db | Out-Null
}
if ($LASTEXITCODE -ne 0) { Write-Host "ERROR: build failed (exit $LASTEXITCODE)"; exit 1 }

# the test files switch sessions with \c to apex_app_user / apex_auditor: make sure those logins need no prompt
foreach ($r in @("apex_app_user", "apex_auditor")) {
    & psql -X -q -w -At -d $Db -U $r -c "SELECT 1" 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Host "ERROR: role $r cannot log in without a prompt. Run .\setup_pgpass.ps1 (Appendix D) and retry."; exit 1
    }
}

& psql -X -q -w -d $Db -v ON_ERROR_STOP=1 -f (Join-Path $Tests "00_helpers.sql")
if ($LASTEXITCODE -ne 0) { Write-Host "ERROR: helper schema failed (exit $LASTEXITCODE)"; exit 1 }

$All = New-Object System.Collections.Generic.List[string]
function Add-Results($Lines) {
    foreach ($l in $Lines) { Write-Output $l; $All.Add([string]$l) }
}
foreach ($f in @("01_structure", "02_money", "03_commit_checks", "04_immutability_security", "05_fraud", "06_audit", "10_auth")) {
    Add-Results (& psql -X -q -w -d $Db -f (Join-Path $Tests "$f.sql") 2>&1 |
        Select-String -Pattern "^(PASS|FAIL)" | ForEach-Object { $_.Line })
}
Add-Results (& (Join-Path $Tests "07_concurrency.ps1") -Db $Db 2>&1 | Select-String -Pattern "^(PASS|FAIL)" | ForEach-Object { $_.Line })
Add-Results (& (Join-Path $Tests "09_backup_restore.ps1") -Src $Db 2>&1 | Select-String -Pattern "^(PASS|FAIL)" | ForEach-Object { $_.Line })

$Pass = @($All | Where-Object { $_ -match "^PASS" }).Count
$Fail = @($All | Where-Object { $_ -match "^FAIL" }).Count
Write-Output ("SUMMARY: {0} PASS, {1} FAIL" -f $Pass, $Fail)
if ($Fail -gt 0 -or $Pass -eq 0) { exit 1 }
