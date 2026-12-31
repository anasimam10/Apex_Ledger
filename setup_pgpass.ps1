# setup_pgpass.ps1 -- one-time Windows setup: lets psql / pgbench / pg_dump log in WITHOUT a password prompt.
#   * creates %APPDATA%\postgresql\ if it does not exist, and pgpass.conf inside it (or the file named by $env:PGPASSFILE)
#   * asks for the postgres superuser password (hidden input; it is never printed and never stored in the repository)
#   * adds the three demo role passwords from sql\01_roles_db.sql (classroom placeholders, change them for anything real)
#   * safe to re-run: it replaces only its own entries (same host:port:*:user) and keeps every other line
# Needs the same host/port the scripts use: $env:PGHOST (default localhost) and $env:PGPORT (default 5432).
param([string]$SuperUser = "postgres")
$ErrorActionPreference = "Stop"
$HostName = if ($env:PGHOST) { $env:PGHOST } else { "localhost" }
$Port     = if ($env:PGPORT) { $env:PGPORT } else { "5432" }
$File     = if ($env:PGPASSFILE) { $env:PGPASSFILE } else { Join-Path $env:APPDATA "postgresql\pgpass.conf" }

$Secure = Read-Host -Prompt "Password of PostgreSQL user '$SuperUser' (input hidden)" -AsSecureString
$Bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($Secure)
try { $SuperPw = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($Bstr) }
finally { [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($Bstr) }
if ([string]::IsNullOrEmpty($SuperPw)) { Write-Host "ERROR: empty password, nothing written."; exit 1 }

function Esc([string]$s) { $s.Replace('\', '\\').Replace(':', '\:') }       # pgpass escaping: \ and :
$Entries = [ordered]@{
    $SuperUser      = $SuperPw
    "apex_owner"    = "change_me_owner"
    "apex_app_user" = "change_me_app"
    "apex_auditor"  = "change_me_auditor"
}
$Dir = Split-Path -Parent $File
if (-not (Test-Path $Dir)) { New-Item -ItemType Directory -Path $Dir -Force | Out-Null }

$Keep = @()
if (Test-Path $File) {
    $Mine = @($Entries.Keys | ForEach-Object { "{0}:{1}:*:{2}:" -f $HostName, $Port, $_ })
    $Keep = @(Get-Content -Path $File | Where-Object { $l = $_; $l.Trim() -ne "" -and -not ($Mine | Where-Object { $l.StartsWith($_) }) })
}
$New = foreach ($k in $Entries.Keys) { "{0}:{1}:*:{2}:{3}" -f $HostName, $Port, $k, (Esc $Entries[$k]) }
$Text = (($Keep + $New) -join "`r`n") + "`r`n"
# ASCII, no BOM: PowerShell 5.1 redirection (>) would write UTF-16 and libpq would silently ignore the file
[System.IO.File]::WriteAllText($File, $Text, [System.Text.ASCIIEncoding]::new())
Write-Host "Wrote $($New.Count) entries for ${HostName}:${Port} to $File (passwords not shown)."

# self-check, non-interactive (-w): the superuser must now be able to connect
$env:PGPASSFILE = $File
& psql -X -q -w -At -h $HostName -p $Port -U $SuperUser -d postgres -c "SELECT 'superuser login OK'"
if ($LASTEXITCODE -ne 0) { Write-Host "Superuser login failed: check the password, host and port (PostgreSQL may be listening on another port, e.g. 5433)."; exit 1 }
Write-Host "The three apex_* roles are created later by build.ps1; run .\run_all.ps1 afterwards (it re-checks their logins)."
