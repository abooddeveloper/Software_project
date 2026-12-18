# Non-functional requirements: measured results

Date of measurement: 2026-12-18. Requirements: `docs/requirements.md` section 5.

## Machine and setup

- Container with **2 vCPU**, Node 22, PostgreSQL 16 on `127.0.0.1:5432`, **no Docker daemon** (so not the
  `docker compose` stack the NFRs name; the app and mocks ran as plain Node processes on the same box).
- App: `npm run build`, `npx prisma migrate deploy`, `DEV_SEED_PASSWORD=... npm run db:seed`, then
  `NODE_ENV=production node dist/server.js` on its own database (`nfr_app`). Default Prisma connection pool
  (no `connection_limit` in `DATABASE_URL`, so 2 x vCPU + 1 = 5 connections).
- Mock billers `mock-billers/{electroco,aquaco,topupnet}/server.js` on ports 4101/4102/4103 (ElectroCo in
  `normal` mode for the load test).
- **The load generator, the app, PostgreSQL and the mocks all share the same 2 vCPUs**, so throughput
  numbers are a lower bound for a real deployment.
- Fraud limits were raised **in the test database only** so the load test measures the payment pipeline
  and not the velocity/daily-limit rules:

  ```sql
  UPDATE business_settings SET value = '1000000'      WHERE key = 'VELOCITY_MAX_PAYMENTS';
  UPDATE business_settings SET value = '100000000.00' WHERE key IN ('DAILY_LIMIT_BASIC', 'DAILY_LIMIT_VERIFIED');
  ```

  Payments are also spread over 300 registered customers (phones `01095xxxxxx`), each topped up with
  2 x 5000 EGP via `SIMULATED_CARD`.

## Summary

| ID     | Target                                                              | Measured                                                                                                                                                                                                                                                                                                   | Met?                    | How measured                                                                                                       |
| ------ | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------ |
| NFR-01 | 0 double charges, 0 negative balances                               | 0 negative available balances (min 0.00 over 323 wallet accounts); 0 payment references with >1 hold; 0 with >1 capture; 0 duplicate (payer, idempotency key) payments; 0 duplicate ledger idempotency keys; 0 of 9 272 ledger transactions with debit != credit                                           | Yes (for these checks)  | `npm run nfr:checks` (`scripts/nfr/checks.sql`) after all load runs                                                |
| NFR-02 | 100 payments/s for 60 s, < 1% errors, p95 <= 1 s                    | **Not met on this box.** At 15/s for 60 s: 900/900 completed, 0% errors, p50 116 ms, p95 183 ms, p99 256 ms. At 20/s: 0% errors but only 14.6/s completed, p95 29.7 s (queueing). At 100/s: 20.6/s completed, 5.3% errors (500), p95 46.5 s, 3 917 of 6 000 requests not sent (client in-flight cap 1 000) | No                      | `npm run load:payments` (`scripts/load/payments-load.mjs`) with `RATE`/`DURATION`/`USERS`                          |
| NFR-03 | >= 99% of ElectroCo payments complete within 2 s while AquaCo fails | AquaCo `down`: 300/300 = **100%** (p95 120 ms). AquaCo `slow`: 300/300 = **100%** (p95 116 ms)                                                                                                                                                                                                             | Yes                     | `npm run nfr:resilience` (`scripts/load/resilience.mjs`), 10 ElectroCo + 5 AquaCo payments/s, 30 s per mode        |
| NFR-04 | New biller touches only biller-integration + config                 | Not measured in this change                                                                                                                                                                                                                                                                                | n/a                     | Needs the `git diff --stat` of the new-biller and ElectroCo v2 pull requests                                       |
| NFR-05 | Ledger entries without audit record = 0                             | **0** of 9 272 ledger transactions lack a `LEDGER_TRANSACTION_POSTED` audit row                                                                                                                                                                                                                            | Yes                     | `npm run nfr:checks`                                                                                               |
| NFR-06 | >= 70% line coverage on domain logic, CI fails below                | **82.79% lines** (1 376/1 662); statements 82.06%, branches 70.07%, functions 82.45%; 263 Jest tests in 32 suites + legacy test passed                                                                                                                                                                     | Yes                     | `npm run test:coverage` (command below); `coverageThreshold: { global: { lines: 70 } }` added to `jest.config.cjs` |
| NFR-07 | No floating point for money                                         | Schema only: 0 `Float`/`Double` columns, 12 `Decimal(14, 2)` columns. Code not reviewed in this change                                                                                                                                                                                                     | Partly checked          | `grep` on `prisma/schema.prisma`                                                                                   |
| NFR-08 | Salted password hashes, no secrets, 401/403                         | 400/400 users in the test DB have an `$argon2` hash. 401/403 and secret scanning not measured here                                                                                                                                                                                                         | Partly checked          | SQL on `users.password_hash`                                                                                       |
| NFR-09 | Health 200 within 60 s                                              | `node dist/server.js` to first 200 on `/api/v1/health` (migrations applied): **864 / 647 / 752 ms** (3 runs). `prisma migrate deploy` on an empty DB (8 migrations): **1 266 / 1 366 / 1 225 ms**. `docker compose up` itself not measured (no Docker)                                                     | Yes for the app process | `npm run nfr:startup` (`scripts/nfr/startup-time.mjs`); `time npx prisma migrate deploy`                           |

## NFR-02 details

Capacity on this box is about **15 payments/s** with good latency; at 20/s requests queue up. At 100/s the
app returns HTTP 500 with Prisma `Transaction API error: Unable to start a transaction in the given time`
(110 times): with the default pool of 5 connections the interactive transactions wait longer than Prisma's
default 2 s `maxWait`. Raising `connection_limit` / `pool_timeout`, more CPUs, and running the load generator
on another machine are the obvious next steps; none were tried here.

**Finding from the overloaded run (100/s).** The 500s left 100 payments in non-terminal states: 20
`INITIATED` with an open hold, 16 `INITIATED` without a hold, 7 `FUNDS_HELD` with an open hold, 38
`SENT_TO_BILLER` with an open hold, and **19 `SENT_TO_BILLER` whose hold is already `CAPTURED`** (65 holds
in total stay `OPEN`, so their funds are locked). None of these breaks NFR-01 (no negative balance, no double
charge), but a transaction-start failure in the middle of the flow leaves a payment that is not moved to a
terminal state. All 100 rows were created between 20:08:58 and 20:09:56 UTC, i.e. only during the 100/s run;
the 15/s and 20/s runs left none.

**Fixed after this measurement (PR `fix/payment-recovery`).** The payment pipeline is now resumable: an
interrupted request returns the payment's last committed state instead of a bare 500, and the scheduler
resumes payments that have not moved for 2 minutes (INITIATED re-runs the fraud checks then holds idempotently,
FUNDS_HELD is sent to the biller, SENT_TO_BILLER without a callback deadline becomes UNKNOWN and is re-queried,
so a hold that was already captured completes on the next re-query). Covered by the PostgreSQL test
"resumes a payment interrupted after the hold instead of leaving it stuck". The 100/s run was not repeated.

Raw output, 15/s for 60 s:

```json
{
  "requests": 900,
  "errors": 0,
  "errorRatePct": 0,
  "p50Ms": 116,
  "p95Ms": 183,
  "p99Ms": 256,
  "maxMs": 307,
  "byStatus": { "201:COMPLETED": 900 },
  "targetRate": 15,
  "durationSec": 60,
  "planned": 900,
  "droppedByClientCap": 0,
  "sendWindowSec": 59.93,
  "wallSec": 60.01,
  "achievedThroughputPerSec": 15
}
```

20/s for 60 s:

```json
{
  "requests": 1200,
  "errors": 0,
  "errorRatePct": 0,
  "p50Ms": 19894,
  "p95Ms": 29736,
  "p99Ms": 29956,
  "maxMs": 30061,
  "byStatus": { "201:COMPLETED": 1200 },
  "targetRate": 20,
  "durationSec": 60,
  "planned": 1200,
  "droppedByClientCap": 0,
  "sendWindowSec": 59.95,
  "wallSec": 82.03,
  "achievedThroughputPerSec": 14.6
}
```

100/s for 60 s:

```json
{
  "requests": 2083,
  "errors": 110,
  "errorRatePct": 5.281,
  "p50Ms": 42229,
  "p95Ms": 46460,
  "p99Ms": 46765,
  "maxMs": 46881,
  "byStatus": { "201:COMPLETED": 1973, "500:INTERNAL_SERVER_ERROR": 110 },
  "targetRate": 100,
  "durationSec": 60,
  "planned": 6000,
  "droppedByClientCap": 3917,
  "sendWindowSec": 59.99,
  "wallSec": 95.81,
  "achievedThroughputPerSec": 20.6
}
```

An earlier 100/s attempt returned `503 BILLER_UNAVAILABLE` for all 6 000 requests because the ElectroCo mock
process had been stopped by another process on the shared machine; it was discarded, the mock restarted, the
app restarted, and the run repeated (the numbers above). The scripts now check the mocks' `/health` where
they depend on them.

The latency reported is the full HTTP round trip of `POST /api/v1/payments`, **including** the ElectroCo
mock's own delay; the NFR excludes the biller's delay, so the figures are conservative.

## NFR-03 details

AquaCo was set to `down` (HTTP 503 SOAP fault) and then `slow` (15 s delay, longer than the 10 s
`BILLER_TIMEOUT_SECONDS`) through `POST /__admin/mode`, while AquaCo payments (5/s) and ElectroCo payments
(10/s) were sent at the same time; AquaCo was put back to `normal` at the end.

```text
down: ElectroCo 300 requests, 300 COMPLETED, completedWithin2sPct 100, p50 94 ms, p95 120 ms, max 137 ms
      AquaCo    150 requests, all 503 BILLER_UNAVAILABLE, p95 21 ms
slow: ElectroCo 300 requests, 300 COMPLETED, completedWithin2sPct 100, p50 93 ms, p95 116 ms, max 146 ms
      AquaCo    150 requests, all 503 BILLER_UNAVAILABLE, p50 10 013 ms (biller timeout)
```

## NFR-01 / NFR-05 raw output (`npm run nfr:checks`, after all runs)

```text
NFR-01a wallets with available balance < 0 ...        violations 0
NFR-01a minimum available balance over all wallets    wallet_accounts 323, min_available_balance 0
NFR-01b payment references with more than one hold    violations 0
NFR-01c ... more than one capture (charge)            violations 0
NFR-01d payments sharing one (payer, idempotency key) violations 0
NFR-01e ledger transactions per idempotency key > 1   violations 0
NFR-01f ledger transactions where debit <> credit     violations 0, ledger_transactions 9272
NFR-05 ledger transactions without audit row          violations 0, ledger_transactions 9272
payments: INITIATED 36, FUNDS_HELD 7, SENT_TO_BILLER 57, COMPLETED 4274
holds:    OPEN 65, CAPTURED 4293
```

## NFR-06 command and output

```sh
JWT_ACCESS_SECRET=ci-only-test-secret-not-for-production \
WALLET_TEST_DATABASE_URL=<db> LEDGER_TEST_DATABASE_URL=<db> npm run test:coverage
```

```text
Statements   : 82.06% ( 1473/1795 )
Branches     : 70.07% ( 794/1133 )
Functions    : 82.45% ( 296/359 )
Lines        : 82.79% ( 1376/1662 )
Test Suites: 32 passed, 32 total
Tests:       263 passed, 263 total
```

Coverage is collected from `src/modules/**/{application,domain}/**/*.ts`. Branch coverage (70.07%) is close
to 70%; the new threshold only applies to lines.

## How to reproduce

```sh
export DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/<test db>
npx prisma migrate deploy && DEV_SEED_PASSWORD=<pw> npm run db:seed
# raise fraud limits in the test DB (SQL above), start the mocks and the app, then:
BASE_URL=http://127.0.0.1:3000 RATE=15 DURATION=60 USERS=300 npm run load:payments
BASE_URL=http://127.0.0.1:3000 AQUACO_URL=http://127.0.0.1:4002 ELECTROCO_URL=http://127.0.0.1:4001 npm run nfr:resilience
npm run nfr:checks
npm run nfr:startup        # app must not be running on PORT (default 3199)
```

`TOPUPS=0` skips the wallet top-ups when the customers already exist and are funded.
