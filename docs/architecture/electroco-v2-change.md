# Change request: ElectroCo API v2

This is the Phase 2 change request from the brief (`docs/requirements.md` section 7): ElectroCo releases v2 of its API. It is our test of NFR-04 (modifiability): **only the ElectroCo adapter, its tests, its mock and configuration may change.**

## What ElectroCo v2 changes

| Area                 | v1 (current)                              | v2                                                                                                               |
| -------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Field names          | e.g. `meterNumber`, `amount`, `reference` | Renamed fields (the mapping table lives in the adapter, for example `meter_no`, `amount_piasters`, `client_ref`) |
| Amount unit          | EGP decimal string (`"350.00"`)           | Integer **piasters** (`35000`)                                                                                   |
| Request signing      | None                                      | Every request carries a signature header (HMAC over the body and a timestamp) with a shared secret               |
| Error / status codes | v1 codes                                  | Possibly renamed; mapped to our `REFUSED` codes in the adapter                                                   |

## Design: what changes and what does not

- `BillerGateway` and its normalised results (`CONFIRMED`, `REFUSED`, `ACCEPTED`, `NO_ANSWER`) **do not change**. Payments, Fees, Fraud, Wallet, Ledger, Notifications and Reconciliation keep receiving EGP decimal strings.
- The ElectroCo adapter:
  - maps our `BillerPaymentRequest` / `BillInquiryRequest` to the v2 field names;
  - converts EGP to piasters on the way out and piasters to EGP on the way in using `decimal.js` (`amount × 100`, must be an integer; `piasters / 100` formatted with 2 decimals). No `number` arithmetic on money (NFR-07);
  - signs each request with HMAC-SHA256 using `ELECTROCO_SIGNING_SECRET` from the environment;
  - maps v2 error codes to our refusal codes.
- The ElectroCo mock is upgraded to v2 (validates the signature, uses piasters and the new field names) and keeps its failure-mode switch.
- New configuration: `ELECTROCO_API_VERSION` (if we keep v1 support during cut-over), `ELECTROCO_SIGNING_SECRET`, possibly a new `ELECTROCO_BASE_URL`; added to `.env.example`, `docker-compose.yaml` and environment validation.

## Expected changed files

| File                                                                                                                                     | Change                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `src/modules/biller-integration/infrastructure/adapters/electroco.adapter.ts`                                                            | Field mapping, piaster conversion, signing, error mapping                                                         |
| `src/modules/biller-integration/infrastructure/adapters/electroco*.ts` (e.g. `electroco.mapper.ts`, `electroco.signer.ts`, if split out) | Helpers for the above                                                                                             |
| `src/modules/biller-integration/infrastructure/adapters/electroco.adapter.spec.ts`                                                       | New tests: piaster round-trip (`350.00` ↔ `35000`, `0.01` ↔ `1`), signature header, renamed fields, error mapping |
| `mock-billers/electroco/**`                                                                                                              | Mock speaks v2                                                                                                    |
| `.env.example`, `docker-compose.yaml` (electroco service env), environment validation in config                                          | New secret / version settings                                                                                     |

Anything outside this list in the diff is a design defect we must explain in the report.

## How NFR-04 is verified

1. Do the change on its own branch from the commit before it, e.g. `feature/electroco-v2`.
2. Run:

   ```bash
   git diff --stat <base-commit>..feature/electroco-v2
   git diff --name-only <base-commit>..feature/electroco-v2 \
     | grep -v -E '^(src/modules/biller-integration/infrastructure/adapters/electroco|mock-billers/electroco/|\.env\.example$|docker-compose\.yaml$|src/shared/config/)' \
     || echo "OK: no files outside the allowed set"
   ```

3. Pass criteria (NFR-04): **0** changed files in other modules, **0** existing tests in other modules changed, the full suite (`npm test`) passes, and the docker compose smoke test is green.
4. Paste the output in the table below and in the final report.

## Measured diff

Measured on PR #11 (`feature/electroco-v2`, base `feature/biller-integration`); full output in [electroco-v2-diff.md](electroco-v2-diff.md).

| Item                                               | Value                                       |
| -------------------------------------------------- | ------------------------------------------- |
| Change PR                                          | #11                                         |
| Files changed (total)                              | 6                                           |
| Files changed outside allowed set                  | 0                                           |
| Existing tests modified outside the ElectroCo spec | 0                                           |
| Lines added / removed                              | 264 / 78                                    |
| Test suite                                         | 280 Jest tests + legacy `node:test` passing |
