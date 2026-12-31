-- 07_seed.sql  -- reference data and demo users (deterministic; safe to run once on a fresh database)
-- Demo password for every seeded login: Password123!   (stored only as a bcrypt hash)
\set ON_ERROR_STOP on
SET ROLE apex_owner;
SET client_min_messages = warning;

INSERT INTO currencies (currency_code, currency_name) VALUES ('PKR','Pakistani Rupee'), ('USD','US Dollar');

INSERT INTO roles (role_name, description) VALUES
 ('ADMIN','Full operational control; may reverse transactions'),
 ('COMPLIANCE_OFFICER','Reviews alerts; may reverse transactions and freeze accounts'),
 ('TELLER','Posts deposits and changes account status'),
 ('AUDITOR','Read-only access to everything including the audit log'),
 ('CUSTOMER','Owns accounts and transfers from them');

INSERT INTO ledger_accounts (account_code, account_name, classification, currency_code) VALUES
 ('1000-PKR','Vault cash (PKR)',         'ASSET',     'PKR'),
 ('2000-PKR','Customer deposits (PKR)',  'LIABILITY', 'PKR'),
 ('1000-USD','Vault cash (USD)',         'ASSET',     'USD'),
 ('2000-USD','Customer deposits (USD)',  'LIABILITY', 'USD');

INSERT INTO users (email, password_hash)
SELECT e, crypt('Password123!', gen_salt('bf'))
FROM unnest(ARRAY['admin@apex.test','teller@apex.test','auditor@apex.test','compliance@apex.test']) e;
INSERT INTO user_roles (user_id, role_id)
SELECT u.user_id, r.role_id FROM users u JOIN roles r
  ON (u.email, r.role_name) IN (('admin@apex.test','ADMIN'), ('teller@apex.test','TELLER'),
                                ('auditor@apex.test','AUDITOR'), ('compliance@apex.test','COMPLIANCE_OFFICER'));

-- 13 customers: cust1..cust12 own PKR accounts ACC-0001..ACC-0012, cust13 owns the USD account ACC-USD1
INSERT INTO users (email, password_hash)
SELECT 'cust' || g || '@apex.test', crypt('Password123!', gen_salt('bf')) FROM generate_series(1, 13) g;
INSERT INTO user_roles (user_id, role_id)
SELECT u.user_id, (SELECT role_id FROM roles WHERE role_name = 'CUSTOMER') FROM users u WHERE u.email LIKE 'cust%@apex.test';
INSERT INTO customers (user_id, national_id, full_name, kyc_status)
SELECT u.user_id, '42101-' || lpad(substr(u.email, 5, position('@' IN u.email) - 5), 7, '0'),
       'Customer ' || substr(u.email, 5, position('@' IN u.email) - 5), 'VERIFIED'
FROM users u WHERE u.email LIKE 'cust%@apex.test';

INSERT INTO accounts (customer_id, ledger_account_id, account_number, account_type)
SELECT c.customer_id,
       (SELECT ledger_account_id FROM ledger_accounts WHERE account_code = CASE WHEN n = 13 THEN '2000-USD' ELSE '2000-PKR' END),
       CASE WHEN n = 13 THEN 'ACC-USD1' ELSE 'ACC-' || lpad(n::text, 4, '0') END,
       'CHECKING'
FROM (SELECT customer_id, substr(national_id, 7)::int AS n FROM customers) c;

INSERT INTO fraud_rules (rule_code, rule_name, min_count, min_amount, window_seconds, severity) VALUES
 ('VELOCITY_BURST', 'At least min_count transfers from one account within window_seconds', 5, 0,     60,    'MEDIUM'),
 ('LAYERING_CHAIN', 'Large money passed on through min_count or more hops within window_seconds', 3, 50000, 86400, 'HIGH');
