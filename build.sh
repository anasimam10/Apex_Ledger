#!/usr/bin/env bash
# build.sh [dbname]  -- rebuild a scratch database from scratch. Needs PGHOST/PGPORT/PGUSER of a superuser.
# Protected databases (apexledger_db, apexledger_test) require ALLOW_PROTECTED_DB=1.
set -euo pipefail
cd "$(dirname "$0")/sql"
DB="${1:-apexledger_v34_test}"
if [[ ("$DB" == "apexledger_db" || "$DB" == "apexledger_test") && "${ALLOW_PROTECTED_DB:-0}" != "1" ]]; then
  echo "REFUSED: '$DB' is protected. Pass a scratch database name or set ALLOW_PROTECTED_DB=1." >&2
  exit 2
fi
PSQL="psql -X -q -v ON_ERROR_STOP=1"
$PSQL -d postgres -v dbname="$DB" -f 01_roles_db.sql
for f in 02_schema 03_triggers 04_routines 05_fraud_audit_fns 06_security 07_seed 09_auth; do
  $PSQL -d "$DB" -f "$f.sql"
done
echo "built $DB"
