-- 02_money.sql  -- T02 deposit/transfer/balance, T03 rejections, T05 idempotency, T06 reversal, T11 account status, T13/T14
\set ON_ERROR_STOP off
\pset tuples_only on
\pset format unaligned

-- ================= T02: the happy path ==========================================================
SELECT apex_test.mk('T02-A', 'cust1@apex.test') IS NOT NULL AS _ \gset
SELECT apex_test.mk('T02-B', 'cust2@apex.test') IS NOT NULL AS _ \gset
SELECT apex_test.dep('T02-A', 1000) IS NOT NULL AS _ \gset
SELECT apex_test.check('T02a', 'deposit of 1000 gives the account a derived balance of 1000', apex_test.bal('T02-A') = 1000);
SELECT apex_test.xfer('T02-A', 'T02-B', 300) AS tx \gset
SELECT apex_test.check('T02b', 'transfer of 300: balances become 700 and 300',
       apex_test.bal('T02-A') = 700 AND apex_test.bal('T02-B') = 300);
SELECT apex_test.check('T02c', 'the transfer wrote exactly one DEBIT and one CREDIT line of 300',
  (SELECT count(*) = 2 AND count(*) FILTER (WHERE entry_type='DEBIT' AND account_id = apex_test.acct('T02-A') AND amount = 300) = 1
                       AND count(*) FILTER (WHERE entry_type='CREDIT' AND account_id = apex_test.acct('T02-B') AND amount = 300) = 1
   FROM journal_entries WHERE transaction_id = :'tx'));
SELECT apex_test.check('T02d', 'every transaction in the ledger has debits = credits per currency (ledger-wide check)',
  NOT EXISTS (SELECT 1 FROM journal_entries je JOIN ledger_accounts la USING (ledger_account_id)
              GROUP BY je.transaction_id, la.currency_code
              HAVING sum(CASE je.entry_type WHEN 'DEBIT' THEN amount ELSE -amount END) <> 0));
SELECT apex_test.check('T02e', 'sum of customer PKR balances equals vault-cash movement (bank assets = customer liabilities)',
  (SELECT coalesce(sum(balance),0) FROM v_account_balances WHERE currency_code = 'PKR') =
  (SELECT coalesce(sum(CASE entry_type WHEN 'DEBIT' THEN amount ELSE -amount END),0)
     FROM journal_entries je JOIN ledger_accounts la USING (ledger_account_id) WHERE la.account_code = '1000-PKR'));
SELECT apex_test.check('T02f', 'transfer response carries the transaction id; header is POSTED/TRANSFER',
  (SELECT status = 'POSTED' AND transaction_type = 'TRANSFER' FROM transactions WHERE transaction_id = :'tx'));

-- ================= T03: every invalid request is rejected and leaves nothing behind =================
SELECT apex_test.mk('T03-USD', 'cust13@apex.test', 'USD', 500) IS NOT NULL AS _ \gset
SELECT count(*) AS n_lines FROM journal_entries \gset
SELECT count(*) AS n_tx    FROM transactions \gset
SELECT apex_test.expect_err('T03a','negative amount',    $$SELECT apex_test.xfer('T02-A','T02-B',-5)$$, 'INVALID_AMOUNT');
SELECT apex_test.expect_err('T03b','zero amount',        $$SELECT apex_test.xfer('T02-A','T02-B',0)$$, 'INVALID_AMOUNT');
SELECT apex_test.expect_err('T03c','three decimals',     $$SELECT apex_test.xfer('T02-A','T02-B',10.005)$$, 'INVALID_AMOUNT');
SELECT apex_test.expect_err('T03d','self transfer',      $$SELECT apex_test.xfer('T02-A','T02-A',5)$$, 'SELF_TRANSFER');
SELECT apex_test.expect_err('T03e','unknown receiver',   $$SELECT apex_test.xfer('T02-A','NOPE-NOPE',5)$$, 'ACCOUNT_NOT_FOUND');
SELECT apex_test.expect_err('T03f','currency mismatch PKR -> USD', $$SELECT apex_test.xfer('T02-A','T03-USD',5)$$, 'CURRENCY_MISMATCH');
SELECT apex_test.expect_err('T03g','insufficient funds (700 available, 1500 requested)', $$SELECT apex_test.xfer('T02-A','T02-B',1500)$$, 'INSUFFICIENT_FUNDS');
SELECT apex_test.expect_err('T03h','a different customer may not move the money', $$SELECT apex_test.xfer('T02-A','T02-B',5, NULL, 'cust5@apex.test')$$, 'NOT_AUTHORIZED');
SELECT apex_test.expect_err('T03i','a customer may not deposit', $$CALL sp_deposit_funds(apex_test.acct('T02-A'), 5, apex_test.usr('cust1@apex.test'), 'DEP-KEY-CUST1', 'x', NULL)$$, 'NOT_AUTHORIZED');
SELECT apex_test.expect_err('T03j','missing idempotency key', $$CALL sp_execute_transfer(apex_test.acct('T02-A'), apex_test.acct('T02-B'), 5, apex_test.usr('cust1@apex.test'), NULL, '', NULL)$$, 'IDEMPOTENCY_KEY_REQUIRED');
SELECT apex_test.check('T03k', 'none of the rejected requests left a transaction or a journal line',
       (SELECT count(*) FROM journal_entries) = :n_lines AND (SELECT count(*) FROM transactions) = :n_tx);

-- single and daily limits (limits are changed by the owner, not by customers)
SELECT apex_test.mk('T03-LIM', 'cust3@apex.test', 'PKR', 5000) IS NOT NULL AS _ \gset
UPDATE accounts SET single_transfer_limit = 400, daily_transfer_limit = 1000 WHERE account_number = 'T03-LIM';
SELECT apex_test.expect_err('T03l','single limit: 401 > 400', $$SELECT apex_test.xfer('T03-LIM','T02-B',401)$$, 'LIMIT_EXCEEDED');
SELECT apex_test.try_transfer('T03-LIM','T02-B',400) AS r1 \gset
SELECT apex_test.try_transfer('T03-LIM','T02-B',400) AS r2 \gset
SELECT apex_test.expect_err('T03m','daily limit: the third 400 would make 1200 > 1000', $$SELECT apex_test.xfer('T03-LIM','T02-B',400)$$, 'LIMIT_EXCEEDED');
SELECT apex_test.check('T03n', 'the first two 400-transfers succeeded and the balance is 4200', :'r1' = 'OK' AND :'r2' = 'OK' AND apex_test.bal('T03-LIM') = 4200);

-- ================= T11: account status ===========================================================
SELECT apex_test.mk('T11-A', 'cust4@apex.test', 'PKR', 500) IS NOT NULL AS _ \gset
SELECT apex_test.mk('T11-B', 'cust5@apex.test') IS NOT NULL AS _ \gset
CALL sp_set_account_status(apex_test.acct('T11-A'), 'FROZEN', apex_test.usr('admin@apex.test'));
SELECT apex_test.expect_err('T11a','frozen sender cannot send', $$SELECT apex_test.xfer('T11-A','T11-B',5)$$, 'ACCOUNT_NOT_ACTIVE');
SELECT apex_test.expect_err('T11b','frozen receiver cannot receive', $$SELECT apex_test.xfer('T02-A','T11-A',5)$$, 'ACCOUNT_NOT_ACTIVE');
SELECT apex_test.expect_err('T11c','frozen account cannot be credited by a deposit', $$SELECT apex_test.dep('T11-A',5)$$, 'ACCOUNT_NOT_ACTIVE');
SELECT apex_test.expect_err('T11d','a customer may not change status', $$CALL sp_set_account_status(apex_test.acct('T11-A'), 'ACTIVE', apex_test.usr('cust4@apex.test'))$$, 'NOT_AUTHORIZED');
CALL sp_set_account_status(apex_test.acct('T11-A'), 'ACTIVE', apex_test.usr('admin@apex.test'));
SELECT apex_test.check('T11e', 'after unfreezing the account can send again', apex_test.try_transfer('T11-A','T11-B',5) = 'OK');
SELECT apex_test.expect_err('T11f','an account with money cannot be closed', $$CALL sp_set_account_status(apex_test.acct('T11-A'), 'CLOSED', apex_test.usr('admin@apex.test'))$$, 'INVALID_STATE_CHANGE');
SELECT apex_test.check('T11g', 'status changes were written to the audit log (UPDATE records on accounts)',
  (SELECT count(*) >= 2 FROM ledger_audit_log WHERE entity_name = 'accounts' AND action_type = 'UPDATE' AND record_id = apex_test.acct('T11-A')::text));

-- ================= T05: idempotency ==============================================================
SELECT apex_test.mk('T05-A', 'cust6@apex.test', 'PKR', 1000) IS NOT NULL AS _ \gset
SELECT apex_test.mk('T05-B', 'cust7@apex.test') IS NOT NULL AS _ \gset
SELECT apex_test.xfer('T05-A','T05-B',100,'IDEM-KEY-0001') AS tx1 \gset
SELECT apex_test.xfer('T05-A','T05-B',100,'IDEM-KEY-0001') AS tx2 \gset
SELECT apex_test.check('T05a', 'same key + same payload returns the SAME transaction id', :'tx1' = :'tx2');
SELECT apex_test.check('T05b', 'the money moved exactly once (900 / 100, one transfer header)',
       apex_test.bal('T05-A') = 900 AND apex_test.bal('T05-B') = 100 AND
       (SELECT count(*) FROM transactions WHERE transaction_id = :'tx1') = 1);
SELECT apex_test.expect_err('T05c','same key + different amount', $$SELECT apex_test.xfer('T05-A','T05-B',101,'IDEM-KEY-0001')$$, 'IDEMPOTENCY_KEY_REUSED');
SELECT apex_test.expect_err('T05d','same key + different receiver', $$SELECT apex_test.xfer('T05-A','T02-B',100,'IDEM-KEY-0001')$$, 'IDEMPOTENCY_KEY_REUSED');
SELECT apex_test.check('T05e', 'keys are per user: the teller may use the same key text for a different request',
       apex_test.try_transfer('T05-A','T05-B',1,NULL) = 'OK' AND apex_test.xfer('T05-A','T05-B',2,'IDEM-KEY-0001','teller@apex.test') IS NOT NULL);
SELECT apex_test.expect_err('T05f','a failed request does not keep its key (insufficient funds)', $$SELECT apex_test.xfer('T05-B','T05-A',5000,'IDEM-KEY-0002')$$, 'INSUFFICIENT_FUNDS');
SELECT apex_test.dep('T05-B', 5000) IS NOT NULL AS _ \gset
SELECT apex_test.check('T05g', 'the same key can be used again after the failed attempt rolled back',
       apex_test.try_transfer('T05-B','T05-A',5000,'IDEM-KEY-0002') = 'OK');
SELECT apex_test.check('T05h', 'idempotency rows store a 64-hex SHA-256 request hash',
  (SELECT bool_and(request_hash ~ '^[0-9a-f]{64}$') FROM idempotency_keys));

-- ================= T06: reversal ==================================================================
SELECT apex_test.mk('T06-A', 'cust8@apex.test', 'PKR', 1000) IS NOT NULL AS _ \gset
SELECT apex_test.mk('T06-B', 'cust9@apex.test') IS NOT NULL AS _ \gset
SELECT apex_test.xfer('T06-A','T06-B',200) AS tx \gset
SELECT apex_test.rev(:'tx') AS rtx \gset
SELECT apex_test.check('T06a', 'reversal restores both balances (1000 / 0)', apex_test.bal('T06-A') = 1000 AND apex_test.bal('T06-B') = 0);
SELECT apex_test.check('T06b', 'original is now REVERSED; reversal is a new POSTED REVERSAL transaction with its own lines; nothing was deleted',
  (SELECT status FROM transactions WHERE transaction_id = :'tx') = 'REVERSED' AND
  (SELECT transaction_type || status FROM transactions WHERE transaction_id = :'rtx') = 'REVERSALPOSTED' AND
  (SELECT count(*) FROM journal_entries WHERE transaction_id = :'tx') = 2 AND
  (SELECT count(*) FROM journal_entries WHERE transaction_id = :'rtx') = 2);
SELECT apex_test.check('T06c', 'reversal lines mirror the original (debit<->credit, same accounts and amounts) and transaction_reversals links them',
  (SELECT count(*) = 2 FROM journal_entries o JOIN journal_entries r ON r.account_id = o.account_id AND r.amount = o.amount
     AND r.entry_type <> o.entry_type WHERE o.transaction_id = :'tx' AND r.transaction_id = :'rtx')
  AND (SELECT count(*) = 1 FROM transaction_reversals WHERE original_transaction_id = :'tx' AND reversal_transaction_id = :'rtx'));
SELECT apex_test.expect_err('T06d','second reversal of the same transaction', format($$SELECT apex_test.rev(%L)$$, :'tx'), 'NOT_REVERSIBLE');
SELECT apex_test.expect_err('T06e','a reversal cannot itself be reversed', format($$SELECT apex_test.rev(%L)$$, :'rtx'), 'NOT_REVERSIBLE');
SELECT apex_test.xfer('T06-A','T06-B',50) AS tx3 \gset
SELECT apex_test.expect_err('T06f','a teller may not reverse', format($$SELECT apex_test.rev(%L, 'teller@apex.test')$$, :'tx3'), 'NOT_AUTHORIZED');
SELECT apex_test.expect_err('T06g','unknown transaction', $$SELECT apex_test.rev('00000000-0000-0000-0000-00000000dead')$$, 'TRANSACTION_NOT_FOUND');
SELECT apex_test.check('T06h', 'a compliance officer may reverse', apex_test.rev(:'tx3', 'compliance@apex.test') IS NOT NULL);
-- the receiver already spent the money: reversing would overdraw him
SELECT apex_test.mk('T06-C', 'cust10@apex.test') IS NOT NULL AS _ \gset
SELECT apex_test.xfer('T06-A','T06-B',500) AS tx4 \gset
SELECT apex_test.xfer('T06-B','T06-C',500) IS NOT NULL AS _ \gset
SELECT apex_test.expect_err('T06i','reversal refused when the receiver already spent the money', format($$SELECT apex_test.rev(%L)$$, :'tx4'), 'REVERSAL_WOULD_OVERDRAW');
SELECT apex_test.check('T06j', 'the refused reversal left no trace (original still POSTED, balances unchanged)',
  (SELECT status FROM transactions WHERE transaction_id = :'tx4') = 'POSTED' AND apex_test.bal('T06-A') = 500 AND apex_test.bal('T06-B') = 0 AND apex_test.bal('T06-C') = 500);
SELECT apex_test.dep('T06-C', 100) AS dtx \gset
SELECT apex_test.rev(:'dtx') IS NOT NULL AS _ \gset
SELECT apex_test.check('T06k', 'a deposit can be reversed while the money is still there (balance back to 500)', apex_test.bal('T06-C') = 500);

-- ================= T13: deposit idempotency (same table and same rules as transfers) ================================
SELECT apex_test.mk('T13-A', 'cust10@apex.test') IS NOT NULL AS _ \gset
SELECT apex_test.mk('T13-B', 'cust11@apex.test') IS NOT NULL AS _ \gset
SELECT apex_test.dep('T13-A', 250, 'DEP-IDEM-0001') AS d1 \gset
SELECT apex_test.dep('T13-A', 250, 'DEP-IDEM-0001') AS d2 \gset
SELECT apex_test.check('T13a', 'deposit: same key + same payload returns the SAME transaction id', :'d1' = :'d2');
SELECT apex_test.check('T13b', 'the deposit was posted exactly once (balance 250, one DEPOSIT header, two journal lines)',
  apex_test.bal('T13-A') = 250 AND
  (SELECT count(*) FROM transactions WHERE transaction_id = :'d1' AND transaction_type = 'DEPOSIT') = 1 AND
  (SELECT count(*) FROM journal_entries WHERE transaction_id = :'d1') = 2 AND
  (SELECT count(*) FROM journal_entries WHERE account_id = apex_test.acct('T13-A')) = 1);
SELECT apex_test.expect_err('T13c','deposit: same key + different amount', $$SELECT apex_test.dep('T13-A', 251, 'DEP-IDEM-0001')$$, 'IDEMPOTENCY_KEY_REUSED');
SELECT apex_test.expect_err('T13d','deposit: same key + different account', $$SELECT apex_test.dep('T13-B', 250, 'DEP-IDEM-0001')$$, 'IDEMPOTENCY_KEY_REUSED');
SELECT apex_test.expect_err('T13e','deposit: same key + different description', $$SELECT apex_test.dep('T13-A', 250, 'DEP-IDEM-0001', 'teller@apex.test', 'other text')$$, 'IDEMPOTENCY_KEY_REUSED');
SELECT apex_test.xfer('T13-A', 'T13-B', 10, 'XOP-KEY-0001', 'teller@apex.test') IS NOT NULL AS _ \gset
SELECT apex_test.expect_err('T13f','a key already used by a TRANSFER cannot be reused for a DEPOSIT (operation is part of the fingerprint)', $$SELECT apex_test.dep('T13-A', 10, 'XOP-KEY-0001')$$, 'IDEMPOTENCY_KEY_REUSED');
SELECT apex_test.dep('T13-A', 7, 'XOP-KEY-0002') IS NOT NULL AS _ \gset
SELECT apex_test.expect_err('T13g','a key already used by a DEPOSIT cannot be reused for a TRANSFER', $$SELECT apex_test.xfer('T13-A', 'T13-B', 7, 'XOP-KEY-0002', 'teller@apex.test')$$, 'IDEMPOTENCY_KEY_REUSED');
SELECT apex_test.expect_err('T13h','deposit: NULL key is refused', $$CALL sp_deposit_funds(apex_test.acct('T13-A'), 5, apex_test.usr('teller@apex.test'), NULL, 'x', NULL)$$, 'IDEMPOTENCY_KEY_REQUIRED');
SELECT apex_test.expect_err('T13i','deposit: key shorter than 8 characters is refused', $$CALL sp_deposit_funds(apex_test.acct('T13-A'), 5, apex_test.usr('teller@apex.test'), 'short', 'x', NULL)$$, 'IDEMPOTENCY_KEY_REQUIRED');
CALL sp_set_account_status(apex_test.acct('T13-B'), 'FROZEN', apex_test.usr('admin@apex.test'));
SELECT apex_test.expect_err('T13j','a deposit refused after the key was reserved (frozen account) rolls the reservation back', $$SELECT apex_test.dep('T13-B', 5, 'FAIL-KEY-0001')$$, 'ACCOUNT_NOT_ACTIVE');
SELECT apex_test.check('T13k', 'no idempotency row and no journal line remain from the refused deposit',
  NOT EXISTS (SELECT 1 FROM idempotency_keys WHERE idempotency_key = 'FAIL-KEY-0001')
  AND NOT EXISTS (SELECT 1 FROM journal_entries WHERE account_id = apex_test.acct('T13-B') AND amount = 5));
CALL sp_set_account_status(apex_test.acct('T13-B'), 'ACTIVE', apex_test.usr('admin@apex.test'));
SELECT apex_test.dep('T13-B', 5, 'FAIL-KEY-0001') IS NOT NULL AS retried \gset
SELECT apex_test.check('T13l', 'the same key works after the failed attempt (retry after rollback): balance 10 + 5',
  :'retried' AND apex_test.bal('T13-B') = 15);
SELECT apex_test.expect_err('T13m','an unauthorised deposit (customer) is refused before any key is reserved', $$SELECT apex_test.dep('T13-A', 5, 'CUST-KEY-0001', 'cust10@apex.test')$$, 'NOT_AUTHORIZED');
SELECT apex_test.check('T13n', 'the refused customer deposit left no idempotency row', NOT EXISTS (SELECT 1 FROM idempotency_keys WHERE idempotency_key = 'CUST-KEY-0001'));
SELECT apex_test.dep('T13-A', 3, 'DEP-IDEM-0001', 'admin@apex.test') IS NOT NULL AS admin_ok \gset
SELECT apex_test.check('T13o', 'keys are per acting user: the admin may use the same key text for his own deposit',
  :'admin_ok' AND apex_test.bal('T13-A') = 250 - 10 + 7 + 3);
SELECT apex_test.check('T13p', 'stored response_status: deposit 201, transfer 200; stored body has no stale status field',
  (SELECT response_status FROM idempotency_keys WHERE idempotency_key = 'DEP-IDEM-0001' AND user_id = apex_test.usr('teller@apex.test')) = 201 AND
  (SELECT response_status FROM idempotency_keys WHERE idempotency_key = 'IDEM-KEY-0001' AND user_id = apex_test.usr('cust6@apex.test')) = 200 AND
  (SELECT bool_and(NOT response_body ? 'status') FROM idempotency_keys));
SELECT count(*) AS n_tx_before FROM transactions \gset
SELECT apex_test.bal('T13-A') AS bal_before \gset
SELECT apex_test.rev(:'d1') IS NOT NULL AS _ \gset
SELECT apex_test.dep('T13-A', 250, 'DEP-IDEM-0001') AS d3 \gset
SELECT apex_test.check('T13q', 'replay of a deposit that was reversed later: same id, status REVERSED, nothing posted again',
  :'d3' = :'d1' AND (SELECT status FROM transactions WHERE transaction_id = :'d3') = 'REVERSED'
  AND (SELECT count(*) FROM transactions) = :n_tx_before + 1                       -- only the reversal itself
  AND apex_test.bal('T13-A') = :bal_before - 250);

-- ================= T14: transfer replay returns the CURRENT status of the original =================================
SELECT apex_test.mk('T14-A', 'cust12@apex.test', 'PKR', 500) IS NOT NULL AS _ \gset
SELECT apex_test.mk('T14-B', 'cust13@apex.test') IS NOT NULL AS _ \gset
SELECT apex_test.xfer('T14-A', 'T14-B', 100, 'REPLAY-KEY-01') AS t1 \gset
SELECT apex_test.xfer('T14-A', 'T14-B', 100, 'REPLAY-KEY-01') AS t1r \gset
SELECT apex_test.check('T14a', 'replay while the original is still POSTED: same id, status POSTED',
  :'t1' = :'t1r' AND (SELECT status FROM transactions WHERE transaction_id = :'t1r') = 'POSTED');
SELECT apex_test.rev(:'t1') IS NOT NULL AS _ \gset
SELECT count(*) AS n_tx_before FROM transactions \gset
SELECT apex_test.xfer('T14-A', 'T14-B', 100, 'REPLAY-KEY-01') AS t1r2 \gset
SELECT apex_test.check('T14b', 'replay after the original was REVERSED: same id, status REVERSED, nothing posted, balances unchanged (500 / 0)',
  :'t1r2' = :'t1' AND (SELECT status FROM transactions WHERE transaction_id = :'t1r2') = 'REVERSED'
  AND (SELECT count(*) FROM transactions) = :n_tx_before AND apex_test.bal('T14-A') = 500 AND apex_test.bal('T14-B') = 0);
SELECT apex_test.expect_err('T14c','the same key with a different payload is still refused after the reversal', $$SELECT apex_test.xfer('T14-A', 'T14-B', 101, 'REPLAY-KEY-01')$$, 'IDEMPOTENCY_KEY_REUSED');
