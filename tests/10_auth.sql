-- 10_auth.sql -- v3.4 Phase A & database RBAC checks:
--   - fn_authenticate_user / fn_get_user_session_profile
--   - sp_set_account_status strictly ADMIN-only across all 5 seeded roles
--   - preserves 14 logical tables and T10d (no direct password_hash read)
\set ON_ERROR_STOP on
\pset tuples_only on
\pset format unaligned

SELECT current_database() AS db \gset

SELECT apex_test.check('AUTH01a', 'fn_authenticate_user authenticates cust1@apex.test with valid password and returns CUSTOMER role',
  (SELECT count(*) = 1 AND bool_and('CUSTOMER'::varchar = ANY(roles))
   FROM fn_authenticate_user('cust1@apex.test', 'Password123!')));

SELECT apex_test.check('AUTH01b', 'fn_authenticate_user returns 0 rows for invalid password',
  (SELECT count(*) = 0 FROM fn_authenticate_user('cust1@apex.test', 'WrongPassword!')));

SELECT apex_test.check('AUTH01c', 'fn_authenticate_user returns 0 rows for non-existent email',
  (SELECT count(*) = 0 FROM fn_authenticate_user('nobody@apex.test', 'Password123!')));

UPDATE users SET is_active = FALSE WHERE email = 'cust2@apex.test';
SELECT apex_test.check('AUTH01d', 'fn_authenticate_user rejects inactive users and fn_get_user_session_profile reflects is_active=false',
  (SELECT count(*) = 0 FROM fn_authenticate_user('cust2@apex.test', 'Password123!'))
  AND (SELECT bool_and(is_active = FALSE) FROM fn_get_user_session_profile(apex_test.usr('cust2@apex.test'))));
UPDATE users SET is_active = TRUE WHERE email = 'cust2@apex.test';

SELECT apex_test.check('AUTH01e', 'fn_get_user_session_profile resolves live seeded roles for all 5 roles',
  (SELECT 'CUSTOMER'::varchar = ANY(roles) FROM fn_get_user_session_profile(apex_test.usr('cust1@apex.test')))
  AND (SELECT 'TELLER'::varchar = ANY(roles) FROM fn_get_user_session_profile(apex_test.usr('teller@apex.test')))
  AND (SELECT 'ADMIN'::varchar = ANY(roles) FROM fn_get_user_session_profile(apex_test.usr('admin@apex.test')))
  AND (SELECT 'COMPLIANCE_OFFICER'::varchar = ANY(roles) FROM fn_get_user_session_profile(apex_test.usr('compliance@apex.test')))
  AND (SELECT 'AUDITOR'::varchar = ANY(roles) FROM fn_get_user_session_profile(apex_test.usr('auditor@apex.test'))));

\c :db apex_app_user
SELECT apex_test.check('AUTH01f', 'apex_app_user can call fn_authenticate_user and fn_get_user_session_profile',
  (SELECT count(*) = 1 FROM fn_authenticate_user('admin@apex.test', 'Password123!'))
  AND (SELECT 'ADMIN'::varchar = ANY(roles) FROM fn_get_user_session_profile(
      (SELECT user_id FROM fn_authenticate_user('admin@apex.test', 'Password123!')))));

SELECT apex_test.expect_err('AUTH01g', 'apex_app_user still cannot read users.password_hash directly',
  $$SELECT password_hash FROM users$$, 'SQLSTATE 42501');
\c :db postgres

SELECT apex_test.mk('AUTH-A1', 'cust1@apex.test', 'PKR', 200) IS NOT NULL AS _ \gset
SELECT apex_test.acct('AUTH-A1') AS auth_acct \gset

SELECT apex_test.expect_err('AUTH02a', 'TELLER cannot change account status (ADMIN-only)',
  format($$CALL sp_set_account_status('%s', 'FROZEN', '%s')$$, :'auth_acct', apex_test.usr('teller@apex.test')), 'NOT_AUTHORIZED');
SELECT apex_test.expect_err('AUTH02b', 'COMPLIANCE_OFFICER cannot change account status (ADMIN-only)',
  format($$CALL sp_set_account_status('%s', 'FROZEN', '%s')$$, :'auth_acct', apex_test.usr('compliance@apex.test')), 'NOT_AUTHORIZED');
SELECT apex_test.expect_err('AUTH02c', 'CUSTOMER cannot change account status (ADMIN-only)',
  format($$CALL sp_set_account_status('%s', 'FROZEN', '%s')$$, :'auth_acct', apex_test.usr('cust1@apex.test')), 'NOT_AUTHORIZED');
SELECT apex_test.expect_err('AUTH02d', 'AUDITOR cannot change account status (ADMIN-only)',
  format($$CALL sp_set_account_status('%s', 'FROZEN', '%s')$$, :'auth_acct', apex_test.usr('auditor@apex.test')), 'NOT_AUTHORIZED');

CALL sp_set_account_status(:'auth_acct', 'FROZEN', apex_test.usr('admin@apex.test'));
SELECT apex_test.check('AUTH02e', 'ADMIN can freeze account',
  (SELECT status = 'FROZEN' FROM accounts WHERE account_id = :'auth_acct'));
CALL sp_set_account_status(:'auth_acct', 'ACTIVE', apex_test.usr('admin@apex.test'));
SELECT apex_test.check('AUTH02f', 'ADMIN can activate account',
  (SELECT status = 'ACTIVE' FROM accounts WHERE account_id = :'auth_acct'));

SELECT apex_test.check('AUTH03', 'schema remains strictly 14 logical base/partitioned tables',
  (SELECT count(*) = 14 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition));

-- ================= REG01: Customer registration & onboarding ========================================
\c :db apex_app_user
SELECT user_id AS reg_uid, account_number AS reg_acct
FROM fn_register_customer('sqlreg@apex.test', 'SecurePass99!', 'Sql Onboarded', 'NID-SQL-REG-01', 'PKR', 'CHECKING') \gset

SELECT apex_test.check('REG01a', 'fn_register_customer creates active user with ONLY CUSTOMER role and returns ACTIVE account',
  (SELECT (SELECT roles FROM fn_get_user_session_profile(:'reg_uid')) = ARRAY['CUSTOMER']::varchar[])
  AND (SELECT status = 'ACTIVE' FROM accounts WHERE account_number = :'reg_acct'));

SELECT apex_test.check('REG01b', 'newly registered customer starts with strictly 0.00 derived balance',
  (SELECT fn_account_balance(account_id) = 0.00 FROM accounts WHERE account_number = :'reg_acct'));

SELECT apex_test.expect_err('REG01c', 'duplicate email during registration -> EMAIL_EXISTS',
  $$SELECT * FROM fn_register_customer('sqlreg@apex.test', 'SecurePass99!', 'Dup Email', 'NID-SQL-REG-99', 'PKR', 'CHECKING')$$, 'EMAIL_EXISTS');

SELECT apex_test.expect_err('REG01d', 'duplicate national ID during registration -> NATIONAL_ID_EXISTS',
  $$SELECT * FROM fn_register_customer('sqlreg2@apex.test', 'SecurePass99!', 'Dup NID', 'NID-SQL-REG-01', 'PKR', 'CHECKING')$$, 'NATIONAL_ID_EXISTS');
\c :db postgres
