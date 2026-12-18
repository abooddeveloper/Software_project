# PayLink backend

PayLink is a NestJS modular monolith with TypeScript, PostgreSQL, and Prisma. Feature modules own their application logic and persistence; other modules integrate through exported providers and shared contracts.

## Quick start (two commands)

Requirements: Docker with Docker Compose.

```bash
cp .env.example .env
docker compose up --build
```

The app container applies all Prisma migrations on start, then serves the API on port 3000. Check `GET http://localhost:3000/api/v1/health` and open `http://localhost:3000/api/v1/docs` for Swagger. Replace `JWT_ACCESS_SECRET` in `.env` with your own random value before deploying anywhere.

## Run without Docker

Requirements: Node.js 24, npm, and PostgreSQL 16.

1. Install dependencies with `npm ci`.
2. Copy `.env.example` to `.env` and set `DATABASE_URL` for your local PostgreSQL instance.
3. Apply migrations with `npx prisma migrate deploy`.
4. Build with `npm run build` (this also generates Prisma Client).
5. Optionally set `DEV_SEED_PASSWORD` and run `npm run db:seed` for demo customer, agent, admin and support users.
6. Start the API with `npm start`.

## Project commands

- `npm run build` — generate Prisma Client and compile TypeScript.
- `npm run lint` — lint TypeScript sources.
- `npm run format:check` — check formatting.
- `npm test` — run Jest tests and the preserved `node:test` suite.
- `npm run test:coverage` — run the tests with a coverage report (also run in CI).
- Set `LEDGER_TEST_DATABASE_URL` to a PostgreSQL test database and run `npm run test:jest` to execute the Ledger PostgreSQL integration suite. It creates a unique temporary schema, applies migrations there, and drops only that schema afterward. The PostgreSQL suite is skipped when this variable is unset.
- Set `WALLET_TEST_DATABASE_URL` to a PostgreSQL test database and run `npm run test:jest` to execute the Wallet PostgreSQL integration suite. It creates a unique temporary schema, applies migrations there, and drops only that schema afterward. The suite is skipped when this variable is unset.
- `npm run prisma:generate` — generate Prisma Client from `prisma/schema.prisma`.
- `npm run db:seed` — seed local accounts and system ledger accounts (requires `DEV_SEED_PASSWORD`).

The schema covers Accounts, Wallet, Ledger, top-ups, holds, refunds, and audit storage. Payment and biller records remain owned by their respective modules; only opaque payment references are stored here. See [the data dictionary](docs/design/data-dictionary.md) and [focused ER diagram](docs/design/accounts-wallet-ledger-er.puml).

## Authentication and Accounts

- `POST /api/v1/auth/register` accepts `{ name, phone, password, email? }` with an Egyptian mobile number (`01xxxxxxxxx`), creates a CUSTOMER with BASIC verification, and atomically provisions its wallet and available/held ledger accounts.
- `POST /api/v1/auth/login` accepts `{ phone, password }` and returns a bearer JWT. Password hashes are never part of API responses.
- `GET /api/v1/accounts/me` returns the authenticated account profile.
- `PATCH /api/v1/accounts/:userId/status` accepts `{ status: "ACTIVE" | "BLOCKED", reason }` and is restricted to ADMIN or SUPPORT. Support can manage customer and agent accounts; administrators can manage other accounts. Self status changes are forbidden and every change is audited with the operator's reason.

Blocked accounts cannot log in (`403 ACCOUNT_BLOCKED`), and wallet/payment controllers apply `JwtAuthGuard` followed by `ActiveAccountGuard`, so a token issued before the block stops working for financial operations. Payments already in progress still settle, and refunds are still credited. API error responses use the shared `code`, `message`, `statusCode`, `details`, `timestamp`, and `path` envelope.

## Wallet

- `GET /api/v1/wallet` returns available, held, and total balances as decimal strings in EGP. Values are derived from posted ledger entries.
- `GET /api/v1/wallet/transactions` supports `limit`, `cursor`, `sort` (`asc` or `desc`), `type`, `from`, and `to` query parameters.
- `POST /api/v1/wallet/topups` accepts a method-discriminated request with a positive two-decimal amount and an `idempotencyKey` (scoped to the caller, so different users can reuse the same key). `SIMULATED_CARD` requires `cardToken`; `AGENT_CASH` requires `customerUserId` and an authenticated AGENT. The card flow is simulated and does not contact a payment gateway.

Wallet top-up records, the ledger posting, and audit information are committed atomically. The wallet event is published only after commit. Available balances are never changed directly by Wallet; `LedgerService` owns all financial postings.

## Biller Integration and mock billers

`docker compose up` also starts three mock billers, each in its own container (`mock-billers/`):

| Biller    | Port | Protocol                     | Test data                                                                         |
| --------- | ---- | ---------------------------- | --------------------------------------------------------------------------------- |
| ElectroCo | 4001 | REST JSON                    | meters `12345` = 350.00, `67890` = 1200.50, `11111` = 75.25; other meters are 404 |
| AquaCo    | 4002 | SOAP-style XML, 2-4 s        | accounts `123456` = 120.00, `234567` = 89.90, `999999` closed (`E101`)            |
| TopUpNet  | 4003 | REST JSON + signed callbacks | numbers ending in `0000` fail (`TN_INVALID_MSISDN`); others succeed after ~3 s    |

Switch a mock's failure mode at runtime with `curl -X POST localhost:4002/__admin/mode -d '{"mode":"down"}'` (`normal`, `refuse`, `slow`, `down`); `GET /health` reports the mode. TopUpNet signs callbacks with HMAC-SHA256 (`x-topupnet-signature`) and calls `POST /api/v1/biller-callbacks/topupnet`; set `TOPUPNET_DUPLICATE_CALLBACKS=true` to make it send each callback twice.

Other modules use the `BILLER_GATEWAY` and `BILLER_CALLBACK_STREAM` tokens (`src/shared/interfaces/biller-gateway.interface.ts`). To add a biller, write a new `BillerAdapter` in `src/modules/biller-integration/infrastructure/adapters/` and add it to the `ADAPTERS` list in `biller-integration.module.ts`.

## Web client

The client is a no-build web app in `web/` (plain HTML, CSS and ES modules) served by the API at `/app`.

After `docker compose up --build`, open http://localhost:3000/app. Sign in with a seeded demo account (`npm run db:seed` with `DEV_SEED_PASSWORD`): customer `01012340001`, agent `01012340002`, admin `01012340003`, support `01012340004`.

- Customers: wallet balance (available and held), card top-up, recent activity, bill payment (biller, service, inquiry, confirm, receipt that refreshes while the biller is processing), payment history and notifications.
- Agents: the same payment flow with an optional walk-in customer phone and commission on the receipt, cash top-up for a customer and funding their own float.
- Support: find a payment with its status history, refund, search by status or biller, block or unblock an account.
- Admins: enable or disable billers, edit fee rules and business settings, daily totals.

Amounts are shown exactly as the API returns them; the client never does money arithmetic. Each top-up or payment submission uses one idempotency key, reused if the same submit is retried after a network error.

## Architecture

Feature modules are under `src/modules/` (`auth`, `accounts`, `wallet`, `ledger`) and use presentation, application, domain, and infrastructure layers. Cross-cutting Nest infrastructure is under `src/shared/`. Shared integration contracts and ownership diagrams are in [`docs/design/contracts/`](docs/design/contracts/README.md).

## Local deployment with rollback

`./scripts/deploy-local.sh [tag]` builds the app image as `paylink-app:<tag>` (default: the current commit), starts it next to PostgreSQL and the mock billers, and waits up to 90 s for `GET /api/v1/health`. If the new version never becomes healthy, the script starts the previously running image again, checks it, writes the outcome to `deployments.log` and exits with an error.

On every push to `main`, the CI `deploy` job deploys the previous commit as a baseline, deploys the new commit with the health check, then runs a rollback drill: it deploys a build whose health check is pointed at a missing URL and asserts that the previous version is running and healthy afterwards.

## Documentation

- Requirements: [`docs/requirements.md`](docs/requirements.md); prompt log: [`docs/prompt-log.md`](docs/prompt-log.md)
- Design (Phase 1 diagrams): [`docs/design/`](docs/design/)
- Architecture: [design patterns and folder mapping](docs/architecture/design-patterns.md), [quality analysis](docs/architecture/quality-analysis.md), [NFR results](docs/architecture/nfr-measurements.md), [ElectroCo v2 change](docs/architecture/electroco-v2-change.md)
- Decisions: [`docs/adr/`](docs/adr/)
- Deployment comparison: [`docs/deployment/deployment-comparison.md`](docs/deployment/deployment-comparison.md)
- API: Swagger UI at http://localhost:3000/api/v1/docs (37 endpoints)
