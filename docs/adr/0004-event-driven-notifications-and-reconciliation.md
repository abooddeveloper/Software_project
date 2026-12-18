# ADR 0004: Event-driven notifications and reconciliation

- **Status:** Accepted
- **Date:** 2026-12-18
- **Deciders:** PayLink team

## Context

Payment state changes must trigger SMS and push messages (US-26), but an SMS provider outage must not affect payments (HC-5, US-27 AC1), and failed SMS must be retried 3 times then marked `UNDELIVERED` (US-27). Payments that end in `UNKNOWN` must be re-queried at +1, +5 and +15 minutes (Q-10) and finally settled from the biller's daily settlement CSV (US-30, Q-13). Payments should not depend on Notifications or Reconciliation.

## Decision

1. Payment Processing publishes `PaymentStatusChanged` (`src/shared/interfaces/payment-events.interface.ts`) on `PAYMENT_EVENT_STREAM` **after the database transaction commits**. Wallet publishes its events on `WALLET_EVENT_STREAM` the same way (already implemented in `wallet-event-bus.service.ts`).
2. **Notifications** subscribes to payment and wallet events (Observer). It stores a notification row, renders text from a DB template, sends via mock SMS/push providers, retries up to 3 times, and marks the row `DELIVERED` or `UNDELIVERED` with the last error. Consumers de-duplicate by `eventId`.
3. **UNKNOWN re-query** is owned by Payments: a scheduled job finds `UNKNOWN` payments due at +1/+5/+15 minutes and calls `BILLER_GATEWAY.queryStatus`. After the third inconclusive answer the payment stays `UNKNOWN` and held.
4. **Reconciliation** reads a settlement CSV per biller and day, compares it with `PAYMENT_RECONCILIATION_PORT.listPaymentsForBillerDay`, settles `UNKNOWN` payments via `confirmFromSettlement` / `failFromSettlement`, and records every difference (missing at biller, missing at PayLink, amount mismatch, listed-but-Failed) in a report for support. It never takes money back automatically (Q-16).
5. The event streams are in-process (Nest providers) for now. The contract (`subscribe(listener)`) lets us swap in a durable broker later without changing publishers.

## Consequences

Positive:

- Payments has no dependency on Notifications or Reconciliation; an SMS outage cannot fail a payment.
- New consumers (for example admin daily totals) subscribe without editing Payments.
- `UNKNOWN` is always resolved by a definite answer (re-query, callback or settlement file), never by guessing.

Negative:

- In-process events are lost if the process crashes between commit and delivery. Mitigation: notification rows are written in the listener, and a missing receipt does not affect money. A transactional outbox table is the planned upgrade (listed in the quality analysis).
- Eventual consistency: a customer may see `PROCESSING` before the SMS arrives.
- Scheduled jobs run inside the app; with several replicas they need a DB lock (`SELECT ... FOR UPDATE SKIP LOCKED`) so a payment is re-queried once.

## Alternatives considered

- **Direct calls** (`PaymentsService` calls `NotificationsService.send`). Simple, but couples Payments to providers and their latency. Rejected.
- **External broker now (RabbitMQ/Kafka/Redis Streams).** Durable and scalable, but one more container to run, secure and test for every teammate. Deferred until we run more than one replica in production.
- **Reconciliation editing payment tables directly.** Rejected; it must go through `PAYMENT_RECONCILIATION_PORT` so the State machine stays the only way to change a payment.
