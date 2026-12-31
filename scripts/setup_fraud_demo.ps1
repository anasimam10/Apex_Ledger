# setup_fraud_demo.ps1 -- Isolated, repeatable fraud demonstration database setup (Windows PowerShell)
# Creates/rebuilds a separate disposable database (default: apexledger_v34_demo) and executes
# real PostgreSQL deposits & transfers triggering VELOCITY_BURST (5 rapid transfers) and
# LAYERING_CHAIN (3-hop >= 50,000 PKR chain). Never touches apexledger_db or apexledger_test.
param(
    [string]$Db = "apexledger_v34_demo",
    [switch]$RunScan,
    [switch]$ForceProtected
)

$ErrorActionPreference = "Continue"
$ProtectedDbs = @("apexledger_db", "apexledger_test")
if (($ProtectedDbs -contains $Db) -and -not $ForceProtected) {
    Write-Host "REFUSED: '$Db' is a protected database. Use apexledger_v34_demo or pass -ForceProtected explicitly."
    exit 2
}

$Root = Split-Path -Parent $PSScriptRoot
if ($ForceProtected) {
    & (Join-Path $Root "build.ps1") -Db $Db -ForceProtected
} else {
    & (Join-Path $Root "build.ps1") -Db $Db
}
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$Sql = @"
\set ON_ERROR_STOP on
SET ROLE apex_app_user;

SELECT user_id AS u_teller FROM users WHERE email = 'teller@apex.test' \gset
SELECT user_id AS u_c1 FROM users WHERE email = 'cust1@apex.test' \gset
SELECT user_id AS u_c3 FROM users WHERE email = 'cust3@apex.test' \gset
SELECT user_id AS u_c4 FROM users WHERE email = 'cust4@apex.test' \gset
SELECT user_id AS u_c5 FROM users WHERE email = 'cust5@apex.test' \gset

SELECT account_id AS a1 FROM accounts WHERE account_number = 'ACC-0001' \gset
SELECT account_id AS a2 FROM accounts WHERE account_number = 'ACC-0002' \gset
SELECT account_id AS a3 FROM accounts WHERE account_number = 'ACC-0003' \gset
SELECT account_id AS a4 FROM accounts WHERE account_number = 'ACC-0004' \gset
SELECT account_id AS a5 FROM accounts WHERE account_number = 'ACC-0005' \gset
SELECT account_id AS a6 FROM accounts WHERE account_number = 'ACC-0006' \gset

-- Fund Velocity source (ACC-0001) and Layering origin (ACC-0003) via sp_deposit_funds
CALL sp_deposit_funds(:'a1', 25000.00, :'u_teller', 'DEMO-FUND-VEL-001', 'Velocity demo opening cash', NULL);
CALL sp_deposit_funds(:'a3', 75000.00, :'u_teller', 'DEMO-FUND-LAY-001', 'Layering demo opening cash', NULL);

-- Pattern A: VELOCITY_BURST (5 rapid transfers from ACC-0001 within 60s window)
CALL sp_execute_transfer(:'a1', :'a2', 1500.00, :'u_c1', 'DEMO-VEL-BURST-1', 'Velocity burst transfer #1', NULL);
CALL sp_execute_transfer(:'a1', :'a2', 1500.00, :'u_c1', 'DEMO-VEL-BURST-2', 'Velocity burst transfer #2', NULL);
CALL sp_execute_transfer(:'a1', :'a2', 1500.00, :'u_c1', 'DEMO-VEL-BURST-3', 'Velocity burst transfer #3', NULL);
CALL sp_execute_transfer(:'a1', :'a2', 1500.00, :'u_c1', 'DEMO-VEL-BURST-4', 'Velocity burst transfer #4', NULL);
CALL sp_execute_transfer(:'a1', :'a2', 1500.00, :'u_c1', 'DEMO-VEL-BURST-5', 'Velocity burst transfer #5', NULL);

-- Pattern B: LAYERING_CHAIN (3 qualifying hops >= 50,000 PKR with strictly advancing timestamps)
CALL sp_execute_transfer(:'a3', :'a4', 60000.00, :'u_c3', 'DEMO-LAY-HOP-1', 'Layering hop 1 (ACC-0003 -> ACC-0004)', NULL);
SELECT pg_sleep(0.05);
CALL sp_execute_transfer(:'a4', :'a5', 58000.00, :'u_c4', 'DEMO-LAY-HOP-2', 'Layering hop 2 (ACC-0004 -> ACC-0005)', NULL);
SELECT pg_sleep(0.05);
CALL sp_execute_transfer(:'a5', :'a6', 55000.00, :'u_c5', 'DEMO-LAY-HOP-3', 'Layering hop 3 (ACC-0005 -> ACC-0006)', NULL);
"@

$TmpSql = Join-Path ([System.IO.Path]::GetTempPath()) ("apex_fraud_demo_" + [System.Guid]::NewGuid().ToString("N") + ".sql")
try {
    [System.IO.File]::WriteAllText($TmpSql, $Sql + "`n", [System.Text.UTF8Encoding]::new($false))
    & psql -X -w -d $Db -f $TmpSql
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    if ($RunScan) {
        & psql -X -w -d $Db -U apex_app_user -c "SELECT rule_code, alerts_recorded FROM fn_scan_fraud_rules();"
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
}
finally {
    Remove-Item -Force $TmpSql -ErrorAction SilentlyContinue
}

Write-Host ""
Write-Host "Isolated fraud demo database '$Db' is ready."
Write-Host "Next: Point APEX_DSN to '$Db', sign in as compliance@apex.test, open Risk Monitor, and click 'Run Fraud Scan'."
