# build.ps1 [dbname]  -- build a clean ApexLedger database on Windows PowerShell.
# Protected databases (apexledger_db, apexledger_test) require -ForceProtected to rebuild.
param(
    [string]$Db = "apexledger_v34_test",
    [switch]$ForceProtected
)
$ErrorActionPreference = "Continue"
$ProtectedDbs = @("apexledger_db", "apexledger_test")
if (($ProtectedDbs -contains $Db) -and -not $ForceProtected) {
    Write-Host "REFUSED: '$Db' is a protected database. Pass a scratch name (e.g. apexledger_v34_test) or -ForceProtected with explicit authorization."
    exit 2
}
$SqlDir = Join-Path $PSScriptRoot "sql"
$PsqlArgs = @("-X", "-q", "-w", "-v", "ON_ERROR_STOP=1")      # -w: never prompt for a password, fail instead of hanging

if (-not (Get-Command psql -ErrorAction SilentlyContinue)) {
    Write-Host "ERROR: psql was not found on PATH (add C:\Program Files\PostgreSQL\16\bin)."; exit 1
}
& psql @PsqlArgs -At -d postgres -c "SELECT 1" | Out-Null
if ($LASTEXITCODE -ne 0) {
    Write-Host "ERROR: cannot connect to PostgreSQL without a prompt. Check PGHOST / PGPORT / PGUSER and run .\setup_pgpass.ps1 (Appendix D)."; exit 1
}

& psql @PsqlArgs -d postgres -v "dbname=$Db" -f (Join-Path $SqlDir "01_roles_db.sql")
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

foreach ($f in @("02_schema", "03_triggers", "04_routines", "05_fraud_audit_fns", "06_security", "07_seed", "09_auth")) {
    & psql @PsqlArgs -d $Db -f (Join-Path $SqlDir "$f.sql")
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
Write-Host "built $Db"
