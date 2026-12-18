# PayLink Accounts, Wallet and Ledger data dictionary

This dictionary describes the schema in `prisma/schema.prisma` and the integrity DDL in `prisma/migrations/20261217000100_accounts_wallet_ledger/migration.sql`. `docs/design/er.puml` was reviewed first. It is the earlier whole-system conceptual ER diagram; its `payments` and `billers` entities belong to other modules and are deliberately not recreated here. The focused `accounts-wallet-ledger-er.puml` documents the tables owned by this schema.

## Schema conventions

- PostgreSQL UUID primary keys; Prisma generates UUIDs in the application.
- Financial amounts use `NUMERIC(14,2)`, currency uses the EGP-only `CurrencyCode` enum, and amounts in journal entries are strictly positive.
- Journal side is an enum (`DEBIT` or `CREDIT`); amounts are not signed.
- Times are stored as `TIMESTAMPTZ(6)` in UTC.
- Foreign keys use `ON DELETE RESTRICT` so historical finance and audit rows cannot be orphaned. Account records are blocked/retained, not deleted.
- `payment_reference` and biller identifiers are opaque cross-module references. There is no FK or table for Payment or Biller; their owners continue to own their data and lifecycle.
- No available/held balance columns or balance projection are stored. Wallet balances are computed from posted journal entries.

## Tables

### `users`

Accounts/authentication identity record. `email` and `phone` are independently unique and nullable to preserve existing phone-only rows while the current registration API uses email. Email is normalized to lowercase by the application. `password_hash` stores an Argon2id verifier, never a raw password. `role` is `CUSTOMER`, `AGENT`, `ADMIN`, or `SUPPORT`; `verification_level` is `BASIC` or `VERIFIED`; `status` is `ACTIVE` or `BLOCKED`. Block metadata is nullable and does not replace the explicit status. A composite role/status index supports administrative lookups. Account status changes are performed with an audit log insert in the same transaction.

### `wallets`

One wallet per CUSTOMER or AGENT user, enforced by unique `user_id` and a migration trigger that rejects wallets for ADMIN/SUPPORT users. A user's role cannot change after a wallet is created, preventing its account-category meaning from changing. No balance amounts are stored. `updated_at` records wallet metadata changes, not balance changes.

### `ledger_accounts`

Chart-of-accounts rows. Wallet-owned accounts have a `wallet_id`, `is_system=false`, and one of the matching customer/agent available or held categories. System accounts have no `wallet_id`, `is_system=true`, and a system category. `external_reference` distinguishes accounts such as payable per biller without an FK into Biller Catalog. Unique keys prevent a wallet from receiving duplicate category/currency accounts and prevent a duplicate system category/reference/currency account. The migration checks the wallet-owner role/category pairing. `posting_version` is a non-financial concurrency token incremented during posting; it is not a balance cache.

Categories are `CUSTOMER_AVAILABLE`, `CUSTOMER_HELD`, `AGENT_AVAILABLE`, `AGENT_HELD`, `SYSTEM_FUNDING`, `SYSTEM_CLEARING`, `BILLER_PAYABLE`, `FEE_REVENUE`, and `AGENT_COMMISSION_PAYABLE`.

### `ledger_transactions`

Transaction envelope. `business_reference` and `idempotency_key` are each globally unique. `request_hash` lets the application detect an idempotency key replayed with a different payload. `type`, status, description, optional JSON metadata, creation time, and posting time identify the operation. `POSTING` exists only inside the uncommitted posting transaction; PostgreSQL requires the transaction to transition once to `POSTED` before commit. A deferred trigger rejects unbalanced or empty postings at commit. Once `POSTED`, the envelope cannot change.

### `ledger_entries`

Immutable debit/credit journal lines. Each row references one transaction and one ledger account. The positive `NUMERIC(14,2)` amount and `LedgerSide` identify the signed effect. Lines can only be inserted while the parent is `POSTING`; after it is posted, database triggers reject further inserts, updates, and deletes. Indexes support transaction detail and account-history/balance reads.

### `wallet_top_ups`

Wallet module operation record for `SIMULATED_CARD` and `AGENT_CASH`. It records recipient, optional source agent wallet, initiating user, amount, idempotency/business references, request hash, provider reference or decline code, status, and the optional journal transaction. `APPROVED` requires a linked journal posting; pending and declined attempts cannot have one. The migration validates that card top-ups debit simulated-card clearing and credit the recipient customer’s available account, while agent cash transfers debit an agent’s available account and credit the customer’s available account. Card tokens are intentionally not stored.

### `wallet_holds`

Wallet-owned reservation keyed by unique `payment_reference`, not a Payment row. It records the wallet, initiator, held amount, idempotency key/hash, original hold posting, terminal capture or release posting, and actors/times. `OPEN` may transition once to `CAPTURED` or `RELEASED`; the migration validates the proper journal references and prevents reopening or changing the original hold. Capture and release transaction IDs are individually unique, so neither can be reused for another hold.

### `wallet_refunds`

One completed-payment refund record per payment reference. Its payment reference is also an FK to the corresponding wallet hold reference; this ties a refund to the local wallet history without taking ownership of Payment data. The row stores the wallet, full held amount, unique idempotency and approval references, Support approver, reason, and refund journal transaction. A deferred trigger requires a captured hold, matching wallet and amount, a SUPPORT approver, and a matching refund posting. Failed-payment hold release is recorded on `wallet_holds`, never as a completed-payment refund.

### `audit_logs`

Append-only audit history for financial, account, verification, blocking, and administrative actions. It stores an optional user actor (null for a system action), action, target entity type/UUID, reason, before/after JSON snapshots, request/correlation ID, and timestamp. Actor and entity history indexes support support/admin review. An FK restricts deletion of referenced actors; updates/deletes are rejected by a database trigger.

## Relationships and referential integrity

- **User → Wallet:** one user has zero or one wallet; every wallet has exactly one user. Unique wallet `user_id` enforces one-to-one. Only customer/agent roles may own wallets.
- **Wallet → LedgerAccount:** a wallet has its own available/held liability accounts; system accounts have no wallet. The owner-role trigger enforces category consistency.
- **LedgerAccount → LedgerEntry:** an account can be referenced by many journal lines; every line must use an existing account.
- **LedgerTransaction → LedgerEntry:** every journal line belongs to exactly one transaction. The deferred commit check requires balanced entries before the SQL transaction can commit.
- **Wallet → WalletTopUp:** a wallet can receive many top-ups; every top-up has one recipient wallet.
- **Wallet → WalletTopUp (agent source):** an agent wallet may fund many cash top-ups; this FK is nullable for card top-ups and the method constraint requires the correct shape.
- **User → WalletTopUp:** every attempt has an initiating user. The posting trigger verifies the initiating agent matches the source agent wallet for cash transfers.
- **LedgerTransaction → WalletTopUp:** an approved top-up has one posting; declined/pending attempts have none. A ledger transaction can be linked to at most one top-up.
- **Wallet → WalletHold:** each hold belongs to one wallet; a wallet has many holds. Unique payment reference prevents duplicate holds across retries.
- **User → WalletHold:** each hold stores its initiating user and optional capture/release actors as separate user references.
- **LedgerTransaction → WalletHold:** each hold has one opening posting and zero/one capture and release postings. Unique FKs prevent reusing a posting; state constraints allow only one terminal path.
- **WalletHold → WalletRefund:** a captured hold may have at most one completed refund. The refund's reference FK maps back to the hold; no Payment table is required.
- **Wallet → WalletRefund:** refunds credit one wallet; each wallet can receive many refunds.
- **User → WalletRefund:** every completed refund has a SUPPORT approver; the trigger verifies the user role at posting time.
- **LedgerTransaction → WalletRefund:** each refund points to one unique immutable posting.
- **User → AuditLog:** an audit event may have a user actor or a null system actor; deleting referenced users is restricted.

All financial and historical FKs use `RESTRICT`. Referential integrity is preferred over cascading deletion because account and ledger records are audit evidence.

## Balance calculation

Customer and agent wallet accounts are liabilities with a normal credit balance. For a wallet and category:

```sql
SELECT COALESCE(SUM(CASE WHEN e.side = 'CREDIT' THEN e.amount ELSE -e.amount END), 0)::numeric(14,2)
FROM ledger_entries e
JOIN ledger_accounts a ON a.id = e.ledger_account_id
JOIN ledger_transactions t ON t.id = e.transaction_id
WHERE a.wallet_id = $1
  AND a.category = $2 -- CUSTOMER_AVAILABLE / CUSTOMER_HELD / AGENT_AVAILABLE / AGENT_HELD
  AND t.status = 'POSTED';
```

Available and held values are separate category sums. A hold debits available and credits held; capture debits held; release debits held and credits available. Because there is no stored balance projection, the journal is the source of truth. If a projection is later justified by load, update it in the same database transaction as posting and provide a rebuild/reconciliation job based on these sums.

### Normal-side convention

Debit and credit are journal directions, not universal positive and negative balance signs. The ledger service returns a normal balance for each account category using this chart convention:

| Account category                             | Classification        | Normal balance | Balance calculation  |
| -------------------------------------------- | --------------------- | -------------- | -------------------- |
| `CUSTOMER_AVAILABLE`, `CUSTOMER_HELD`        | Customer liabilities  | Credit         | Credits minus debits |
| `AGENT_AVAILABLE`, `AGENT_HELD`              | Agent liabilities     | Credit         | Credits minus debits |
| `BILLER_PAYABLE`, `AGENT_COMMISSION_PAYABLE` | Payables/liabilities  | Credit         | Credits minus debits |
| `SYSTEM_FUNDING`                             | Funding/equity source | Credit         | Credits minus debits |
| `FEE_REVENUE`                                | Revenue               | Credit         | Credits minus debits |
| `SYSTEM_CLEARING`                            | Clearing asset        | Debit          | Debits minus credits |

These normal-side rules are explicit in `PrismaLedgerService`'s category map; the caller cannot choose a sign convention. A negative normal balance is a real contra-balance and is not silently clamped to zero. Wallet liability accounts additionally have a database-enforced nonnegative balance floor.

## Posting rules

1. `LedgerService.post` accepts string amounts only. The implementation parses them as Prisma Decimal, rejects zero/negative values, floating-point values, excess fractional precision, non-EGP values, and totals outside `NUMERIC(14,2)`.
2. It validates all account IDs, declared categories, currencies, and optional wallet owner IDs. Then it inserts one `ledger_transactions` envelope in `POSTING`, at least two `ledger_entries`, changes the envelope to `POSTED`, and writes a `LEDGER_TRANSACTION_POSTED` audit row in one PostgreSQL transaction.
3. Sum of DEBIT equals sum of CREDIT using exact Decimal arithmetic; the deferred constraint trigger independently verifies this at commit.
4. The deferred check locks affected wallet accounts in deterministic order using `posting_version`, then verifies their derived liability balances remain non-negative. Concurrent postings on the same wallet serialize at PostgreSQL; competing spend attempts cannot both commit.
5. Each transaction has a unique business reference and unique idempotency key. A SHA-256 request hash validates exact replays; a key reused for another request or a repeated business reference is a conflict.
6. Posted ledger envelopes and entries cannot be inserted into, updated, or deleted. `LedgerService.reverse` creates a new transaction with debit/credit sides reversed and stores the original reference and transaction ID in metadata. The original rows remain unchanged.
7. The ledger transaction, entries, and audit row commit atomically. An owning application module must also commit its operation record/state change in that same transaction. If it later emits a domain event, use an outbox or publish only after commit.

Operation-to-journal references are deterministic: a top-up transaction reuses the top-up's `business_reference`; a hold uses `HOLD:<paymentReference>`; capture uses `CAPTURE:<paymentReference>`; failed-payment release uses `RELEASE:<paymentReference>`; and an approved completed-payment refund uses `REFUND:<paymentReference>`. The migration checks top-up/hold/refund transaction type, reference, idempotency key, and request hash before commit.

Representative postings:

| Operation                         | Debit                                                             | Credit                                                                              |
| --------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Card top-up                       | Simulated card clearing                                           | Customer available                                                                  |
| Agent cash top-up                 | Agent available                                                   | Customer available                                                                  |
| Hold                              | Owner available                                                   | Owner held                                                                          |
| Capture                           | Owner held                                                        | Biller payable + fee revenue + agent commission payable (sum equals captured total) |
| Failed payment release            | Owner held                                                        | Owner available                                                                     |
| Support-approved completed refund | Biller payable/clearing and any explicit fee/commission reversals | Customer available                                                                  |

The generic reversal operation reverses every original entry in a new transaction. Payment Processing/Wallet must choose the source transaction and refund policy, set an appropriate business reference, and ensure a full reversal is not requested more than once for the same payment. The original payment state and refund approval remain owned by those modules.

Only the `LedgerAccount` for a biller is keyed by an opaque `external_reference` (such as its catalog code); this schema creates no Biller Catalog or Payment Processing tables or FKs.
