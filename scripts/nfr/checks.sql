-- NFR-01 and NFR-05 integrity checks, run after a load test: psql "$DATABASE_URL" -f scripts/nfr/checks.sql
-- Every "violations" value must be 0.
\pset footer off

\echo 'NFR-01a wallets with available balance < 0 (computed from ledger_entries; wallet accounts are liabilities: credit - debit)'
SELECT count(*) AS violations, min(balance) AS min_available_balance
FROM (
  SELECT a.id, coalesce(sum(CASE e.side WHEN 'CREDIT' THEN e.amount ELSE -e.amount END), 0) AS balance
  FROM ledger_accounts a
  LEFT JOIN ledger_entries e ON e.ledger_account_id = a.id
  WHERE a.category IN ('CUSTOMER_AVAILABLE', 'AGENT_AVAILABLE')
  GROUP BY a.id
) b
WHERE balance < 0;

\echo 'NFR-01a minimum available balance over all wallets'
SELECT count(*) AS wallet_accounts, min(balance) AS min_available_balance
FROM (
  SELECT a.id, coalesce(sum(CASE e.side WHEN 'CREDIT' THEN e.amount ELSE -e.amount END), 0) AS balance
  FROM ledger_accounts a
  LEFT JOIN ledger_entries e ON e.ledger_account_id = a.id
  WHERE a.category IN ('CUSTOMER_AVAILABLE', 'AGENT_AVAILABLE')
  GROUP BY a.id
) b;

\echo 'NFR-01b payment references with more than one hold'
SELECT count(*) AS violations FROM (
  SELECT payment_reference FROM wallet_holds GROUP BY payment_reference HAVING count(*) > 1
) x;

\echo 'NFR-01c payment references with more than one capture (charge)'
SELECT count(*) AS violations FROM (
  SELECT payment_reference FROM wallet_holds
  WHERE capture_ledger_transaction_id IS NOT NULL
  GROUP BY payment_reference HAVING count(*) > 1
) x;

\echo 'NFR-01d payments sharing one (payer, idempotency key)'
SELECT count(*) AS violations FROM (
  SELECT payer_user_id, idempotency_key FROM payments GROUP BY 1, 2 HAVING count(*) > 1
) x;

\echo 'NFR-01e ledger transactions per idempotency key > 1'
SELECT count(*) AS violations FROM (
  SELECT idempotency_key FROM ledger_transactions GROUP BY 1 HAVING count(*) > 1
) x;

\echo 'NFR-01f ledger transactions where debit total <> credit total'
SELECT count(*) AS violations, (SELECT count(*) FROM ledger_transactions) AS ledger_transactions
FROM (
  SELECT t.id
  FROM ledger_transactions t
  LEFT JOIN ledger_entries e ON e.transaction_id = t.id
  GROUP BY t.id
  HAVING coalesce(sum(e.amount) FILTER (WHERE e.side = 'DEBIT'), 0)
      <> coalesce(sum(e.amount) FILTER (WHERE e.side = 'CREDIT'), 0)
      OR count(e.id) = 0
) x;

\echo 'NFR-05 ledger transactions without a LEDGER_TRANSACTION_POSTED audit row'
SELECT count(*) AS violations, (SELECT count(*) FROM ledger_transactions) AS ledger_transactions
FROM ledger_transactions t
WHERE NOT EXISTS (
  SELECT 1 FROM audit_logs l WHERE l.action = 'LEDGER_TRANSACTION_POSTED' AND l.entity_id = t.id
);

\echo 'Info: payments by status, holds by status'
SELECT status, count(*) FROM payments GROUP BY 1 ORDER BY 1;
SELECT status, count(*) FROM wallet_holds GROUP BY 1 ORDER BY 1;
