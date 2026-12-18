# ADR 0002: Double-entry ledger in PostgreSQL with balances derived from entries

- **Status:** Accepted
- **Date:** 2026-12-18
- **Deciders:** PayLink team

## Context

PayLink holds customers' money. FR-5 and US-06 require every balance change to be a ledger entry, balances to be computed from the ledger, entries to be immutable, and debits to equal credits. US-07 / HC-4 require that two concurrent payments can never overdraw a wallet. NFR-01 sets the target at 0 negative balances and 0 double charges, and NFR-07 forbids floating point for money.

## Decision

1. Keep a **double-entry ledger** (`ledger_accounts`, `ledger_transactions`, `ledger_entries`) owned by the Ledger module. Every wallet has an available and a held liability account; system accounts cover funding/clearing, biller payable, fee revenue and agent commission payable.
2. **Balances are derived** from posted entries (`SUM(credit) - SUM(debit)`); there is no writable balance column.
3. Enforce invariants **in the database**, not only in code (`prisma/migrations/20261217000100_accounts_wallet_ledger/migration.sql`):
   - `ledger_entries_immutable` and `ledger_transactions_immutable` triggers reject updates and deletes; `audit_logs_immutable` does the same for audit rows.
   - A deferred constraint trigger `ledger_transactions_balanced_at_commit` checks at commit that each transaction has at least two entries, one currency, and debits equal credits.
   - The same trigger bumps `posting_version` on each affected wallet ledger account (serialising concurrent postings on that account) and rejects the commit if the derived balance would go below zero.
   - `CHECK (amount > 0)` on entries, holds, top-ups and refunds.
4. Money is `NUMERIC(14,2)` in the database and `Prisma.Decimal` / `decimal.js` or decimal strings in code; never `number`.
5. Only Wallet writes business postings (through `LEDGER_SERVICE`). Payments, Billers and others go through `WALLET_SERVICE` (hold, capture, release, refund).
6. Wallet operations lock the owner's `users` row (`SELECT ... FOR UPDATE`) before checking the available balance, and write the operation row, the ledger posting and the audit row in one Prisma transaction (Unit of Work).

## Consequences

Positive:

- Every piaster is traceable; corrections are compensating transactions (`LedgerService.reverse`).
- A bug in application code cannot create an unbalanced posting, edit history, or make a wallet negative; the database refuses it. This is our strongest guarantee for NFR-01.
- Postings are idempotent by business reference + request hash.

Negative:

- Balance reads and the commit-time check are `SUM`s over all entries of an account; cost grows with history (mitigated by the `ledger_entries(ledger_account_id, created_at)` index; see the quality analysis for what we change at scale).
- Concurrent payments from the **same** wallet are serialised. This is intended, but it caps per-wallet throughput (agents with many terminals feel it first).
- Business logic is split between TypeScript and PL/pgSQL triggers, which is harder to debug. The Ledger PostgreSQL integration suite tests the triggers directly.

## Alternatives considered

- **Balance column updated in place** (`UPDATE wallets SET balance = balance - x`). Fast and simple, but no audit trail by construction and easy to corrupt. Rejected by FR-5.
- **Ledger enforced only in application code.** Less SQL, but one missed check or a manual SQL fix can break the books. Rejected.
- **SERIALIZABLE isolation with retries instead of row locks.** Correct, but retries under the payday load are harder to reason about and test. We use READ COMMITTED + explicit locks.
- **External ledger product or event-sourcing store.** Too heavy for the project scope and adds a second data store.
