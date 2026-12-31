#!/usr/bin/env bash
# run_all.sh [dbname]  -- rebuild a scratch database, then run every automated test; prints PASS/FAIL lines and a summary.
# Needs PGHOST/PGPORT/PGUSER of a superuser (e.g. export PGUSER=postgres).
set -uo pipefail
cd "$(dirname "$0")"
DB="${1:-apexledger_v34_test}"
if [[ ("$DB" == "apexledger_db" || "$DB" == "apexledger_test") && "${ALLOW_PROTECTED_DB:-0}" != "1" ]]; then
  echo "REFUSED: '$DB' is protected. Pass a scratch database name or set ALLOW_PROTECTED_DB=1." >&2
  exit 2
fi
PSQL="psql -X -q -d $DB"
./build.sh "$DB" > /dev/null || { echo "ERROR: build failed"; exit 1; }
$PSQL -v ON_ERROR_STOP=1 -f tests/00_helpers.sql || { echo "ERROR: helper schema failed"; exit 1; }
OUT=$(mktemp); trap 'rm -f "$OUT"' EXIT
{
  for f in 01_structure 02_money 03_commit_checks 04_immutability_security 05_fraud 06_audit 10_auth; do
    $PSQL -f tests/$f.sql 2>&1 | grep -E '^(PASS|FAIL)'
  done
  bash tests/07_concurrency.sh "$DB" 2>&1 | grep -E '^(PASS|FAIL)'
  bash tests/09_backup_restore.sh "$DB" 2>&1 | grep -E '^(PASS|FAIL)'
} | tee "$OUT"
PASS=$(grep -c '^PASS' "$OUT" || true); FAIL=$(grep -c '^FAIL' "$OUT" || true)
echo "SUMMARY: $PASS PASS, $FAIL FAIL"
[ "$FAIL" -eq 0 ] && [ "$PASS" -gt 0 ]          # exit code 1 if anything failed or nothing passed