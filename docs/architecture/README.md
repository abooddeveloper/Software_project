# PayLink architecture documentation

Final-phase architecture documents. Requirements are in [`../requirements.md`](../requirements.md); module contracts are in [`../design/contracts/`](../design/contracts/README.md) and [`../integration/README.md`](../integration/README.md).

## Architecture

- [Design patterns](./design-patterns.md): Strategy (fees), State (payments), Adapter (billers), Chain of Responsibility (fraud), Observer (notifications/events), with diagrams and a folder mapping table.
- [Quality attribute analysis](./quality-analysis.md): performance, availability and modifiability on one page.
- [NFR measurements](./nfr-measurements.md): NFR-01 to NFR-09, how each is measured, and current results.
- [ElectroCo v2 change request](./electroco-v2-change.md): expected changed files and how NFR-04 is verified with `git diff --stat`.

## Architecture decision records

| ADR                                                                  | Title                                                                             |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| [0001](../adr/0001-modular-monolith-nestjs.md)                       | Modular monolith on NestJS 11 (replacing the Phase 1 Express 5 + node:test stack) |
| [0002](../adr/0002-double-entry-ledger-in-postgres.md)               | Double-entry ledger in PostgreSQL with balances derived from entries              |
| [0003](../adr/0003-adapter-per-biller-with-normalized-gateway.md)    | One adapter per biller behind a normalised BillerGateway                          |
| [0004](../adr/0004-event-driven-notifications-and-reconciliation.md) | Event-driven notifications and reconciliation                                     |
| [0005](../adr/0005-business-rules-in-database.md)                    | Business rules stored in the database and editable at runtime                     |

## Deployment

- [Deployment comparison](../deployment/deployment-comparison.md): local docker compose vs AWS ECS Fargate + RDS vs Azure Container Apps + Azure Database for PostgreSQL, with a recommendation.
