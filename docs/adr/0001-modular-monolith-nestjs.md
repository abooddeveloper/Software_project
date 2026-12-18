# ADR 0001: Modular monolith on NestJS 11 (replacing the Phase 1 Express 5 + node:test stack)

- **Status:** Accepted
- **Date:** 2026-12-18
- **Deciders:** PayLink team

## Context

In Phase 1 we declared the stack in `docs/requirements.md` section 3.1: TypeScript on Node.js 24, **Express 5**, PostgreSQL 16, and **`node:test`** for tests. The Phase 1 skeleton (`src/app.ts`, `tests/app.test.js`) was a plain Express app with a `/health` route and one `node:test` test.

When we started Phase 2 the real work was eight modules (Accounts, Wallet, Ledger, Biller Catalog, Payments, Biller Integration, Fees, Fraud, Notifications, Reconciliation) built in parallel by different team members. Plain Express gave us nothing to enforce module boundaries: every module would have needed hand-written wiring for dependency injection, guards, validation, error envelopes and OpenAPI. We also needed module-level test doubles (fake `WalletService`, fake `BillerGateway`) and coverage reports, which `node:test` supports only partly.

We still need one deployable unit: the team is small, there is one PostgreSQL database, and money operations (hold + ledger + audit) must be in one transaction, which is far simpler inside one process.

Section 3.1 said the stack was "fixed afterwards", so this is a deliberate, documented deviation, not a silent one.

## Decision

1. Build PayLink as a **modular monolith**: one NestJS application, one Docker image, one PostgreSQL database, with feature modules under `src/modules/<name>/` split into `presentation`, `application`, `domain` and `infrastructure` layers.
2. Use **NestJS 11** on top of **Express 5** (`@nestjs/platform-express`). Express is still the HTTP layer; Nest adds modules, DI, guards, pipes and Swagger.
3. Modules talk only through exported providers bound to tokens in `src/shared/interfaces/` (`WALLET_SERVICE`, `BILLER_GATEWAY`, `FRAUD_CHECK`, `PAYMENT_EVENT_STREAM`, ...). No module reads another module's Prisma models (see `docs/integration/README.md`).
4. Use **Jest** (`ts-jest`) for unit and integration tests and coverage. The Phase 1 **`node:test` suite is kept** (`npm run test:legacy`, run by `npm test` and in CI) so the Phase 1 deliverable still runs.
5. Use **Prisma 6** for schema, migrations and the client; raw SQL only where needed (row locks, ledger triggers, window queries).
6. Keep the Phase 1 authentication decision (**Q-28**): login is **phone number + password**, returning a JWT that carries the role and expires (`JWT_ACCESS_TTL`). Passwords are hashed with argon2id. Email is optional profile data, not a login identifier.

## Consequences

Positive:

- Module boundaries are visible in code (`@Module` imports/exports) and checked in review; parallel branches rarely conflict.
- Guards (`JwtAuthGuard`, `ActiveAccountGuard`, `RolesGuard`), validation pipes, one error envelope (`ApiExceptionFilter`) and Swagger come almost for free.
- Jest gives us mocks, coverage (`npm run test:coverage`) and a single command for CI.
- One process means one transaction for money + audit and no network calls between our own modules.

Negative:

- The documented Phase 1 stack changed; this ADR and the README are the record of why.
- Two test runners in the repo (Jest and the legacy `node:test`).
- NestJS has a learning curve (decorators, DI scopes, ESM + `reflect-metadata`).
- A monolith scales as one unit; a hot module (Payments) cannot be scaled alone. This is acceptable at our target of 100 payments/s (see `docs/architecture/quality-analysis.md`).

## Alternatives considered

- **Keep plain Express 5 + node:test.** Matches Phase 1 exactly, but we would hand-build DI, guards and validation for every module and still have weak boundaries. Rejected for cost and risk with parallel development.
- **Microservices (one service per module).** Real isolation and independent scaling, but distributed transactions between Payments, Wallet and Ledger (sagas, outbox relays, network failures) are far beyond what a student team can do safely in the time we have. Rejected.
- **Fastify adapter for Nest.** Slightly faster, but Express is what the team knows and what Phase 1 used. Rejected; can be swapped later behind Nest.
- **Email login.** Rejected; Q-28 fixed phone + password and the brief's users are identified by mobile number.
