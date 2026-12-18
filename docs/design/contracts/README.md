# PayLink shared architecture contracts

These are design-time integration contracts for the NestJS modular monolith. The TypeScript file is illustrative shared vocabulary, not an implementation or a Nest module. Each owning feature module should define concrete classes, validation, persistence, and controller mappings locally.

## Shared conventions

- Runtime: NestJS feature modules, TypeScript, PostgreSQL, Prisma.
- HTTP routes are rooted at `/api/v1`; route handlers adapt HTTP to application services. Business rules stay in application/domain layers.
- Money is Prisma `Decimal` internally, never JavaScript `number` for financial arithmetic. REST/event values are base-10 decimal strings with currency `EGP`.
- Round half-up to two decimal places at a named business boundary. Preserve exact decimal input until that boundary; do not round repeatedly.
- Cross-module calls use exported public providers and injected interfaces/tokens. A module must not import another module's Prisma models, repositories, or tables.
- Persist financial effects and an outbox event in one PostgreSQL transaction. Publish events only after commit; consumers must be idempotent.
- Every financial command carries a stable business reference and idempotency key. A repeated key and identical request returns the original result; same key with a different request is rejected.
- The TypeScript contracts use string IDs and decimal strings at boundaries. Concrete module persistence may map those IDs to Prisma UUID fields and decimal strings to Prisma `Decimal`.

## REST error envelope

All API errors use `ApiErrorDto` from `shared-contracts.ts`:

```json
{
  "code": "INSUFFICIENT_FUNDS",
  "message": "The wallet does not have enough available funds.",
  "statusCode": 409,
  "details": { "required": "352.50", "available": "200.00", "currency": "EGP" },
  "timestamp": "2026-12-17T10:00:00.000Z",
  "path": "/api/v1/wallet/holds"
}
```

`details` is `null` when there is no safe, useful structured detail. Never return secrets, password hashes, card tokens, or internal stack traces. Use stable machine-readable `code` values; map validation, authentication, authorization, conflict, and domain errors to appropriate HTTP status codes.

## Ledger posting rules

`LedgerPublicService.post` accepts positive entry amounts and explicit `DEBIT`/`CREDIT` sides. For each posted transaction, sum of debits must equal sum of credits in EGP. A transaction is posted atomically with all entries; unbalanced or duplicate-conflicting requests fail without partial entries. Once posted, transactions and entries are append-only. Fixes use compensating transactions with new references.

Wallet customer and agent funds are liabilities PayLink owes to wallet owners. Their balance is `sum(CREDIT) - sum(DEBIT)` for the owner's account and currency. Thus a hold debits the available liability and credits the held liability. A release reverses that transfer. A capture debits held liability and credits biller payable, fee revenue, and (if applicable) agent commission payable. Both customers and agents have available and held accounts. System funding/clearing accounts are separately classified and use their defined account normal side; never mix their balances into wallet available balance.

`WalletBalanceDto` is a ledger-derived projection. A cached/materialized balance can accelerate reads, but must be transactionally maintained and reconcilable to the immutable entries. Concurrent holds must serialize on the wallet/account (for example, row locking or serializable transaction with retry) so available funds cannot go negative.

## Wallet operations and refunds

- **Hold:** atomically debit customer/agent available and credit the same owner's held liability. Require payment reference and idempotency key. Reject if available funds are insufficient.
- **Capture:** settle a previously held payment. Debit held funds and credit biller payable, fee revenue, and commission payable. It cannot capture a released or already captured hold.
- **Failed-payment release:** return held funds to available through a compensating balanced transaction. This is not a refund of a completed payment and should be called only for a failed payment/authorized release transition.
- **Completed-payment refund:** distinct command, only after Support approval. Credit the customer's available liability and debit the appropriate biller payable/clearing or refund funding account, with fee/commission reversals represented explicitly when policy requires them. Require approval reference, approver, reason, and idempotency key. Do not implement this as releasing a hold.
- **Card top-up:** authorize through `CardTopUpProvider`; only an approval posts a balanced transaction (debit card clearing, credit customer available). A decline posts no wallet credit.
- **Agent cash top-up:** one transaction debits agent available and credits customer available for the same amount; both entries share the transaction and business reference.

## Events

The event union in `shared-contracts.ts` defines the names and payload shapes. These are domain events, not synchronous commands. Keep payloads minimal and version changes deliberately. `eventId` is unique; consumers store/deduplicate it. Emit `FundsHeld`, `FundsCaptured`, `FundsReleased`, and `WalletToppedUp` only after the corresponding ledger transaction commits. `PaymentCompleted` and `PaymentFailed` are owned by Payment Processing and communicate payment lifecycle outcomes; Wallet/Ledger do not own payment status. `RefundCompleted` is emitted only after the approved refund ledger transaction commits.

## Files

- `shared-contracts.ts` — enums, public service interfaces, DTOs, error shape, account categories, and typed event payloads.
- `module-ownership.md` — ownership, exported surfaces, and dependency rules.
- `module-dependencies.mmd` — high-level module dependency diagram.
- `wallet-ledger-interaction.mmd` — hold, capture, release, refund, and top-up posting interactions.
- `wallet-financial-operations.md` — implemented WalletService commands, Payment lifecycle rules, events, and stable error codes.
