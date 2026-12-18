# ElectroCo API v2 change request: changed-files evidence (NFR-04)

Change request (Phase 2, requirements section 7): ElectroCo v2 renames fields, sends and expects
amounts in **piasters** (integer, 1 EGP = 100 piasters) and requires **request signing**
(`x-electroco-timestamp` plus `x-electroco-signature` = hex HMAC-SHA256 of
`${timestamp}.${rawBody}` with a shared secret; the body is empty for GET requests).

Output of `git diff --stat origin/feature/biller-integration...HEAD`, taken before this
evidence file was added (this file is the only other change in the pull request):

```text
 .env.example                                       |   2 +
 docker-compose.yaml                                |   2 +
 mock-billers/electroco/server.js                   |  89 ++++++++-----
 .../adapters/electroco.adapter.spec.ts             | 148 ++++++++++++++++++---
 .../infrastructure/adapters/electroco.adapter.ts   | 100 ++++++++++----
 src/shared/config/environment.validation.ts        |   1 +
 6 files changed, 264 insertions(+), 78 deletions(-)
```

## What changed

| File                                                                                 | Area                   | Change                                                                                                                                                                         |
| ------------------------------------------------------------------------------------ | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/modules/biller-integration/infrastructure/adapters/electroco.adapter.ts`        | ElectroCo adapter      | Calls `/v2` endpoints, converts EGP strings to and from integer piasters with `decimal.js`, signs every request, maps v2 fields to the unchanged `BillerGateway` result shapes |
| `src/modules/biller-integration/infrastructure/adapters/electroco.adapter.spec.ts`   | ElectroCo adapter spec | v2 field names, piaster conversion, signature checks                                                                                                                           |
| `mock-billers/electroco/server.js`                                                   | ElectroCo mock biller  | Serves the v2 API and answers 401 to unsigned or wrongly signed requests; same test data (meter 12345 = 35000 piasters)                                                        |
| `.env.example`, `src/shared/config/environment.validation.ts`, `docker-compose.yaml` | Configuration          | New `ELECTROCO_SIGNING_SECRET` (optional, development default), passed to both the app and the ElectroCo container                                                             |

## Result against NFR-04

- Only the ElectroCo adapter, its spec, its mock biller and configuration changed.
- **0** changed files in other modules: Payment Processing, the gateway contract
  `src/shared/interfaces/biller-gateway.interface.ts`, the gateway service, the refusal-code
  table and the other adapters (AquaCo, TopUpNet) are untouched.
- **0** existing tests changed outside the ElectroCo adapter spec, which is the spec for the
  changed unit and was rewritten test-first. All 32 Jest suites (280 tests) and the legacy
  `node:test` suite pass.

Note: the adapter reads v2 answer fields (`state`, `confirmationId`, `rejectCode`) and still
accepts the v1 names as a fallback. That keeps an existing gateway isolation test
(`biller-gateway.service.spec.ts`, NFR-03), which stubs an ElectroCo answer in the v1 shape,
passing without modification.
