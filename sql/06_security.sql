-- 06_security.sql  -- ordinary PostgreSQL roles and grants (no Row-Level Security)
\set ON_ERROR_STOP on
SET ROLE apex_owner;
SET client_min_messages = warning;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO apex_app_user, apex_auditor;

-- Explicitly close the door on PUBLIC for every routine of the project (belt and braces with the default privileges in 02)
REVOKE ALL ON PROCEDURE sp_deposit_funds(UUID, NUMERIC, UUID, VARCHAR, VARCHAR, UUID),
                        sp_execute_transfer(UUID, UUID, NUMERIC, UUID, VARCHAR, VARCHAR, UUID),
                        sp_reverse_transaction(UUID, VARCHAR, UUID, UUID),
                        sp_set_account_status(UUID, VARCHAR, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION fn_scan_fraud_rules(), fn_verify_audit_chain(), fn_verify_ledger_against_audit(),
                       fn_recent_audit_events(INT, TEXT), fn_account_balance(UUID), fn_has_role(UUID, TEXT), fn_audit_row(), fn_create_journal_partition(DATE),
                       fn_idempotency_begin(UUID, VARCHAR, CHAR, UUID, NUMERIC, INT) FROM PUBLIC;

-- ---- apex_app_user: what the FastAPI service connects as -----------------------------------
GRANT SELECT ON roles, user_roles, customers, currencies, ledger_accounts, accounts, transactions, journal_entries,
                transaction_reversals, fraud_rules, fraud_alerts, v_account_balances, v_transfer_edges TO apex_app_user;
GRANT SELECT (user_id, email, is_active, created_at) ON users TO apex_app_user;      -- never password_hash
GRANT UPDATE (alert_status) ON fraud_alerts TO apex_app_user;                       -- alert triage is the only direct write
GRANT EXECUTE ON PROCEDURE sp_deposit_funds, sp_execute_transfer, sp_reverse_transaction, sp_set_account_status TO apex_app_user;
GRANT EXECUTE ON FUNCTION fn_scan_fraud_rules(), fn_verify_audit_chain(), fn_verify_ledger_against_audit(),
                          fn_recent_audit_events(INT, TEXT), fn_account_balance(UUID) TO apex_app_user;
-- (no INSERT/UPDATE/DELETE on any ledger table, no access to ledger_audit_log or idempotency_keys)

-- ---- apex_auditor: read-only compliance login --------------------------------------------
GRANT SELECT ON roles, user_roles, customers, currencies, ledger_accounts, accounts, transactions, journal_entries,
                transaction_reversals, idempotency_keys, fraud_rules, fraud_alerts, ledger_audit_log,
                v_account_balances, v_transfer_edges TO apex_auditor;
GRANT SELECT (user_id, email, is_active, created_at) ON users TO apex_auditor;
GRANT EXECUTE ON FUNCTION fn_verify_audit_chain(), fn_verify_ledger_against_audit(), fn_recent_audit_events(INT, TEXT), fn_account_balance(UUID) TO apex_auditor;
