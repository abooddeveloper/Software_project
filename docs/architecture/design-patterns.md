# Design patterns in PayLink

PayLink uses five main GoF patterns. Each one was picked because it fixes a specific problem from the requirements pack (`docs/requirements.md`), not because we wanted to tick a box. Supporting patterns (Dependency Injection with provider tokens, Repository-style Prisma services per module, Unit of Work, and the double-entry Ledger) are listed at the end.

| #   | Pattern                 | Category    | Module                                       |
| --- | ----------------------- | ----------- | -------------------------------------------- |
| 1   | Strategy                | Behavioural | Fees                                         |
| 2   | State                   | Behavioural | Payments                                     |
| 3   | Adapter                 | Structural  | Biller Integration                           |
| 4   | Chain of Responsibility | Behavioural | Fraud                                        |
| 5   | Observer                | Behavioural | Notifications (and Reconciliation, Payments) |

---

## 1. Strategy — fee calculation

**Problem.** Each biller category has a different fee rule (section 3.3): electricity and water pay a fixed 2.50 EGP, mobile top-up pays 1.5% with a 1.00 EGP minimum, internet pays a tiered 2.00/4.00 EGP. Admins must be able to change these values at runtime (US-22), and a promotion can make the fee 0 for one biller (US-21 AC4).

**How it is applied.** `FeeStrategy` is a one-method interface (`calculate(amount): string`). There is one class per rule kind. The `createFeeStrategy(rule)` factory reads a rule stored as JSON in the `fee_rules` table and returns the matching strategy. `quoteFee()` applies the active promotion first and otherwise delegates to the strategy. All arithmetic uses `decimal.js` and rounds half-up once at the end (`roundMoney`).

**Participants.**

- Strategy interface: `FeeStrategy`
- Concrete strategies: `FixedFeeStrategy`, `PercentageFeeStrategy`, `TieredFeeStrategy`
- Factory: `createFeeStrategy(rule: FeeRuleConfig)`
- Context: `quoteFee()` and the Fees application service that loads the rule from `fee_rules` and the promotion from `promotions`

```mermaid
classDiagram
  class FeeStrategy {
    <<interface>>
    +calculate(amount) string
  }
  FeeStrategy <|.. FixedFeeStrategy
  FeeStrategy <|.. PercentageFeeStrategy
  FeeStrategy <|.. TieredFeeStrategy
  class FeeService {
    +quote(billerId, category, amount) FeeQuote
  }
  FeeService ..> FeeStrategy : createFeeStrategy(rule)
```

**Why it beats the alternative.** The obvious alternative is a `switch (category)` with hard-coded numbers inside Payment Processing. That puts business values in code (breaking the "rules in configuration" requirement), and every new rule kind means editing the payment flow. With Strategy, the payment flow only asks for a quote; a new kind of rule is one new class plus one factory branch, and changing a value is a database update.

---

## 2. State — payment life cycle

**Problem.** A payment must be in exactly one state and move only along the transitions of section 3.4 (US-13). Mistakes here cost real money: an `UNKNOWN` payment must never be refunded automatically, `REJECTED` and `REFUNDED` are final, and `COMPLETED` only allows the support-approved refund (Q-11). Duplicate callbacks (HC-6) must not move a payment twice.

**How it is applied.** Each status has its own state class that knows which events it accepts. The `Payment` aggregate delegates every event (`fundsHeld`, `sentToBiller`, `billerConfirmed`, `billerRefused`, `noAnswer`, `refundApproved`, ...) to its current state object. A state either returns the next state or throws `InvalidTransition`, which the application service logs and turns into a no-op (for duplicates) or an error. Every successful transition writes a `payment_status_history` row and, after commit, publishes `PaymentStatusChanged`.

**Participants.**

- Context: `Payment` (domain aggregate in `src/modules/payments/domain/`)
- State interface: `PaymentState`
- Concrete states: `InitiatedState`, `FundsHeldState`, `SentToBillerState`, `CompletedState`, `FailedState`, `UnknownState`, `RejectedState`, `RefundedState`
- Client: `PaymentsService` (application layer), which also calls Wallet hold/capture/release

```mermaid
classDiagram
  class Payment {
    -state: PaymentState
    +apply(event) void
  }
  class PaymentState {
    <<interface>>
    +on(event, payment) PaymentState
  }
  Payment o-- PaymentState
  PaymentState <|.. InitiatedState
  PaymentState <|.. FundsHeldState
  PaymentState <|.. SentToBillerState
  PaymentState <|.. UnknownState
  PaymentState <|.. CompletedState
  PaymentState <|.. FailedState
  PaymentState <|.. RejectedState
  PaymentState <|.. RefundedState
```

```text
INITIATED -> FUNDS_HELD -> SENT_TO_BILLER -> COMPLETED | FAILED | UNKNOWN
INITIATED -> REJECTED
UNKNOWN   -> COMPLETED | FAILED
FAILED    -> REFUNDED
COMPLETED -> REFUNDED (support approval only)
```

**Why it beats the alternative.** The alternative is `if (payment.status === ...)` checks spread across the service, the callback handler, the re-query job and reconciliation. Four entry points means four places to forget a rule. With State, the transition table lives in one place, each state class is unit-tested on its own, and an illegal move (for example `UNKNOWN -> REFUNDED`) is impossible by construction rather than by code review.

---

## 3. Adapter — one adapter per biller

**Problem.** ElectroCo speaks REST JSON, AquaCo speaks SOAP-style XML with its own field names and error codes, and TopUpNet answers "accepted" and later calls us back (US-17). Payment Processing must treat all of them the same way, and adding a biller or changing one (ElectroCo v2) must not touch other modules (US-19, NFR-04).

**How it is applied.** Payment Processing depends only on the `BillerGateway` interface (`src/shared/interfaces/biller-gateway.interface.ts`), injected with the `BILLER_GATEWAY` token. Its results are normalised: `CONFIRMED`, `REFUSED`, `ACCEPTED` or `NO_ANSWER`. Inside Biller Integration, `BillerGatewayService` looks up the adapter for a biller code in `BillerAdapterRegistry` and wraps every call in a timeout, so a slow biller becomes `NO_ANSWER`. Each adapter translates our request into the biller's format and translates the answer (and error codes) back.

**Participants.**

- Target: `BillerGateway` (`inquire`, `pay`, `queryStatus`)
- Adapters: `ElectroCoAdapter`, `AquaCoAdapter`, `TopUpNetAdapter` (all implement `BillerAdapter`)
- Adaptees: the mock biller HTTP APIs in `mock-billers/electroco`, `mock-billers/aquaco`, `mock-billers/topupnet`
- Registry: `BillerAdapterRegistry` (biller code -> adapter)
- Client: `PaymentsService`

```mermaid
classDiagram
  class BillerGateway {
    <<interface>>
    +inquire(req) BillInquiryResult
    +pay(req) BillerPaymentResult
    +queryStatus(code, ref) BillerStatusResult
  }
  class BillerAdapter {
    <<interface>>
    +code: string
  }
  BillerGateway <|.. BillerGatewayService
  BillerGatewayService --> BillerAdapterRegistry
  BillerAdapterRegistry o-- BillerAdapter
  BillerAdapter <|.. ElectroCoAdapter
  BillerAdapter <|.. AquaCoAdapter
  BillerAdapter <|.. TopUpNetAdapter
  PaymentsService --> BillerGateway : BILLER_GATEWAY
```

**Why it beats the alternative.** Without adapters, Payment Processing would contain JSON, XML and callback logic for every biller, and a biller's API change would ripple into the payment state machine. With adapters, protocol details and error-code mapping live in one file per biller. ElectroCo v2 is a change to `ElectroCoAdapter` only (see [electroco-v2-change.md](./electroco-v2-change.md)). We considered a Facade instead, but a facade alone still needs per-biller translation somewhere; Adapter is that translation.

---

## 4. Chain of Responsibility — fraud checks

**Problem.** Before any money is held, a payment must pass several independent checks (US-23, US-24, US-25): blocked account, an active velocity block, single-payment min/max, daily limit per verification level, and the velocity rule itself. Each rule has its own rejection code, the order matters (cheap checks first, and the velocity counter must not count payments that an earlier rule already rejected for a blocked account), and the team expects more rules later.

**How it is applied.** Each rule is a handler with one method `check(context)` that returns `PASS` or `REJECT(code)`. Handlers are linked in a fixed order; the first rejection stops the chain. The chain is built by the Fraud module and exposed to Payment Processing only through the `FRAUD_CHECK` token. Limits come from `business_settings`, so the rules contain no numbers.

**Participants.**

- Handler interface: `FraudRule`
- Concrete handlers: `BlockedAccountRule`, `ActiveVelocityBlockRule`, `AmountRangeRule`, `DailyLimitRule`, `VelocityRule`
- Chain builder / client entry point: `FraudCheckService` (provided as `FRAUD_CHECK`)
- Client: `PaymentsService`

```mermaid
classDiagram
  class FraudRule {
    <<interface>>
    +setNext(rule) FraudRule
    +check(ctx) FraudDecision
  }
  FraudRule <|.. BlockedAccountRule
  FraudRule <|.. ActiveVelocityBlockRule
  FraudRule <|.. AmountRangeRule
  FraudRule <|.. DailyLimitRule
  FraudRule <|.. VelocityRule
  FraudCheckService --> FraudRule : head of chain
  PaymentsService --> FraudCheckService : FRAUD_CHECK
```

**Why it beats the alternative.** One large `validatePayment()` function with nested ifs is harder to test and to reorder. With the chain, each rule is a small class with its own unit tests, adding a rule is one new class and one line in the chain builder, and the payment flow never changes.

---

## 5. Observer — payment and wallet events

**Problem.** When a payment changes state, several things must happen that are not part of the payment itself: send SMS and push (US-26), retry failed SMS 3 times (US-27), and keep data for reconciliation. A failing SMS provider must never affect the payment (HC-5, US-27 AC1).

**How it is applied.** Payment Processing is the subject: after the database transaction commits, it publishes `PaymentStatusChanged` on `PAYMENT_EVENT_STREAM`. Wallet does the same with its events on `WALLET_EVENT_STREAM`, and Biller Integration publishes verified TopUpNet callbacks on `BILLER_CALLBACK_STREAM` (Payments subscribes to that one). Notifications subscribes to payment and wallet events, renders the message from a DB template, sends it through the mock SMS/push providers, and retries up to 3 times before marking it `UNDELIVERED`. The subject does not know who is listening.

**Participants.**

- Subject interfaces: `PaymentEventStream`, `WalletEventStream`, `BillerCallbackStream` (`subscribe(listener)`)
- Concrete subjects: the in-process event streams provided by Payments, Wallet and Biller Integration
- Observers: `PaymentNotificationListener`, `WalletNotificationListener` (Notifications); `BillerCallbackListener` (Payments)
- Event payloads: `PaymentStatusChangedEvent`, `BillerCallbackEvent` (`src/shared/interfaces/`)

```mermaid
classDiagram
  class PaymentEventStream {
    <<interface>>
    +subscribe(listener) unsubscribe
  }
  PaymentsService --> PaymentEventStream : publishes PaymentStatusChanged
  PaymentEventStream <.. PaymentNotificationListener : subscribes
  class BillerCallbackStream {
    <<interface>>
    +subscribe(listener) unsubscribe
  }
  TopUpNetCallbackController --> BillerCallbackStream : publishes
  BillerCallbackStream <.. BillerCallbackListener : subscribes
  PaymentNotificationListener --> NotificationSender
  NotificationSender <|.. MockSmsSender
  NotificationSender <|.. MockPushSender
```

**Why it beats the alternative.** If `PaymentsService` called `notificationsService.sendSms()` directly, Payments would depend on Notifications, a slow SMS provider would slow down payments, and every new consumer would mean editing Payments. With Observer the dependency points the other way, events are published only after commit (so no SMS for a rolled-back payment), and listeners must be idempotent by `eventId`.

---

## Supporting patterns

| Pattern                                    | Where                                                                                                                      | Why                                                                                                                                |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Dependency Injection with provider tokens  | `WALLET_SERVICE`, `LEDGER_SERVICE`, `BILLER_GATEWAY`, `FRAUD_CHECK`, `PAYMENT_EVENT_STREAM`, `PAYMENT_RECONCILIATION_PORT` | Modules depend on interfaces in `src/shared/interfaces/`, never on another module's classes or Prisma models. Tests swap in fakes. |
| Repository-style Prisma service per module | `src/modules/*/infrastructure/`                                                                                            | Each module owns its tables; no cross-module Prisma queries.                                                                       |
| Unit of Work                               | `WalletService` top-up: one `prisma.$transaction` for the top-up row, ledger posting (`postInTransaction`) and audit row   | All or nothing; events are published only after commit.                                                                            |
| Double-entry Ledger                        | `src/modules/ledger/`, DB triggers in `prisma/migrations/20261217000100_accounts_wallet_ledger`                            | Balances are derived from immutable, balanced entries (see [ADR 0002](../adr/0002-double-entry-ledger-in-postgres.md)).            |

## Folder mapping

| Pattern                 | Folder                                                                      | Main files                                                                                                                                                                                                                                                                                                                                      |
| ----------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Strategy                | `src/modules/fees/`                                                         | `domain/fee-calculator.ts` (`FeeStrategy`, `FixedFeeStrategy`, `PercentageFeeStrategy`, `TieredFeeStrategy`, `createFeeStrategy`, `quoteFee`) and its spec; `application/fee.service.ts` reads `fee_rules`, `promotions` and `business_settings`                                                                                                |
| State                   | `src/modules/payments/`                                                     | `domain/payment-state.ts` (`PaymentState` interface, one class per status: `InitiatedState`, `FundsHeldState`, `SentToBillerState`, `UnknownState`, `FailedState`, `CompletedState`, `RejectedState`, `RefundedState`) and `payment-state.spec.ts`; context: `application/payments.service.ts` (`transition()`)                                 |
| Adapter                 | `src/modules/biller-integration/`                                           | `domain/biller-adapter.ts` (`BillerAdapter`), `infrastructure/adapters/electroco.adapter.ts`, `aquaco.adapter.ts`, `topupnet.adapter.ts`, `application/biller-adapter.registry.ts`, `application/biller-gateway.service.ts`; target interface `src/shared/interfaces/biller-gateway.interface.ts`; adaptees in `mock-billers/<name>/`           |
| Chain of Responsibility | `src/modules/fraud/`                                                        | `domain/fraud-rule.ts`, `domain/fraud-chain.ts`, `domain/rules/*.rule.ts` (blocked account, velocity block active, velocity, amount range, daily limit), `application/fraud.service.ts` (`FRAUD_CHECK`)                                                                                                                                         |
| Observer                | `src/modules/payments/`, `notifications/`, `biller-integration/`, `wallet/` | Subjects: `payments/application/payment-event-bus.service.ts` (`PAYMENT_EVENT_STREAM`), `biller-integration/application/biller-callback-bus.service.ts` (`BILLER_CALLBACK_STREAM`), `wallet/application/wallet-event-bus.service.ts`; observers: `notifications/application/notification-observer.service.ts`, `PaymentsService.handleCallback` |

If a file in this table is renamed, update the table in the same pull request.
