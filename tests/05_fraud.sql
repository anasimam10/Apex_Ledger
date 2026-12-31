-- 05_fraud.sql  -- T08: fraud scan scenarios (all data is created through the real procedures, one transaction per statement)
\set ON_ERROR_STOP off
\pset tuples_only on
\pset format unaligned

-- S1 burst: 5 transfers of 10 from F1-A within seconds (rule: 5 in 60 s)         -> 1 VELOCITY_BURST alert
-- S2 below threshold: 4 transfers from F2-A                                       -> no alert
-- S3 chain C1 -> C2 -> C3 -> C4, 60,000 per hop                                    -> 1 LAYERING_CHAIN alert, 3 hops
-- S4 chain with hops of 40,000 (< 50,000)                                          -> no alert
-- S5 chain of only 2 hops (60,000)                                                 -> no alert
-- S6 chain D1 -> D2 -> D3 -> D4 -> D5                                              -> ONE alert for the whole chain, 4 hops
-- S7 ring E1 -> E2 -> E3 -> E1 (60,000)                                            -> no alert (rings are NOT claimed)
SELECT apex_test.mk('F1-A','cust1@apex.test','PKR',1000), apex_test.mk('F1-B','cust2@apex.test'),
       apex_test.mk('F2-A','cust3@apex.test','PKR',1000), apex_test.mk('F2-B','cust4@apex.test') \gset
SELECT $$SELECT apex_test.xfer('F1-A','F1-B',10)$$ FROM generate_series(1,5) \gexec
SELECT $$SELECT apex_test.xfer('F2-A','F2-B',10)$$ FROM generate_series(1,4) \gexec

SELECT format($$SELECT apex_test.mk('%s%s','cust%s@apex.test')$$, p, g, 4 + g) FROM unnest(ARRAY['C','G','D']) p, generate_series(1,5) g
 WHERE (p = 'C' AND g <= 4) OR (p = 'G' AND g <= 4) OR (p = 'D' AND g <= 5) \gexec
SELECT apex_test.mk('H1','cust5@apex.test'), apex_test.mk('H2','cust6@apex.test'), apex_test.mk('H3','cust7@apex.test') \gset
SELECT apex_test.dep('C1', 60000), apex_test.dep('G1', 40000), apex_test.dep('H1', 60000), apex_test.dep('D1', 60000) \gset
SELECT format($$SELECT apex_test.xfer('C%s','C%s',60000)$$, g, g+1) FROM generate_series(1,3) g \gexec
SELECT format($$SELECT apex_test.xfer('G%s','G%s',40000)$$, g, g+1) FROM generate_series(1,3) g \gexec
SELECT format($$SELECT apex_test.xfer('H%s','H%s',60000)$$, g, g+1) FROM generate_series(1,2) g \gexec
SELECT format($$SELECT apex_test.xfer('D%s','D%s',60000)$$, g, g+1) FROM generate_series(1,4) g \gexec
SELECT apex_test.mk('E1','cust1@apex.test','PKR',60000), apex_test.mk('E2','cust2@apex.test'), apex_test.mk('E3','cust3@apex.test') \gset
SELECT $$SELECT apex_test.xfer('E1','E2',60000)$$ \gexec
SELECT $$SELECT apex_test.xfer('E2','E3',60000)$$ \gexec
SELECT $$SELECT apex_test.xfer('E3','E1',60000)$$ \gexec

SELECT string_agg(rule_code || '=' || alerts_recorded, ',' ORDER BY rule_code) AS first_scan FROM fn_scan_fraud_rules() \gset
SELECT apex_test.check('T08a', 'scan 1 records 1 velocity alert and 2 chain alerts (S3 and S6): ' || :'first_scan',
                       :'first_scan' = 'LAYERING_CHAIN=2,VELOCITY_BURST=1');
SELECT apex_test.check('T08b', 'velocity alert is for F1-A, raised at the 5th transfer, evidence explains it',
  (SELECT count(*) = 1 AND bool_and(a.account_id = apex_test.acct('F1-A') AND (evidence_data->>'transfers_in_window')::int = 5
          AND (evidence_data->>'total_amount')::numeric = 50 AND (evidence_data->>'threshold')::int = 5)
   FROM fraud_alerts a JOIN fraud_rules r USING (rule_id) WHERE r.rule_code = 'VELOCITY_BURST'));
SELECT apex_test.check('T08c', 'no alert for 4 transfers (below the threshold)',
  NOT EXISTS (SELECT 1 FROM fraud_alerts WHERE account_id = apex_test.acct('F2-A')));
SELECT apex_test.check('T08d', 'S3: one 3-hop chain alert whose path is C1 -> C2 -> C3 -> C4',
  (SELECT count(*) = 1 AND bool_and((evidence_data->>'hops')::int = 3 AND evidence_data->'account_path' = '["C1","C2","C3","C4"]'::jsonb)
   FROM fraud_alerts WHERE account_id = apex_test.acct('C1')));
SELECT apex_test.check('T08e', 'S6: ONE alert for the 4-hop chain D1..D5 (the sub-chains starting at D2, D3 are not alerted again)',
  (SELECT count(*) = 1 AND bool_and((evidence_data->>'hops')::int = 4) FROM fraud_alerts
   WHERE account_id IN (SELECT account_id FROM accounts WHERE account_number LIKE 'D_')));
SELECT apex_test.check('T08f', 'S4 (small hops), S5 (2 hops) and S7 (ring) produce no chain alert',
  NOT EXISTS (SELECT 1 FROM fraud_alerts WHERE account_id IN (SELECT account_id FROM accounts WHERE account_number ~ '^(G|H|E)[0-9]$')));
SELECT apex_test.check('T08g', 'every alert carries a rule, an account and a transaction (explainable, linkable)',
  (SELECT bool_and(rule_id IS NOT NULL AND account_id IS NOT NULL AND transaction_id IS NOT NULL AND jsonb_typeof(evidence_data) = 'object') FROM fraud_alerts));

SELECT string_agg(rule_code || '=' || alerts_recorded, ',' ORDER BY rule_code) AS second_scan FROM fn_scan_fraud_rules() \gset
SELECT apex_test.check('T08h', 'scanning again creates no duplicates: ' || :'second_scan', :'second_scan' = 'LAYERING_CHAIN=0,VELOCITY_BURST=0');
SELECT apex_test.xfer('F1-A','F1-B',10) IS NOT NULL AS _ \gset
SELECT string_agg(rule_code || '=' || alerts_recorded, ',' ORDER BY rule_code) AS third_scan FROM fn_scan_fraud_rules() \gset
SELECT apex_test.check('T08i', 'a 6th transfer inside the same burst raises no second alert: ' || :'third_scan', :'third_scan' = 'LAYERING_CHAIN=0,VELOCITY_BURST=0');
UPDATE fraud_rules SET is_enabled = false WHERE rule_code = 'VELOCITY_BURST';
SELECT apex_test.check('T08j', 'a disabled rule is skipped (only LAYERING_CHAIN is reported)', (SELECT count(*) = 1 AND min(rule_code) = 'LAYERING_CHAIN' FROM fn_scan_fraud_rules()));
UPDATE fraud_rules SET is_enabled = true WHERE rule_code = 'VELOCITY_BURST';
UPDATE fraud_alerts SET alert_status = 'DISMISSED' WHERE alert_id = (SELECT min(alert_id) FROM fraud_alerts);
SELECT apex_test.check('T08k', 'alert triage works: an alert can move OPEN -> DISMISSED', (SELECT count(*) = 1 FROM fraud_alerts WHERE alert_status = 'DISMISSED'));

-- ================= T08l-T08s: REVERSED transfers are not fraud evidence ============================================
-- R1  velocity: 5 transfers of 10, the first one is REVERSED before any scan        -> 4 active edges   -> no alert
-- R2  chain R2-1 -> R2-2 -> R2-3 -> R2-4 (3 hops of 60,000), last hop REVERSED      -> 2 active hops    -> no alert
-- R3  the same 3-hop chain, not reversed (control)                                  -> 1 LAYERING_CHAIN alert
-- R4  velocity burst of 5, not reversed before the scan (control)                   -> 1 VELOCITY_BURST alert; the alert's
--     transaction (the 5th transfer) is reversed AFTER the scan                     -> the alert must stay as history
SELECT apex_test.mk('R1-A','cust1@apex.test','PKR',1000), apex_test.mk('R1-B','cust2@apex.test'),
       apex_test.mk('R4-A','cust3@apex.test','PKR',1000), apex_test.mk('R4-B','cust4@apex.test') \gset
SELECT format($$SELECT apex_test.mk('R%s-%s','cust%s@apex.test')$$, c, g, 4 + g) FROM unnest(ARRAY[2, 3]) c, generate_series(1,4) g \gexec
SELECT apex_test.dep('R2-1', 60000), apex_test.dep('R3-1', 60000) \gset
SELECT apex_test.xfer('R1-A','R1-B',10) AS r1t1 \gset
SELECT $$SELECT apex_test.xfer('R1-A','R1-B',10)$$ FROM generate_series(1,4) \gexec
SELECT apex_test.xfer('R2-1','R2-2',60000) AS r2h1 \gset
SELECT apex_test.xfer('R2-2','R2-3',60000) AS r2h2 \gset
SELECT apex_test.xfer('R2-3','R2-4',60000) AS r2h3 \gset
SELECT apex_test.xfer('R3-1','R3-2',60000) AS r3h1 \gset
SELECT apex_test.xfer('R3-2','R3-3',60000) AS r3h2 \gset
SELECT apex_test.xfer('R3-3','R3-4',60000) AS r3h3 \gset
SELECT $$SELECT apex_test.xfer('R4-A','R4-B',10)$$ FROM generate_series(1,4) \gexec
SELECT apex_test.xfer('R4-A','R4-B',10) AS r4t5 \gset

SELECT apex_test.check('T08l', 'before the reversals all qualifying transfers are active edges (R1: 5, R2: 3, R3: 3, R4: 5)',
  (SELECT count(*) FILTER (WHERE from_account = apex_test.acct('R1-A')) = 5
      AND count(*) FILTER (WHERE from_account IN (SELECT account_id FROM accounts WHERE account_number LIKE 'R2-_')) = 3
      AND count(*) FILTER (WHERE from_account IN (SELECT account_id FROM accounts WHERE account_number LIKE 'R3-_')) = 3
      AND count(*) FILTER (WHERE from_account = apex_test.acct('R4-A')) = 5
   FROM v_transfer_edges));
SELECT apex_test.rev(:'r1t1') AS r1rev \gset
SELECT apex_test.rev(:'r2h3') AS r2rev \gset
SELECT apex_test.check('T08m', 'a reversed transfer is no longer an edge, and its REVERSAL transaction never was',
  (SELECT count(*) FROM v_transfer_edges WHERE from_account = apex_test.acct('R1-A')) = 4
  AND NOT EXISTS (SELECT 1 FROM v_transfer_edges WHERE transaction_id IN (:'r1t1', :'r2h3', :'r1rev', :'r2rev'))
  AND (SELECT count(*) FROM v_transfer_edges WHERE from_account IN (SELECT account_id FROM accounts WHERE account_number LIKE 'R2-_')) = 2);

SELECT string_agg(rule_code || '=' || alerts_recorded, ',' ORDER BY rule_code) AS scan_r FROM fn_scan_fraud_rules() \gset
SELECT apex_test.check('T08n', 'scan after the reversals: only the two controls alert: ' || :'scan_r', :'scan_r' = 'LAYERING_CHAIN=1,VELOCITY_BURST=1');
SELECT apex_test.check('T08o', 'VELOCITY_BURST: R1 (5 sent, 1 reversed = 4 active) raised no alert; the R4 control did',
  NOT EXISTS (SELECT 1 FROM fraud_alerts WHERE account_id = apex_test.acct('R1-A'))
  AND (SELECT count(*) FROM fraud_alerts WHERE account_id = apex_test.acct('R4-A')) = 1);
SELECT apex_test.check('T08p', 'LAYERING_CHAIN: R2 (last hop reversed = 2 active hops) raised no alert; the R3 control did (3 hops)',
  NOT EXISTS (SELECT 1 FROM fraud_alerts WHERE account_id = apex_test.acct('R2-1'))
  AND (SELECT count(*) = 1 AND bool_and((evidence_data->>'hops')::int = 3) FROM fraud_alerts WHERE account_id = apex_test.acct('R3-1')));
SELECT apex_test.check('T08q', 'no alert (as alert transaction or inside its evidence) refers to a transfer reversed before the scan',
  NOT EXISTS (SELECT 1 FROM fraud_alerts WHERE transaction_id IN (:'r1t1', :'r2h3')
              OR evidence_data::text LIKE '%' || :'r1t1' || '%' OR evidence_data::text LIKE '%' || :'r2h3' || '%'));

-- historical alerts: reversing a transaction AFTER an alert was recorded never deletes or edits the alert
SELECT count(*) AS n_alerts_before FROM fraud_alerts \gset
SELECT apex_test.rev(:'r4t5') IS NOT NULL AS _ \gset
SELECT apex_test.rev(:'r3h3') IS NOT NULL AS _ \gset
SELECT string_agg(rule_code || '=' || alerts_recorded, ',' ORDER BY rule_code) AS scan_r2 FROM fn_scan_fraud_rules() \gset
SELECT apex_test.check('T08r', 'alerts recorded earlier survive a later reversal of their transaction: kept, still OPEN, not duplicated; rescan adds none',
  (SELECT count(*) FROM fraud_alerts) = :n_alerts_before AND :'scan_r2' = 'LAYERING_CHAIN=0,VELOCITY_BURST=0'
  AND (SELECT alert_status FROM fraud_alerts WHERE transaction_id = :'r4t5') = 'OPEN'
  AND (SELECT alert_status FROM fraud_alerts WHERE transaction_id = :'r3h1') = 'OPEN');
SELECT apex_test.check('T08s', 'the reviewer can see that an alert''s transaction was reversed (alert JOIN transactions shows REVERSED)',
  (SELECT t.status FROM fraud_alerts a JOIN transactions t USING (transaction_id) WHERE a.transaction_id = :'r4t5') = 'REVERSED');
