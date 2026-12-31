-- 08_demo_funds.sql  -- OPTIONAL: gives every demo account an opening balance through the real deposit procedure.
-- Do NOT run it before the automated tests in tests/ (they assume unfunded accounts and make their own deposits).
\set ON_ERROR_STOP on
SET ROLE apex_owner;
DO $$
DECLARE
    v_teller UUID := (SELECT user_id FROM users WHERE email = 'teller@apex.test');
    v_tx UUID; a RECORD;
BEGIN
    FOR a IN SELECT account_id, account_number FROM accounts ORDER BY account_number LOOP
        CALL sp_deposit_funds(a.account_id, CASE WHEN a.account_number = 'ACC-USD1' THEN 5000 ELSE 100000 END,
                              v_teller, 'DEMO-OPEN-' || a.account_number, 'Opening balance', v_tx);   -- fixed key: re-running this file cannot fund twice
    END LOOP;
END $$;
