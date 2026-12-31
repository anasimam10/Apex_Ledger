#!/usr/bin/env bash
# 09_backup_restore.sh [dbname]  -- T12: logical backup and restore into a unique fresh database, then compare.
# Needs PGHOST/PGPORT/PGUSER (superuser).  The roles apex_owner/apex_app_user/apex_auditor must already exist (cluster-wide objects).
set -uo pipefail
SRC="${1:-apexledger_v34_test}"; DST="apexledger_restored_$$"; DUMP=$(mktemp -u).dump
trap 'psql -X -q -At -d postgres -c "DROP DATABASE IF EXISTS $DST" >/dev/null 2>&1 || true; rm -f "$DUMP"' EXIT
Q="psql -X -q -At"
pg_dump -Fc -d $SRC -f "$DUMP" || { echo "FAIL T12 - pg_dump failed"; exit 1; }
$Q -d postgres -c "DROP DATABASE IF EXISTS $DST" -c "CREATE DATABASE $DST OWNER apex_owner" || { echo "FAIL T12 - could not create $DST"; exit 1; }
pg_restore -d $DST --no-owner --role=apex_owner "$DUMP" 2>&1 | grep -v "^$" | head -5
stats="SELECT (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND NOT c.relispartition)
  || '|' || (SELECT count(*) FROM transactions) || '|' || (SELECT count(*) FROM journal_entries) || '|' || (SELECT count(*) FROM ledger_audit_log)
  || '|' || (SELECT coalesce(sum(balance),0) FROM v_account_balances) || '|' || (SELECT head_hash FROM fn_verify_audit_chain())"
A=$($Q -d $SRC -c "$stats"); B=$($Q -d $DST -c "$stats")
V=$($Q -d $DST -c "SELECT is_valid FROM fn_verify_audit_chain()")
if [ "$A" = "$B" ] && [ "$V" = "t" ]; then R=PASS; else R=FAIL; fi
echo "$R T12 - restored copy has the same 14 tables, row counts, balance total and audit head hash, and its chain verifies ($B)"
$Q -d postgres -c "DROP DATABASE IF EXISTS $DST"
