# ADR 0005: Business rules stored in the database and editable at runtime

- **Status:** Accepted
- **Date:** 2026-12-18
- **Deciders:** PayLink team

## Context

Section 3.3 of the requirements says business rules live "in configuration, not in code": fee rules per category, promotions, daily limits per verification level, single-payment min/max, agent commission rate, velocity limits, timeouts and retry delays. US-22 requires admins to change fees and limits without redeploying, with validation (no negative fee, min ≤ max) and an audit record with old and new values. A payment already in progress keeps the fee it was quoted (US-22 AC2).

## Decision

1. Store runtime-editable rules in PostgreSQL tables (migration `20261218000100_biller_catalog_fees`):
   - `fee_rules`: one row per `BillerCategory`, the rule as JSONB (`FIXED`, `PERCENTAGE` with minimum, `TIERED`), consumed by `createFeeStrategy` (Strategy, see design patterns).
   - `promotions`: zero-fee window per biller, inclusive dates in Africa/Cairo time, at most one active per biller (Q-08).
   - `business_settings`: key/value pairs (daily limits, min/max amount, commission rate, velocity count/window/block duration).
   - `biller_services`: per-service `min_amount`, `max_amount` (`NUMERIC(14,2)`) and `input_fields` (JSONB).
2. Admin endpoints validate every change (`validateFeeRule`, range checks) and write an `audit_logs` row with before/after values in the **same transaction** as the update.
3. Payments snapshot the quoted fee and total on the payment row at creation; later rule changes do not affect it.
4. Infrastructure settings that are not business rules (biller URLs, HMAC secrets, JWT secret, timeouts per environment) stay in environment variables validated at startup (`src/shared/config/environment.validation.ts`).
5. Seed data provides the default values from section 3.3 so a fresh `docker compose up` works.

## Consequences

Positive:

- Fee, limit and promotion changes are a data change, audited, without a release (US-22).
- Code contains no business numbers; tests pass rules in explicitly.
- Rule kinds are typed and validated, so a bad admin edit is rejected before it reaches payments.

Negative:

- Every quote reads rules from the DB. Acceptable at our load; a short in-memory cache with invalidation on update is the next step if it shows up in the load test.
- Adding a **new kind** of fee rule still needs code (a new strategy class).
- JSONB rules need careful validation since the database cannot type-check their content.

## Alternatives considered

- **Environment variables / config files.** Simple, but changing a value needs a restart or redeploy and has no audit trail. Rejected for business rules; kept for infrastructure settings.
- **Hard-coded constants.** Rejected by section 3.3 and US-22.
- **A rules engine (e.g. a DSL or decision tables).** Far more power than three fee kinds and a few limits need.
