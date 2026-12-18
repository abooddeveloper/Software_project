# Wallet hold and refund contract

`WalletService` is the only application boundary for holds, captures, releases, and completed-payment refunds. Payment Processing injects `WALLET_SERVICE`; it never writes Wallet, Ledger, or Audit tables. Wallet delegates every posting and balance read to the exported `LedgerService` contract.

## Calls

- `holdFunds({ actorUserId, walletId? | userId?, amount: { amount, currency: 'EGP' }, paymentReference, description, idempotencyKey? })` reserves the exact amount. One of `walletId` or `userId` is required, and `actorUserId` must equal the wallet owner. The wallet owner is recorded as the hold initiator. A missing idempotency key is derived as `HOLD:<paymentReference>`.
- `captureHold({ paymentReference, billerReference, actorUserId, idempotencyKey? })` moves the full active hold to the configured `BILLER_PAYABLE` account whose ledger external reference is `billerReference`. The actor must be the hold owner or an active administrator/support settlement actor. The Payment module calls it only after its payment aggregate is `COMPLETED`.
- `releaseHold({ paymentReference, reason, actorUserId, idempotencyKey? })` returns the full active hold to available funds. The actor must be the hold owner or an active administrator/support settlement actor. The Payment module calls it only after confirmed `FAILED` or `REJECTED` status. A timeout or `UNKNOWN` result must leave the hold open. Wallet has no timeout release, polling, or automatic expiry path.
- `fundAgentWallet({ actorUserId, amount, idempotencyKey })` is available only to an active AGENT through `POST /wallet/agent-funding`. It creates an auditable `ADJUSTMENT` journal posting: debit `SYSTEM_FUNDING/GENERAL` and credit the authenticated agent's available account. Replays use the same deterministic `AGENT_FUND:<idempotencyKey>` reference and are idempotent.
- `refundCompletedPayment({ paymentReference, amount, supportApproverUserId, approvalReference, reason, idempotencyKey })` requires an active `SUPPORT` user, a captured hold, the exact captured amount, and the original capture posting. It debits the original biller payable account and credits the wallet available liability in a new `PAYMENT_REFUND` posting. It never edits the capture or its entries.

All amounts are positive decimal strings with at most two decimal places. Only EGP is accepted. Money arithmetic uses Prisma `Decimal`. Stable references are `HOLD:<paymentReference>`, `CAPTURE:<paymentReference>`, `RELEASE:<paymentReference>`, and `REFUND:<paymentReference>`. Hold rows, ledger postings, and their audits share a PostgreSQL transaction. Refund request audit is recorded after Support identity validation; the refund row, posting, approval audit, and completion audit share a transaction. Account row locks serialize concurrent holds for the same owner; the balance is checked through Ledger inside that transaction. Database constraints enforce posted ledger linkage and legal hold state transitions.

The `WalletHold` reaching `CAPTURED` records Wallet's completion evidence: Payment must call capture only after confirming `COMPLETED`. The refund path rejects absent or non-captured holds. This keeps the module graph acyclic; Wallet does not read Payment's private status table. Payment owns status transitions and must not call release for `UNKNOWN`.

## Events

`WalletEventBus` publishes `FundsHeld`, `FundsCaptured`, `FundsReleased`, and `RefundCompleted` only after the related transaction commits. Events carry an event ID, timestamp, wallet ID, payment reference, amount, ledger transaction ID, and where available actor/reason. This is an in-process publisher; durable delivery/outbox storage is not part of this contract.

## Error behavior

The methods reject with Nest `HttpException` subclasses using the shared API error envelope (`code`, `message`, `statusCode`, `details`, `timestamp`, `path`). Payment consumers should branch on `code`, not message text.

| Code                                                                                                                                                                                                       | HTTP status | Meaning                                                             |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------: | ------------------------------------------------------------------- |
| `INVALID_AMOUNT`, `UNSUPPORTED_CURRENCY`, `INVALID_REFERENCE`, `INVALID_DESCRIPTION`, `INVALID_IDEMPOTENCY_KEY`, `WALLET_REFERENCE_REQUIRED`                                                               |         400 | Invalid command data                                                |
| `WALLET_NOT_FOUND`, `WALLET_HOLD_NOT_FOUND`, `SYSTEM_LEDGER_ACCOUNT_NOT_FOUND`                                                                                                                             |         404 | Required wallet, hold, or configured biller account is absent       |
| `ACCOUNT_BLOCKED`, `ROLE_NOT_ALLOWED`, `SUPPORT_APPROVAL_REQUIRED`, `WALLET_ROLE_NOT_ALLOWED`, `WALLET_OWNER_REQUIRED`                                                                                     |         403 | Actor/account cannot perform the operation                          |
| `INSUFFICIENT_FUNDS`, `PAYMENT_REFERENCE_ALREADY_USED`, `WALLET_HOLD_ALREADY_FINALIZED`, `PAYMENT_NOT_CAPTURED`, `REFUND_AMOUNT_MISMATCH`, `REFUND_REFERENCE_ALREADY_USED`, `CAPTURE_REVERSAL_UNSUPPORTED` |         409 | Financial state or idempotency conflict; no partial posting commits |

An exact repeat of hold, capture, release, or refund returns the original ledger transaction with status `ALREADY_POSTED`. A reused reference with different immutable inputs returns a conflict. DB-level unique and deferred-constraint violations also abort the transaction; Ledger maps ledger idempotency conflicts through its public error contract.

Accounts registration, successful login, account status changes, top-ups, hold transitions, refund requests/approvals, and ledger postings are audited. Audit metadata excludes passwords, JWTs, card tokens, and caller-supplied free-text descriptions/reasons; audit reasons use fixed action text and business references. Failed logins with no authenticated actor are not stored as actor-attributed audit rows.

## Payment lifecycle usage

```text
Payment initiated -> holdFunds
  -> confirmed completed -> captureHold
  -> confirmed failed/rejected -> releaseHold
  -> unknown/timeout -> leave OPEN and held; reconcile/query Payment status later
Captured completed payment + Support approval -> refundCompletedPayment
```

No HTTP endpoint is exposed for journal operations. These methods are internal module calls. The existing wallet balance/history/top-up HTTP endpoints remain unchanged.
