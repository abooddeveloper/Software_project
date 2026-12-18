# ADR 0003: One adapter per biller behind a normalised BillerGateway

- **Status:** Accepted
- **Date:** 2026-12-18
- **Deciders:** PayLink team

## Context

Billers use different protocols: ElectroCo is REST JSON, AquaCo is SOAP-style XML with its own field names and error codes (2 to 4 s per call), TopUpNet is REST JSON but answers "accepted" and calls back later. Billers time out and go down (HC-2, NFR-03), send duplicate callbacks (HC-6), and change their APIs (ElectroCo v2 in Phase 2). NFR-04 / US-19 require that adding or changing a biller touches only the Biller Integration module and configuration.

## Decision

1. Payment Processing depends only on `BillerGateway` (`src/shared/interfaces/biller-gateway.interface.ts`), injected via `BILLER_GATEWAY`. Results are normalised: `CONFIRMED`, `REFUSED` (with our refusal code), `ACCEPTED` (async) and `NO_ANSWER` (timeout/outage). Status queries add `NOT_FOUND`.
2. `src/modules/biller-integration/` has **one adapter per biller** (`ElectroCoAdapter`, `AquaCoAdapter`, `TopUpNetAdapter`) and a **registry keyed by biller code**. Adapters do request mapping, response parsing and error-code mapping only.
3. The gateway wraps every call in a per-biller **timeout** (10 s by default, from configuration). A timeout, connection error or 5xx becomes `NO_ANSWER`; Payments then moves the payment to `UNKNOWN` and keeps the money held.
4. TopUpNet callbacks arrive at a Biller Integration controller, are **HMAC-verified** with a shared secret from the environment (Q-15), **de-duplicated** by (biller, payment reference, outcome), and published on `BILLER_CALLBACK_STREAM` as a `BillerCallbackEvent`. Payments subscribes; a duplicate is logged and answered with HTTP 200.
5. Biller URLs, secrets and timeouts come from environment/config. Each mock biller lives in `mock-billers/<name>/` with its own Dockerfile and docker compose service and a failure-mode switch (normal, refuse, slow, down).

## Consequences

Positive:

- A new biller = one adapter + its spec + registry entry + config + a mock (NFR-04). ElectroCo v2 = a change to the ElectroCo adapter only.
- One biller's outage only produces `NO_ANSWER` for that biller; other adapters are unaffected (NFR-03).
- Payment Processing tests use a fake `BillerGateway`, so they do not need HTTP mocks.

Negative:

- The normalised result set is the lowest common denominator; biller-specific details are kept only in logs/raw payload fields.
- Timeouts are per call; there is no circuit breaker yet, so a down biller still costs up to 10 s per request before `NO_ANSWER` (listed as a follow-up in the quality analysis).
- Callback de-duplication needs its own table and unique key.

## Alternatives considered

- **Biller-specific code inside Payment Processing.** Fastest to write for one biller, but every protocol change touches the payment state machine. Rejected (breaks NFR-04).
- **A generic, configuration-driven HTTP connector** (mappings in JSON). Attractive for many similar REST billers, but cannot express XML parsing, signing, and async callbacks cleanly. Rejected for now; could live inside one adapter later.
- **Separate integration microservice.** Good isolation, but adds network hops and deployment work. Rejected for the same reasons as ADR 0001.
