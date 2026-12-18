# Module ownership and integration rules

## Ownership

| Feature module                         | Owns                                                                                                                                     | Public surface / consumers                                                                                                                                                             |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Accounts                               | User profile, unique email/phone, role, verification level, account status/block state, account creation and safe user summary           | `AccountsService` (lookup/authorize user summary); Authentication, Wallet, Fraud, Admin/support flows                                                                                  |
| Authentication                         | Password hashing/verification, login, access-token issuance and validation, current-principal mapping                                    | Nest guard/strategy and authentication REST endpoints; other modules consume authenticated principal/Accounts public lookup, never auth tables                                         |
| Wallet                                 | Wallet lifecycle and public balance/history queries; top-up orchestration; hold/capture/release/refund use cases and their policy checks | `WalletService` / `WALLET_SERVICE`; Payment Processing calls hold/capture/release, clients use wallet REST endpoints                                                         |
| Ledger                                 | Account chart, immutable journal, balanced posting, idempotent business references, ledger-derived balances and transaction reads        | `LedgerPublicService`; Wallet is the primary writer. Other modules request wallet effects through Wallet, never post/read private ledger repositories directly                         |
| Payment Processing + Fees              | Payment aggregate/status transitions, payment idempotency, fee calculation and commission calculation                                    | Calls Wallet public contract for holds/capture/release; emits `PaymentCompleted`/`PaymentFailed`; does not write wallet/ledger tables                                                  |
| Biller Catalog + Integration           | Biller/service definitions, inquiry and biller adapters/protocols                                                                        | Payment Processing consumes its public catalog/adapter contracts; does not access its Prisma repositories                                                                              |
| Fraud + Notifications + Reconciliation | Fraud decisions/velocity, notification delivery, settlement matching and reports                                                         | Fraud exposes decision contract to payment/top-up use cases; Notifications/Reconciliation consume committed events or explicit public APIs; no direct database access to other modules |

## Layering within each feature module

Use the same inward dependency direction in each module:

```text
presentation (controllers, HTTP DTOs, guards)
             ↓
application (use cases, public service implementation, ports)
             ↓
domain (entities/value objects/policies; no Nest/Prisma dependency)
             ↑
infrastructure (Prisma repositories, provider adapters, event outbox)
```

Controllers validate/map requests and invoke application services. They do not calculate fees, change balances, decide payment transitions, or call Prisma directly. Prisma repositories are private to their owning module. Public service interfaces are exported via a module's public API/provider token and injected by consumers.

## Dependency rules

1. Accounts is a foundational module; it does not depend on Wallet, Payment Processing, or other business modules. The Auth registration use case coordinates Accounts and Wallet provisioning using one Prisma transaction; wallet creation and its Ledger accounts remain owned by their respective modules, with no reverse dependency.
2. Authentication depends on Accounts' public user lookup and owns credential/token concerns. Accounts must not depend on Authentication.
3. Wallet depends on Ledger's public posting/query contract. Ledger does not depend on Wallet; it accepts account identifiers/category data and has no wallet business rules.
   Wallet top-ups invoke Ledger's transaction-aware posting operation inside the same PostgreSQL transaction as the top-up record and audit row. Wallet events publish only after commit. Available and held balances are ledger-derived; Wallet never updates a balance column.
4. Payment Processing depends on Wallet's public service contract and may consume Wallet events. Wallet does not depend on Payment Processing; payment references and statuses are opaque input values to Wallet.
5. Fraud exposes a policy/decision interface. Payment Processing and top-up application flows consume it through DI; Fraud does not own or mutate wallet/payment records.
6. Notifications and Reconciliation consume committed events or their owning modules' public query services. They do not poll another module's private tables.
7. Cross-module communication is through injected public providers or typed events. No direct imports of another module's entities, Prisma client/repository, or internal application services.
8. Keep the module dependency graph acyclic. Shared enums/DTOs/event types are dependency-leaf contracts only; do not turn a shared folder into a shared business-logic module.

## REST ownership

All REST endpoints use `/api/v1`. Accounts/Auth own registration/login and account endpoints; Wallet owns balance, history, and top-up endpoints. Payment Processing owns payment endpoints and invokes Wallet internally. Do not expose ledger posting endpoints to end users. Global error mapping emits `ApiErrorDto` consistently.

Suggested route shapes (team may refine before implementation):

- `POST /api/v1/accounts` — register customer.
- `POST /api/v1/auth/login` — authenticate and issue token.
- `GET /api/v1/wallet` and `GET /api/v1/wallet/transactions` — own wallet balance/history.
- `POST /api/v1/wallet/topups` — method-discriminated `SIMULATED_CARD` or `AGENT_CASH` top-up.
- Payment Processing calls Wallet's public API for payment hold/capture/release; do not make internal HTTP calls between modules in this monolith.
