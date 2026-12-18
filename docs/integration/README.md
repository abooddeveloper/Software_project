# PayLink module integration guide

This guide is the integration boundary for Payment Processing, Biller Catalog/Integration, and Fraud/Notifications/Reconciliation. These modules must call exported application contracts and must not read or write another module's Prisma models.

## 1. Ownership and dependency rules

| Module                               | Owns                                                                                                          | Other modules use                                                                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Accounts                             | User profile, roles, verification level, account status and administrative changes                            | `AccountsService` public lookup/authorization methods only where explicitly exported                                                                  |
| Authentication                       | Argon2id password hashing/verification, JWT issue/validation, authenticated principal                         | Auth endpoints and `AuthenticatedUser`; do not read credential columns                                                                                |
| Wallet                               | Wallet operation policy, balance/history APIs, top-ups, holds, capture, release, refunds and their audit rows | `WalletService` injected with `WALLET_SERVICE`; committed event stream via `WALLET_EVENT_STREAM`                                                      |
| Ledger                               | Ledger chart, immutable entries/transactions, balancing, references, balances                                 | Wallet is the business writer. Payment and Biller must not call `LEDGER_SERVICE` or access ledger models                                              |
| Payment Processing + Fees            | Payment status, payment idempotency, fees and commissions                                                     | Calls Wallet holds/capture/release/refund as appropriate; owns `PaymentStatus` transitions                                                            |
| Biller Catalog + Integration         | Biller definitions, service catalog, adapters and provider protocol                                           | Payment consumes its catalog/adapter contract. It does not depend on Wallet or Ledger internals                                                       |
| Fraud, Notifications, Reconciliation | Risk decisions, message delivery, settlement matching and reports                                             | Fraud policy is called through a public decision port; Notifications consumes Wallet events; Reconciliation consumes event/public reporting contracts |

```mermaid
flowchart LR
  Accounts --> Auth[Authentication]
  Accounts --> Wallet
  Wallet -->|WALLET_SERVICE calls| Ledger
  Payment[Payment Processing + Fees] -->|WALLET_SERVICE only| Wallet
  Payment -->|catalog contract| Biller[Biller Catalog + Integration]
  Payment --> Fraud
  Wallet -. committed wallet events .-> Notifications
  Payment -. payment events .-> Notifications
  Ledger -. journal/report contract .-> Reconciliation
  Accounts -. UserRegistered event/contract .-> Notifications
```

`WalletModule` imports Ledger and Accounts internally and exports `WALLET_SERVICE` and `WALLET_EVENT_STREAM`. A consuming Nest module imports `WalletModule`; it does not import `PrismaService`, Prisma models, the Wallet application implementation, or Ledger internals. Biller has no Wallet dependency. Biller identity reaches Wallet only as the opaque `billerReference` in a capture request.

Editable diagram source: [`module-dependencies.mmd`](./module-dependencies.mmd).

## 2. Shared vocabulary

Import from `src/shared/interfaces/index.ts` (or the owning interface file):

```ts
import {
  ACCOUNT_STATUSES,
  PAYMENT_STATUSES,
  PaymentStatus,
  USER_ROLES,
  VERIFICATION_LEVELS,
} from '../../shared/interfaces/shared-enums.interface.js';
import type {
  AccountStatusValue,
  PaymentStatus as PaymentStatusValue,
  UserRoleValue,
  VerificationLevelValue,
} from '../../shared/interfaces/shared-enums.interface.js';
import type { Money, MoneyDto } from '../../shared/interfaces/ledger-public-service.interface.js';
```

The values are:

- `UserRole`: `CUSTOMER`, `AGENT`, `ADMIN`, `SUPPORT`.
- `VerificationLevel`: `BASIC`, `VERIFIED`.
- `AccountStatus`: `ACTIVE`, `BLOCKED`.
- `PaymentStatus`: `INITIATED`, `FUNDS_HELD`, `SENT_TO_BILLER`, `COMPLETED`, `FAILED`, `UNKNOWN`, `REJECTED`, `REFUNDED`.
- `Money` / `MoneyDto`: `{ amount: string; currency: 'EGP' }`. Amounts are base-10 decimal strings (up to two fractional digits, PostgreSQL `NUMERIC(14,2)` range). Do not convert to JavaScript `number`; calculation is Prisma `Decimal` inside the owning service. Wallet balance and transaction response money values remain strings.

Payment status belongs to Payment. Wallet does not create a Payment table or read Payment's status column. The caller must call `captureHold` only after its status is `COMPLETED`, call `releaseHold` only after confirmed `FAILED` or `REJECTED`, and leave funds held for `UNKNOWN` (including timeout). A captured Wallet hold is the evidence Wallet requires before a Support refund.

## 3. Wallet provider and input/result contracts

The implemented public names are `HoldFundsCommand`, `CaptureHoldCommand`, `ReleaseHoldCommand`, and `RefundCompletedPaymentCommand`. Additive aliases are also exported for teams using the input terminology: `HoldFundsInput`, `CaptureHoldInput`, `ReleaseHoldInput`, and `RefundPaymentInput`. Existing command names remain supported. `HoldFundsResult` and `RefundPaymentResult` alias `WalletOperationResult`.

```ts
import { Inject, Injectable } from '@nestjs/common';
import {
  WALLET_SERVICE,
  type WalletService,
} from '../../shared/interfaces/wallet-public-service.interface.js';

@Injectable()
export class PaymentWalletAdapter {
  constructor(@Inject(WALLET_SERVICE) private readonly wallet: WalletService) {}
}
```

The relevant service surface is:

```ts
interface WalletService {
  getBalance(userId: string): Promise<WalletBalanceDto>;
  getTransactionHistory(
    userId: string,
    query: GetWalletTransactionHistoryQuery,
  ): Promise<PageDto<WalletTransactionDto>>;
  topUp(command: TopUpCommand): Promise<TopUpResult>;
  holdFunds(input: HoldFundsInput): Promise<HoldFundsResult>;
  captureHold(input: CaptureHoldInput): Promise<WalletOperationResult>;
  releaseHold(input: ReleaseHoldInput): Promise<WalletOperationResult>;
  refundCompletedPayment(input: RefundPaymentInput): Promise<WalletOperationResult>;
}
```

`getBalance` and history are user-scoped reads; the public REST controller always uses the authenticated user ID. Payment should use `holdFunds` as the authoritative funds check and should not make a read-then-charge decision from `getBalance`.

### Hold before biller call

Exactly one of `walletId` or `userId` is needed; if both are supplied they must identify the same owner. `actorUserId` must equal that wallet owner. The actor ID is supplied by trusted Payment application code after deriving the payer from the authenticated/request-owned payment, never from an arbitrary client field.

```ts
const held = await wallet.holdFunds({
  actorUserId: payment.payerUserId,
  userId: payment.payerUserId,
  amount: { amount: '352.50', currency: 'EGP' },
  paymentReference: payment.reference,
  description: 'Payment funds reservation',
  idempotencyKey: `hold:${payment.reference}`,
});
// held.status is POSTED or ALREADY_POSTED; held.ledgerTransactionId is the journal ID.
```

Hold posts debit Customer/Agent Available and credit the matching Held account. Wallet serializes concurrent holds for one owner, checks available funds in the transaction, persists the hold, writes audit, and posts both journal lines atomically.

### Capture after confirmed completion

```ts
if (payment.status === PaymentStatus.COMPLETED) {
  await wallet.captureHold({
    paymentReference: payment.reference,
    billerReference: payment.billerReference,
    actorUserId: payment.payerUserId,
    idempotencyKey: `capture:${payment.reference}`,
    // Optional: exact allocation from Payment + Fees. Omit for a no-fee payment.
    allocations: {
      billerPayable: { amount: '345.00', currency: 'EGP' },
      feeRevenue: { amount: '5.00', currency: 'EGP' },
      // agentCommissionPayable: { amount: '2.50', currency: 'EGP' },
    },
  });
}
```

Capture debits the owner's Held account and credits configured system accounts. When `allocations` is omitted, the entire amount goes to `BILLER_PAYABLE` for backwards compatibility. When supplied, the positive `billerPayable` plus optional `feeRevenue` and `agentCommissionPayable` must sum exactly to the hold amount; non-zero fees/commissions credit the PayLink-owned `PAYLINK` chart accounts. `billerReference` matches a configured `BILLER_PAYABLE` account external reference (development seed: `DEMO_BILLER`). Fee calculation/ownership stays with Payment + Fees; these are posting allocations only. A full refund creates a new reversal that debits every original biller/fee/commission credit and credits the wallet available account. Original entries remain immutable.

### Release only after confirmed failure

```ts
if (payment.status === PaymentStatus.FAILED || payment.status === PaymentStatus.REJECTED) {
  await wallet.releaseHold({
    paymentReference: payment.reference,
    reason: 'Biller confirmed payment failure',
    actorUserId: payment.payerUserId,
    idempotencyKey: `release:${payment.reference}`,
  });
}
// For UNKNOWN or timeout: do not call releaseHold; leave the hold OPEN and reconcile status.
```

The actor for capture and release must be the wallet owner. One hold can transition from `OPEN` to only one terminal status (`CAPTURED` or `RELEASED`). Repeating the same financial operation returns the original transaction as `ALREADY_POSTED`; crossing to the other terminal operation conflicts.

### Support-approved refund

```ts
const refund = await wallet.refundCompletedPayment({
  paymentReference: payment.reference,
  amount: { amount: payment.amount, currency: 'EGP' },
  supportApproverUserId: supportActor.userId,
  approvalReference: supportApproval.reference,
  reason: 'Support approved duplicate biller charge refund',
  idempotencyKey: `refund:${payment.reference}`,
});
```

Wallet verifies the Support user's current role and active status, requires the hold to be `CAPTURED`, requires the full original amount, and checks the original capture posting. It posts a new transaction reversing all original external credits and crediting wallet available. Original ledger entries remain immutable. Refunds are unique by payment reference; same exact key/request is idempotent.

### Top-up inputs

The REST endpoint is `POST /api/v1/wallet/topups`. Card example: `{ "method": "SIMULATED_CARD", "amount": "50.00", "idempotencyKey": "topup-123", "cardToken": "opaque-test-token" }`. Agent cash example: `{ "method": "AGENT_CASH", "amount": "50.00", "idempotencyKey": "cash-123", "customerUserId": "<customer UUID>" }`. A customer can only use simulated card for their own wallet; only an active AGENT can submit agent cash. The simulated card adapter is local and is not a gateway. Card tokens are never persisted in audit metadata.

## 4. Reference and idempotency rules

| Operation | Ledger business reference    | Idempotency behavior                                                         |
| --------- | ---------------------------- | ---------------------------------------------------------------------------- |
| Top-up    | generated `TOPUP:<uuid>`     | caller key unique; same request returns the original top-up                  |
| Hold      | `HOLD:<paymentReference>`    | defaults to same stable key; payment reference is unique                     |
| Capture   | `CAPTURE:<paymentReference>` | defaults to same stable key; only one capture per hold                       |
| Release   | `RELEASE:<paymentReference>` | defaults to same stable key; only one release per hold                       |
| Refund    | `REFUND:<paymentReference>`  | caller key required; one refund per payment reference and approval reference |

Payment references are opaque strings (up to 160 chars) to Wallet. They do not create a Payment foreign key. Ledger reference/idempotency conflicts are returned as structured conflict errors; callers should reuse the original key on retries and must not create a new payment reference to retry the same payment.

## 5. Errors

HTTP errors use the shared shape produced by `ApiExceptionFilter`:

```json
{
  "code": "INSUFFICIENT_FUNDS",
  "message": "Available wallet funds are insufficient for this hold",
  "statusCode": 409,
  "details": { "required": "352.50", "available": "200.00", "currency": "EGP" },
  "timestamp": "2026-12-18T10:00:00.000Z",
  "path": "/api/v1/payments"
}
```

Internal module calls throw Nest `HttpException` classes with the same `code`, `message`, and optional `details` in `getResponse()`. API callers receive the normalized envelope. Payment should branch on `code`, not message text.

| Code                                                                                                                                                                       | Status | Handling                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -----: | -------------------------------------------------------------------- |
| `INVALID_AMOUNT`, `UNSUPPORTED_CURRENCY`, `INVALID_REFERENCE`, `WALLET_REFERENCE_REQUIRED`, `INVALID_IDEMPOTENCY_KEY`                                                      |    400 | Correct input; do not retry unchanged                                |
| `WALLET_NOT_FOUND`, `WALLET_HOLD_NOT_FOUND`, `SYSTEM_LEDGER_ACCOUNT_NOT_FOUND`                                                                                             |    404 | Resolve provisioning/reference configuration                         |
| `ACCOUNT_BLOCKED`, `ROLE_NOT_ALLOWED`, `SUPPORT_APPROVAL_REQUIRED`, `WALLET_OWNER_REQUIRED`                                                                                |    403 | Stop and correct authorization/context                               |
| `INSUFFICIENT_FUNDS`, `PAYMENT_REFERENCE_ALREADY_USED`, `WALLET_HOLD_ALREADY_FINALIZED`, `PAYMENT_NOT_CAPTURED`, `REFUND_AMOUNT_MISMATCH`, `REFUND_REFERENCE_ALREADY_USED` |    409 | Do not create a second financial reference; reconcile existing state |

## 6. Events and Notifications

Wallet currently exposes its committed events through the public stream token rather than requiring Notifications to import Wallet's implementation class. Shared event payload types for registration and Payment are exported from `src/shared/interfaces/domain-events.interface.ts`; their producers remain owned by Accounts and Payment respectively.

```ts
import { Inject, OnModuleDestroy } from '@nestjs/common';
import {
  WALLET_EVENT_STREAM,
  type WalletEvent,
  type WalletEventStream,
} from '../../shared/interfaces/wallet-public-service.interface.js';

class WalletNotificationsConsumer implements OnModuleDestroy {
  private readonly subscription;
  constructor(@Inject(WALLET_EVENT_STREAM) stream: WalletEventStream) {
    this.subscription = stream.events$.subscribe((event: WalletEvent) => this.handle(event));
  }
  onModuleDestroy(): void {
    this.subscription.unsubscribe();
  }
  private handle(event: WalletEvent): void {
    // Deduplicate by event.eventId; branch on event.name.
  }
}
```

The discriminated event names are `WalletToppedUp`, `FundsHeld`, `FundsCaptured`, `FundsReleased`, and `RefundCompleted`. Example payloads:

```json
{
  "eventId": "f5041d31-a707-47af-96e8-c86d66b7100a",
  "name": "WalletToppedUp",
  "occurredAt": "2026-12-18T10:00:00.000Z",
  "payload": {
    "walletId": "<wallet UUID>",
    "ownerUserId": "<customer UUID>",
    "actorUserId": "<agent or customer UUID>",
    "amount": { "amount": "50.00", "currency": "EGP" },
    "method": "AGENT_CASH",
    "businessReference": "TOPUP:<uuid>",
    "ledgerTransactionId": "<ledger UUID>"
  }
}
```

```json
{
  "eventId": "e9dfb469-72e9-49be-8181-8130f30e0b21",
  "name": "FundsHeld",
  "occurredAt": "2026-12-18T10:01:00.000Z",
  "payload": {
    "walletId": "<wallet UUID>",
    "paymentReference": "PAY:<payment reference>",
    "amount": { "amount": "50.00", "currency": "EGP" },
    "ledgerTransactionId": "<ledger UUID>",
    "actorUserId": "<wallet owner UUID>"
  }
}
```

All wallet events are emitted after the corresponding database transaction commits. Current delivery uses an in-process RxJS `Subject`: it is suitable for same-process subscribers, but is not durable, replayable, cross-instance, or an outbox. Notifications requiring delivery through restarts or multiple API instances must use a future durable outbox/broker adapter; do not treat this stream as a delivery guarantee. Consumers should be idempotent by `eventId`.

Shared type-only contracts also define `UserRegisteredEvent`, `PaymentCompletedEvent`, and `PaymentFailedEvent` in `PayLinkDomainEvent`. Those event producers belong to Accounts and Payment, which have not yet been integrated with Wallet's event publisher. Until a common broker/outbox adapter is implemented, Notifications can subscribe to Wallet events via `WALLET_EVENT_STREAM`; it must subscribe to each owning module's published stream when those modules arrive. `PAYLINK_EVENT_STREAM` is the shared future adapter token contract, not currently bound by the application.

## 7. Database ownership and Prisma relations

Prisma model names are singular PascalCase and map to snake_case tables via `@@map`/`@map`:

- `User` is the Accounts record; it has one optional `Wallet`. It stores role, verification and status enums. There is no separate `Account` model.
- `Wallet` belongs to one `User`; its ID is not supplied to Payments as a model handle.
- `LedgerAccount` may belong to one Wallet (available/held) or be a system account (clearing/funding/biller payable/fee/commission). `(walletId, category, currency)` is unique for wallet accounts; system account categories use unique external references.
- `LedgerTransaction` has a unique business reference and idempotency key and owns many `LedgerEntry` rows. Posted transaction/entry mutation is rejected by PostgreSQL triggers.
- `WalletTopUp` belongs to its customer wallet, actor user, optional source agent wallet, and optional posted Ledger transaction.
- `WalletHold` belongs to a wallet and initiator; its unique `paymentReference` is a string rather than a Payment FK. Separate optional capture/release Ledger transaction relations record the terminal transition.
- `WalletRefund` belongs to the wallet, a hold through unique `paymentReference`, a Support approver, and a posted refund transaction.
- `AuditLog` references an actor user where available and records action/entity/reason/before/after/timestamp. App financial and administrative writes populate actor IDs; secrets are excluded.

Payment owns Payment models and statuses. Biller owns catalog/integration models. Neither module should add foreign keys from its models to Wallet internals or read wallet/ledger tables. Wallet stores opaque references; Ledger chart accounts are owned/configured by Ledger.

## 8. Audit obligations

The Accounts/Auth/Wallet/Ledger implementation audits registration, successful login, account block/unblock, card and agent-cash top-ups, holds, captures, releases, refund request/approval/completion, and each ledger posting. Every app-written financial/admin audit row includes `actorUserId`; actor attribution is wallet owner for hold/capture/release, the actual customer/agent for top-ups, Support for refund request/approval, and explicit or uniquely inferred owner for ledger posting. Audit reasons are fixed action text; no password, JWT, card token, or raw request body is logged. Failed unauthenticated logins are not attributed to a user audit actor.

## 9. Integration tests

Run the ordinary suite with `npm test` (build, Jest, and preserved `node:test` health tests). PostgreSQL suites run only when their dedicated URLs are configured:

```powershell
$env:WALLET_TEST_DATABASE_URL = 'postgresql://.../paylink_test'
$env:LEDGER_TEST_DATABASE_URL = 'postgresql://.../paylink_test'
npm run test:jest -- --runInBand
```

Each suite creates a UUID-named temporary schema, deploys the existing migrations into that schema, and drops only its own schema. Use a disposable test database account with permission to create/drop schemas; never point these variables at production. Wallet integration tests cover top-up, holds, capture, release, refund, rollback and concurrent holds. Ledger integration tests cover balancing, idempotency, balances and database-enforced immutability.

Consumer modules should add tests for: hold before biller call; capture only on completed; release only on confirmed failure; unknown leaves hold open; retry idempotency; handling the shared error `code`; Notification subscription/unsubscription and event deduplication.

## Contract compatibility notes

No existing method or enum values are renamed here. The prior `*Command` names remain valid. Input-oriented aliases (`HoldFundsInput`, `CaptureHoldInput`, `ReleaseHoldInput`, `RefundPaymentInput`), result aliases, shared enum constants/types, `Money`, and `WALLET_EVENT_STREAM` are additive. Existing Wallet REST paths and Prisma enum/model names are unchanged. Do not use the internal `postInTransaction` Ledger method from Payment; it exposes Prisma transaction context for Wallet's atomic operation records and is not the Payment API.
