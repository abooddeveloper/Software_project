# PayLink backend

PayLink is a NestJS modular monolith with TypeScript, PostgreSQL, and Prisma. Feature modules own their application logic and persistence; other modules integrate through exported providers and shared contracts.

## Run the backend

Requirements: Node.js 24, npm, and PostgreSQL 16 (or Docker Compose).

1. Install dependencies with `npm ci`.
2. Copy `.env.example` to `.env` and set `DATABASE_URL` for your local PostgreSQL instance. Set a unique `JWT_ACCESS_SECRET` (at least 32 characters); production startup requires an explicit secret.
3. Apply the initial database migration with `npx prisma migrate deploy`.
4. Generate Prisma Client with `npm run prisma:generate`.
5. Optionally set `DEV_SEED_PASSWORD` and run `npm run db:seed` for development users and ledger accounts.
6. Start the API with `npm start`.
7. Check `GET http://localhost:3000/api/v1/health` and open `http://localhost:3000/api/v1/docs` for Swagger.

The existing Compose configuration provides PostgreSQL and passes `DATABASE_URL` to the app container. Compose points to the existing lowercase `dockerfile`, which now copies the Prisma config before building. The GitHub workflow is unchanged; its `docker build .` command still relies on the conventional uppercase `Dockerfile` name on case-sensitive Linux runners.

To run the app and PostgreSQL together, copy `.env.example` to `.env`, replace the JWT secret with a unique value, then use `docker compose up --build` from the repository root. Compose requires `JWT_ACCESS_SECRET` and passes it to the production-configured API container.

## Project commands

- `npm run build` — generate Prisma Client and compile TypeScript.
- `npm run lint` — lint TypeScript sources.
- `npm run format:check` — check formatting.
- `npm test` — run Jest tests and the preserved `node:test` suite.
- Set `LEDGER_TEST_DATABASE_URL` to a PostgreSQL test database and run `npm run test:jest` to execute the Ledger PostgreSQL integration suite. It creates a unique temporary schema, applies migrations there, and drops only that schema afterward. The PostgreSQL suite is skipped when this variable is unset.
- Set `WALLET_TEST_DATABASE_URL` to a PostgreSQL test database and run `npm run test:jest` to execute the Wallet PostgreSQL integration suite. It creates a unique temporary schema, applies migrations there, and drops only that schema afterward. The suite is skipped when this variable is unset.
- `npm run prisma:generate` — generate Prisma Client from `prisma/schema.prisma`.
- `npm run db:seed` — seed local accounts and system ledger accounts (requires `DEV_SEED_PASSWORD`).

The schema covers Accounts, Wallet, Ledger, top-ups, holds, refunds, and audit storage. Payment and biller records remain owned by their respective modules; only opaque payment references are stored here. See [the data dictionary](docs/design/data-dictionary.md) and [focused ER diagram](docs/design/accounts-wallet-ledger-er.puml).

## Authentication and Accounts

- `POST /api/v1/auth/register` accepts `{ name, email, password }`, creates a CUSTOMER with BASIC verification, and atomically provisions its wallet and available/held ledger accounts.
- `POST /api/v1/auth/login` accepts `{ email, password }` and returns a bearer JWT. Password hashes are never part of API responses.
- `GET /api/v1/accounts/me` returns the authenticated account profile.
- `PATCH /api/v1/accounts/:userId/status` accepts `{ status: "ACTIVE" | "BLOCKED", reason }` and is restricted to ADMIN or SUPPORT. Support can manage customer and agent accounts; administrators can manage other accounts. Self status changes are forbidden and every change is audited.

Registration/login email is normalized to lowercase. Existing phone-based rows are preserved by a forward migration; phone remains nullable for existing and new email registrations. Blocked accounts can authenticate and inspect account status, but wallet/payment controllers must apply `JwtAuthGuard` followed by `ActiveAccountGuard` to prohibit financial operations. API error responses use the shared `code`, `message`, `statusCode`, `details`, `timestamp`, and `path` envelope.

## Wallet

- `GET /api/v1/wallet` returns available, held, and total balances as decimal strings in EGP. Values are derived from posted ledger entries.
- `GET /api/v1/wallet/transactions` supports `limit`, `cursor`, `sort` (`asc` or `desc`), `type`, `from`, and `to` query parameters.
- `POST /api/v1/wallet/topups` accepts a method-discriminated request with a positive two-decimal amount and an `idempotencyKey`. `SIMULATED_CARD` requires `cardToken`; `AGENT_CASH` requires `customerUserId` and an authenticated AGENT. The card flow is simulated and does not contact a payment gateway.

Wallet top-up records, the ledger posting, and audit information are committed atomically. The wallet event is published only after commit. Available balances are never changed directly by Wallet; `LedgerService` owns all financial postings.

## Architecture

Feature modules are under `src/modules/` (`auth`, `accounts`, `wallet`, `ledger`) and use presentation, application, domain, and infrastructure layers. Cross-cutting Nest infrastructure is under `src/shared/`. Shared integration contracts and ownership diagrams are in [`docs/design/contracts/`](docs/design/contracts/README.md).
