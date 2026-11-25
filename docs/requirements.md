# PayLink — Requirements Pack (Phase 1)

| | |
|---|---|
| Project | PayLink: bill-payment and wallet backend |
| Phase | 1: requirements, design, DevOps foundation |
| Version | 1.0 (draft for team review) |
| Date | 2026-11-25 |
| Repository tag | `phase-1` |

---

## 1. Problem summary

People in Egypt pay their monthly bills (electricity, water, mobile, internet) either by queueing at the utility office or through apps and small shops. PayLink lets them do it from a digital wallet, in the PayLink mobile app or through an agent (a shop with a PayLink terminal).

The hard part is not taking a payment. It is taking it **correctly**:

- PayLink holds customers' money. A customer must never be charged twice, never be charged for a bill the biller did not receive, and a wallet must never go negative.
- Each biller speaks a different protocol (REST JSON, SOAP-style XML, asynchronous callbacks, daily CSV batch files). Billers are slow, time out, refuse payments, and send duplicate callbacks.
- When PayLink does not know whether a biller received a payment, it must keep the money held and find out (retry, callback or the nightly settlement file) before it either completes the charge or returns the money.
- PayLink earns a service fee on each payment and pays agents a commission, and both must be exact to the piaster.
- Every money movement must be traceable: who did it, when and why.

We are building a backend that handles this. Billers can be added without changing the rest of the system, business rules (fees, limits) live in configuration and not in code, and the system keeps working on the busiest day of the month.

## 2. Stakeholders

| Stakeholder | Who they are | What they need from PayLink | How they use the system |
|---|---|---|---|
| Customer | A person with a PayLink wallet | Pay bills quickly; see exactly what they will pay before paying; never be charged twice; get their money back when a payment fails; get a receipt | PayLink mobile app over the REST API |
| Agent | A shop owner with a PayLink terminal | Pay bills for walk-in customers; earn and see their commission; have a wallet they can top up | Agent terminal over the REST API |
| Admin | PayLink operations staff | Add, edit and disable billers; change fees, limits and promotions without redeploying; see daily totals | Admin endpoints |
| Support employee | PayLink customer-support staff | Find any payment by reference and see its full history; block and unblock accounts; approve refunds; review reconciliation differences | Support endpoints |
| Billers (ElectroCo, AquaCo, TopUpNet, NetCo) | Utility companies that issue bills | Receive correct payments with a unique reference; get payments fast; have their settlement files matched | Biller APIs and files that PayLink calls or receives (mocked in this project) |
| PayLink management | Company owners | Trust, revenue from fees, low cost of adding new billers, ready for peak days | Reports, the admin dashboard (FR-28) |
| Regulator (Central Bank of Egypt) | Financial regulator | Customer money protected; a complete audit trail; limits per verification level enforced | Indirect: audit log and reports |
| SMS and push providers | External notification services | Well-formed messages | Called by the Notifications module (mocked) |
| Development team (us) | Engineering team | Clear, testable requirements; modular code that is easy to change | Repository, CI pipeline |
| Instructor and TAs | Graders | Requirements traceable to tests; a working, tagged repository | Read the repository at the `phase-1` and `final` tags |

## 3. Scope and technical decisions

### 3.1 Technology stack (declared for Phase 1, fixed afterwards)

| Concern | Choice |
|---|---|
| Language | TypeScript on Node.js 24 |
| Web framework | Express 5 |
| Database | PostgreSQL 16 (relational, ≥ 10 tables, migrations stored in the repository) |
| Money type | PostgreSQL `NUMERIC(14,2)` plus an exact decimal library in code. Never `number` or `float` for money. |
| Tests | `node:test` (unit and API integration); coverage reported in CI |
| API documentation | OpenAPI 3 |
| Authentication | Phone number + password; login returns a JWT that expires and carries the role (customer, agent, support, admin) |
| Packaging | Docker and docker compose: app, database, and one container per mock biller (ElectroCo, AquaCo, TopUpNet) |
| Client | A mobile app that calls the REST API (marks are for the backend) |
| CI/CD | GitHub Actions |

### 3.2 Modules

| Module | Responsibility |
|---|---|
| Accounts and Wallet | Customers, agents, verification levels, wallets, ledger entries, holds, top-ups, refunds |
| Biller Catalog | Billers, services, required input fields, min and max amounts, active or disabled |
| Payment Processing | Payment life cycle, idempotency, orchestration of the payment steps |
| Biller Integration | One adapter per biller that hides its protocol; timeout, retry and callback handling |
| Fees and Commissions | Fee calculation (fixed, percentage, tiered, promotion) and agent commission |
| Notifications | SMS and push with retry; message templates |
| Fraud Checks (extra) | Daily limit, velocity and blocked-account checks as a chain of rules |
| Reconciliation (extra) | Nightly comparison with settlement files and a difference report |

### 3.3 Business rules (stored in configuration, not in code)

| Rule | Value |
|---|---|
| Daily payment limit | 5,000 EGP (basic), 30,000 EGP (verified) |
| Single payment amount | min 5 EGP, max 10,000 EGP |
| Fee: electricity and water | fixed 2.50 EGP |
| Fee: mobile top-up | 1.5% of the amount, minimum 1.00 EGP |
| Fee: internet | 2.00 EGP if amount ≤ 200 EGP, 4.00 EGP if above |
| Promotion | Fee 0 for a chosen biller between configurable start and end dates (at most one active promotion per biller) |
| Agent commission | 40% of the service fee, credited when the payment completes |
| Velocity | More than 5 payments in 60 seconds blocks the account's payments and top-ups for 10 minutes |
| Biller timeout | 10 seconds for live billers, then the payment becomes `Unknown` |
| TopUpNet callback wait | 30 minutes after "accepted", then the payment becomes `Unknown` |
| Unknown retries | Re-query at 1, 5 and 15 minutes, then wait for reconciliation |
| Notification retry | An SMS that fails is retried 3 times, then marked undelivered |
| Rounding | Exact decimals, rounded half-up to 0.01 EGP (see Q-06) |

### 3.4 Payment life cycle

| From | Event | To |
|---|---|---|
| Initiated | Fraud checks pass and wallet has enough funds | FundsHeld |
| Initiated | Fraud check fails or funds are insufficient | Rejected |
| FundsHeld | Request sent to biller | SentToBiller |
| SentToBiller | Biller confirms | Completed |
| SentToBiller | Biller refuses | Failed |
| SentToBiller | No answer within the timeout | Unknown |
| Unknown | Biller later confirms (callback, retry or settlement file) | Completed |
| Unknown | Biller later refuses, or reconciliation finds no payment | Failed |
| Failed | Hold released to the wallet | Refunded |
| Completed | Support approves the customer's refund request (FR-27) | Refunded |

`Rejected` and `Refunded` are final. `Completed` is final except for the support-approved refund in the last row, which is our addition to the brief's table for FR-27 (see Q-11). A payment in `Unknown` is never refunded automatically.

---

## 4. User stories

Priorities use MoSCoW: **Must**, **Should**, **Could**, **Won't** (agreed out of scope). Each story traces to one or more functional requirements (FR) in the brief and, where relevant, to a hard case (HC) from brief section 2.7. All amounts are in EGP.

### 4.1 Accounts and Wallet

#### US-01 Register as a customer (FR-1) — Must
**As a** customer, **I want to** register with my phone number, **so that** I get a wallet and can pay bills.

- **AC1** — **Given** the phone number `01012345678` is not registered, **when** I register with my name, that phone number and a password, **then** an account is created with verification level `BASIC` and a wallet with available balance 0.00 and held balance 0.00.
- **AC2** — **Given** the phone number is already registered, **when** I try to register with it again, **then** the request is rejected with reason `PHONE_ALREADY_REGISTERED` and no second account is created.
- **AC3** — **Given** a valid registration, **when** the account is created, **then** the password is stored only as a salted hash and is never returned by any endpoint.

#### US-02 Log in (supports FR-3 and FR-9; derived) — Must
**As a** customer or agent, **I want to** log in, **so that** only I can use my wallet.

- **AC1** — **Given** a registered customer, **when** they log in with the correct phone number and password, **then** they receive a JWT access token that carries their role and expires after a configured time.
- **AC2** — **Given** a wrong password, **when** they log in, **then** the request is rejected with `INVALID_CREDENTIALS` and the response does not say whether the phone number exists.
- **AC3** — **Given** a request without a valid token, **when** it calls any wallet or payment endpoint, **then** it is rejected with HTTP 401.

#### US-03 Upgrade to verified (FR-2) — Should
**As a** customer, **I want to** be upgraded to verified, **so that** my daily limit rises from 5,000 to 30,000 EGP.

- **AC1** — **Given** a `BASIC` customer who has submitted a (simulated) national ID number, **when** a support employee approves the request, **then** the verification level becomes `VERIFIED` and the daily limit is 30,000 EGP from the next payment on.
- **AC2** — **Given** a `VERIFIED` customer who has already paid 4,000 EGP today, **when** they pay 2,000 EGP, **then** the payment is not rejected for the daily limit.
- **AC3** — **Given** any upgrade, **when** it is approved, **then** an audit record stores who approved it and when.

#### US-04 View balance and history (FR-3) — Must
**As a** customer, **I want to** see my available balance, held balance and transaction history, **so that** I know exactly where my money is.

- **AC1** — **Given** a wallet with 1,000.00 available and a 352.50 hold for a payment in progress, **when** I view my wallet, **then** I see available 647.50 and held 352.50.
- **AC2** — **Given** a wallet with ledger entries, **when** I view my history, **then** I see each entry with date, type (top-up, hold, charge, release, refund, commission), amount, resulting balance and payment reference, newest first and paginated.
- **AC3** — **Given** I am logged in as customer A, **when** I request customer B's wallet, **then** the request is rejected with HTTP 403.

#### US-05 Top up the wallet (FR-4) — Must
**As a** customer, **I want to** top up my wallet by simulated card or agent cash, **so that** I have money to pay bills.

- **AC1** — **Given** a wallet with 0.00, **when** I top up 500.00 by simulated card and the card mock approves, **then** the available balance is 500.00 and one `TOP_UP` ledger entry exists.
- **AC2** — **Given** the card mock declines, **when** I top up, **then** the balance does not change and I get the reason `CARD_DECLINED`.
- **AC3** — **Given** an agent with enough balance, **when** the agent tops up a customer's wallet with 200.00 cash, **then** 200.00 moves from the agent's wallet to the customer's wallet as two ledger entries with the same transaction id.
- **AC4** — **Given** a top-up request with an idempotency key already used, **when** it is sent again, **then** the wallet is credited only once.

#### US-06 Balances come from the ledger (FR-5) — Must
**As** PayLink, **I want** every balance change to be a ledger entry and balances to be computed from the ledger, **so that** every piaster can be traced and no balance is ever overwritten.

- **AC1** — **Given** any operation that changes money (top-up, hold, charge, release, refund, fee, commission), **when** it succeeds, **then** at least one ledger entry is written in the same database transaction.
- **AC2** — **Given** any wallet, **when** its balance is recomputed from its ledger entries, **then** the result equals the balance the API reports.
- **AC3** — **Given** a ledger entry, **when** anyone tries to update or delete it, **then** the operation is refused. Corrections are made only with new, compensating entries.
- **AC4** — **Given** a completed payment, **when** the ledger is summed over all accounts (customer, PayLink fee income, agent commission, biller payable), **then** the total of debits equals the total of credits.

#### US-07 Concurrent payments never overdraw a wallet (FR-5, FR-12; HC-4) — Must
**As a** customer, **I want** two payments that arrive at the same moment to be handled safely, **so that** my balance never goes negative.

- **AC1** — **Given** a wallet with 400.00 available, **when** two payments of 352.50 arrive at the same moment, **then** exactly one reaches `FundsHeld` and the other is `Rejected` with `INSUFFICIENT_FUNDS`.
- **AC2** — **Given** 50 concurrent payment requests against one wallet, **when** they finish, **then** the available balance is never below 0.00 at any point, and the number of held payments × amount ≤ the starting balance.

### 4.2 Biller Catalog

#### US-08 Manage billers and services (FR-6) — Must
**As an** admin, **I want to** add, edit and disable billers and their services, **so that** the catalog matches our contracts with billers.

- **AC1** — **Given** I am an admin, **when** I add a biller with name, category, integration type, required input fields (for example `meterNumber`) and min and max amounts, **then** it appears in the catalog as active.
- **AC2** — **Given** an active biller, **when** I disable it, **then** customers no longer see it and new payments to it are rejected with `BILLER_DISABLED`. Payments already in progress continue.
- **AC3** — **Given** a non-admin user, **when** they call a catalog admin endpoint, **then** the request is rejected with HTTP 403.
- **AC4** — **Given** any add, edit or disable, **when** it is saved, **then** an audit record stores the admin, the time and the before and after values.

#### US-09 Browse billers and required fields (FR-7) — Must
**As a** customer, **I want to** see the list of billers and the input fields each one requires, **so that** I know what to enter.

- **AC1** — **Given** ElectroCo, AquaCo and TopUpNet are active, **when** I list billers, **then** I see all three with category and service names.
- **AC2** — **Given** ElectroCo requires a meter number, **when** I open its service, **then** I see the field `meterNumber` with its label, type and validation pattern.
- **AC3** — **Given** a disabled biller, **when** I list billers, **then** it is not shown.

### 4.3 Payment Processing

#### US-10 Bill inquiry with fee and total (FR-8) — Must
**As a** customer, **I want to** look up my bill and see the amount, fee and total before paying, **so that** I am not surprised.

- **AC1** — **Given** ElectroCo has a bill of 350.00 for meter `12345`, **when** I run an inquiry for meter `12345`, **then** I see amount 350.00, fee 2.50 and total 352.50.
- **AC2** — **Given** an unknown meter number, **when** I run an inquiry, **then** I get `BILL_NOT_FOUND` with a clear message.
- **AC3** — **Given** a promotion is active for ElectroCo today, **when** I run an inquiry, **then** the fee shown is 0.00 and the total equals the bill amount.
- **AC4** — **Given** a biller does not answer the inquiry within 10 seconds, **when** I run an inquiry, **then** I get `BILLER_UNAVAILABLE` and no payment is created.

#### US-11 Pay a bill from the wallet (FR-9) — Must
**As a** customer, **I want to** pay a bill from my wallet, **so that** I don't have to go to the utility office.

- **AC1** — **Given** a `BASIC` customer with 1,000.00 available and an ElectroCo bill of 350.00, **when** I pay it, **then** the payment goes Initiated → FundsHeld → SentToBiller → Completed, my available balance is 647.50, held is 0.00, PayLink fee income is credited 2.50, and I get a receipt with a unique payment reference.
- **AC2** — **Given** the payment is created, **when** it is sent to the biller, **then** it carries a unique PayLink reference that the biller can use to detect duplicates.
- **AC3** — **Given** a payment for an amount that differs from the inquiry result for an inquiry-based biller, **when** I submit it, **then** it is rejected with `AMOUNT_MISMATCH` (see Q-12).

#### US-12 Idempotent payment requests (FR-10; HC-1) — Must
**As a** customer on a slow network, **I want** a repeated request to have the effect of a single one, **so that** I am never charged twice.

- **AC1** — **Given** I sent a payment with idempotency key `K1` and it completed, **when** the app sends the same request with key `K1` again, **then** I get the original result (same payment reference and status) and no new charge or ledger entry is made.
- **AC2** — **Given** the first request with key `K1` is still in progress, **when** the same request arrives again, **then** the second request does not start a second payment. It returns the current status of the first.
- **AC3** — **Given** key `K1` was used for a payment of 350.00 to ElectroCo, **when** a request with key `K1` but a different amount or biller arrives, **then** it is rejected with `IDEMPOTENCY_KEY_REUSED` (HTTP 422).
- **AC4** — **Given** a payment request without an idempotency key, **when** it is sent, **then** it is rejected with HTTP 400.

#### US-13 Payments follow the life cycle only (FR-11) — Must
**As** PayLink, **I want** every payment to be in exactly one state and move only along the allowed transitions, **so that** money can never end up in an impossible state.

- **AC1** — **Given** a payment in any state, **when** an event arrives that is not in the transition table (section 3.4), **then** the transition is refused, the state does not change, and the attempt is logged.
- **AC2** — **Given** a `Rejected` or `Refunded` payment, **when** any event arrives, **then** the state does not change. **Given** a `Completed` payment, **then** the only allowed event is a support-approved refund (US-31). Every other event leaves it `Completed`.
- **AC3** — **Given** an `Unknown` payment, **when** no confirmation or refusal has arrived yet, **then** it is never moved to `Refunded` automatically.
- **AC4** — **Given** any transition, **when** it happens, **then** a status-history record stores the old state, the new state, the event, the time and the actor or system component.

#### US-14 Hold funds before calling the biller (FR-12; HC-3) — Must
**As a** customer, **I want** my money to be held, not spent, until the biller confirms, **so that** I get it back if the payment fails.

- **AC1** — **Given** fraud checks pass and the wallet has enough funds, **when** the payment is accepted, **then** the total (amount + fee) moves from available to held before any call to the biller.
- **AC2** — **Given** AquaCo refuses the payment with an error code, **when** the refusal arrives, **then** the payment becomes `Failed`, then `Refunded`, the hold is released to available, and the customer gets an SMS with a clear reason mapped from AquaCo's error code.
- **AC3** — **Given** the biller confirms, **when** the confirmation arrives, **then** the hold becomes a final charge and no money remains held for that payment.

#### US-15 Timeouts become Unknown and are re-queried (FR-13; HC-2) — Must
**As a** customer, **I want** a slow biller not to lose or double-spend my money, **so that** I can trust the result.

- **AC1** — **Given** ElectroCo takes 12 seconds to answer, **when** 10 seconds pass, **then** the payment becomes `Unknown`, the money stays held, and the customer is told "your payment is being processed".
- **AC2** — **Given** an `Unknown` payment, **when** 1, 5 and 15 minutes have passed since it became `Unknown`, **then** the system re-queries the biller with the same payment reference, up to 3 times.
- **AC3** — **Given** a re-query returns "paid", **when** it is processed, **then** the payment becomes `Completed` and the hold becomes a charge.
- **AC4** — **Given** all 3 re-queries get no definite answer, **when** the last one fails, **then** the payment stays `Unknown`, held, and waits for reconciliation.

#### US-16 Agent pays on behalf of a customer (FR-17) — Should
**As an** agent, **I want to** pay a bill for a walk-in customer and earn commission, **so that** I make money from my terminal.

- **AC1** — **Given** an agent wallet with 1,000.00 and an ElectroCo bill of 350.00, **when** the agent pays it, **then** 352.50 is held from the agent's wallet and the payment records the agent id.
- **AC2** — **Given** the payment completes, **when** commission is calculated, **then** 1.00 EGP (40% of the 2.50 fee) is credited to the agent's wallet as a `COMMISSION` ledger entry.
- **AC3** — **Given** the payment fails, **when** it is refunded, **then** no commission is credited.
- **AC4** — **Given** the customer's phone number was entered, **when** the payment completes, **then** the customer receives the SMS receipt.

### 4.4 Biller Integration

#### US-17 Support three billers with different protocols (FR-15) — Must
**As** PayLink, **I want** one adapter per biller that hides its protocol, **so that** Payment Processing treats all billers the same way.

- **AC1** — **Given** ElectroCo (REST JSON), **when** a payment is sent, **then** the adapter maps our payment to ElectroCo's JSON format and maps its answer to `CONFIRMED`, `REFUSED` or `NO_ANSWER`.
- **AC2** — **Given** AquaCo (SOAP-style XML, 2 to 4 s, its own field names and error codes), **when** a payment is sent, **then** the adapter builds the XML request, parses the XML answer, and maps AquaCo's error codes to our refusal reasons.
- **AC3** — **Given** TopUpNet (REST JSON, asynchronous), **when** a payment is sent and TopUpNet answers "accepted", **then** the payment stays `SentToBiller` and waits for the callback.
- **AC4** — **Given** AquaCo is down, **when** customers pay ElectroCo, **then** ElectroCo payments still complete normally (resilience, NFR-03).
- **AC5** — **Given** docker compose, **when** the stack starts, **then** each mock biller runs in its own container and can be switched to a failure mode (refuse, slow, down) without affecting the others.

#### US-18 Accept TopUpNet callbacks and ignore duplicates (FR-14; HC-6) — Must
**As** PayLink, **I want to** accept TopUpNet's asynchronous result callbacks exactly once, **so that** a mobile top-up completes once.

- **AC1** — **Given** a TopUpNet payment in `SentToBiller`, **when** TopUpNet calls our callback URL with "success" and the payment reference, **then** the payment becomes `Completed`.
- **AC2** — **Given** the payment is already `Completed`, **when** TopUpNet calls the callback again with "success", **then** nothing changes, the response is still HTTP 200, and the duplicate is logged.
- **AC3** — **Given** a callback with "failed", **when** it arrives, **then** the payment becomes `Failed`, then `Refunded`.
- **AC4** — **Given** a callback with an invalid signature or an unknown reference, **when** it arrives, **then** it is rejected and logged, and no payment changes.
- **AC5** — **Given** no callback arrives within the configured callback wait (see Q-14), **when** the wait ends, **then** the payment becomes `Unknown` and follows the re-query rules.

#### US-19 Add a new biller without touching other modules (FR-15; HC-8) — Must
**As a** developer, **I want to** add a new biller by writing only a new adapter and configuration, **so that** existing modules don't change and don't break.

- **AC1** — **Given** a new mock biller, **when** we add it, **then** the git diff touches only the Biller Integration module (one new adapter), its registration and configuration.
- **AC2** — **Given** the new biller is added, **when** the full test suite runs, **then** all existing tests pass without changes.

#### US-20 NetCo daily batch file (FR-15, optional) — Won't (out of scope)
**As** PayLink, **I want to** send NetCo internet payments as a daily CSV batch, **so that** we can serve a biller with no live API.

The team decided not to build NetCo (see Q-24). FR-15 lists it as optional. We keep the internet fee rule (US-21 AC3) in the Fees module so a batch biller can be added later as a new adapter.

### 4.5 Fees and Commissions

#### US-21 Fees follow the business rules (FR-16) — Must
**As** PayLink, **I want** each payment's fee to be calculated by the rules in section 3.3, **so that** fees are correct and the same for every customer.

- **AC1** — **Given** an electricity or water payment of any amount, **when** the fee is calculated, **then** it is 2.50.
- **AC2** — **Given** a mobile top-up of 100.00, **when** the fee is calculated, **then** it is 1.50. **Given** a top-up of 50.00, **then** it is 1.00 (the minimum, since 1.5% is 0.75).
- **AC3** — **Given** an internet payment of 200.00, **when** the fee is calculated, **then** it is 2.00. **Given** 200.01, **then** it is 4.00.
- **AC4** — **Given** a promotion for AquaCo from 2026-12-01 to 2026-12-07, **when** a water payment is made on 2026-12-03, **then** the fee is 0.00, and an ElectroCo payment on the same day still pays 2.50.
- **AC5** — **Given** any fee calculation, **when** it runs, **then** it uses exact decimals and rounds half-up to 0.01.

#### US-22 Admin changes fees and limits without redeploying (FR-24) — Should
**As an** admin, **I want to** edit fee and limit values at runtime, **so that** business changes don't need a new release.

- **AC1** — **Given** the electricity fee is 2.50, **when** I change it to 3.00, **then** inquiries and payments made after the change use 3.00, without restarting the app.
- **AC2** — **Given** a payment already in progress, **when** the fee changes, **then** that payment keeps the fee it was quoted.
- **AC3** — **Given** an invalid value (negative fee, min amount > max amount), **when** I save it, **then** it is rejected with a clear reason.
- **AC4** — **Given** any change, **when** it is saved, **then** an audit record stores the old value, the new value, the admin and the time.

### 4.6 Fraud Checks

#### US-23 Reject payments above single or daily limits (FR-18) — Must
**As** PayLink, **I want** payments outside the limits to be rejected with a clear reason, **so that** we meet regulation and limit fraud.

- **AC1** — **Given** a payment of 4.99, **when** it is submitted, **then** it is `Rejected` with `AMOUNT_BELOW_MINIMUM`. **Given** 10,000.01, **then** `AMOUNT_ABOVE_MAXIMUM`.
- **AC2** — **Given** a `BASIC` customer who has paid 4,800.00 today, **when** they submit a payment of 300.00, **then** it is `Rejected` with `DAILY_LIMIT_EXCEEDED` and nothing is held.
- **AC3** — **Given** payments that are `FundsHeld`, `SentToBiller` or `Unknown`, **when** the daily total is calculated, **then** they count towards the limit (see Q-03).
- **AC4** — **Given** a new day starts at 00:00 Africa/Cairo time, **when** the customer pays, **then** the daily total starts from 0.

#### US-24 Velocity rule blocks rapid payments (FR-19) — Should
**As** PayLink, **I want** an account that makes more than 5 payments in 60 seconds to be blocked for 10 minutes, **so that** stolen accounts can't be drained quickly.

- **AC1** — **Given** an account that made 5 payments in the last 60 seconds, **when** it submits a 6th, **then** the 6th is `Rejected` with `VELOCITY_LIMIT` and the account's payments and top-ups are blocked for 10 minutes.
- **AC1b** — **Given** the account is velocity-blocked, **when** it tries to top up, **then** the top-up is rejected with `VELOCITY_LIMIT`. Refunds and commissions are still credited.
- **AC2** — **Given** the account is velocity-blocked, **when** 10 minutes pass, **then** it can pay again.
- **AC3** — **Given** a repeated request with the same idempotency key, **when** it is counted, **then** it does not count as a new payment.

#### US-25 Block and unblock an account (FR-21) — Should
**As a** support employee, **I want to** block and unblock an account, **so that** I can stop fraud on a reported account.

- **AC1** — **Given** an active account, **when** I block it with a reason, **then** new payments and top-ups from it are `Rejected` with `ACCOUNT_BLOCKED`.
- **AC2** — **Given** a blocked account with a payment in progress, **when** it is blocked, **then** the in-progress payment still finishes, and refunds can still be credited to the wallet.
- **AC3** — **Given** a blocked account, **when** I unblock it, **then** it can pay again.
- **AC4** — **Given** any block or unblock, **when** it is saved, **then** an audit record stores who, when and the reason.

### 4.7 Notifications

#### US-26 Notify on completion and failure (FR-22) — Must
**As a** customer, **I want** an SMS and a push message when my payment completes or fails, **so that** I know the result without opening the app.

- **AC1** — **Given** a payment becomes `Completed`, **when** notifications are sent, **then** I get an SMS and a push message with the biller, amount, fee, total and payment reference.
- **AC2** — **Given** a payment becomes `Failed`, **when** notifications are sent, **then** the message says why it failed and that the money was returned.
- **AC3** — **Given** a payment becomes `Unknown`, **when** the customer is notified, **then** the message says the payment is being processed and the money is held, not lost.
- **AC4** — **Given** message templates, **when** a notification is built, **then** the text comes from a template, not hard-coded strings.

#### US-27 Retry failed notifications (FR-23; HC-5) — Should
**As** PayLink, **I want** failed SMS messages to be retried, **so that** a provider outage does not block payments or lose receipts.

- **AC1** — **Given** the SMS provider is down, **when** a payment completes, **then** the payment is still `Completed` and the customer's money is charged correctly. The notification failure does not affect the payment.
- **AC2** — **Given** an SMS fails, **when** it is retried 3 times and every retry fails, **then** it is marked `UNDELIVERED` with the last error.
- **AC3** — **Given** an SMS fails once, **when** the second attempt succeeds, **then** it is marked `DELIVERED` and not sent again.

### 4.8 Support, audit and reporting

#### US-28 Search a payment and see its history (FR-20) — Must
**As a** support employee, **I want to** find a payment by its reference and see its full history, **so that** I can answer a customer's complaint.

- **AC1** — **Given** a payment reference, **when** I search for it, **then** I see the customer, biller, amount, fee, current state, every state change with time and reason, the related ledger entries, biller requests and responses, and notifications.
- **AC2** — **Given** a reference that does not exist, **when** I search, **then** I get `PAYMENT_NOT_FOUND`.
- **AC3** — **Given** a customer (not support), **when** they call the support search endpoint, **then** the request is rejected with HTTP 403.

#### US-29 Audit every money movement and admin action (FR-25) — Must
**As a** regulator and as PayLink management, **I want** every money movement and admin action to be written to an audit log, **so that** we can always answer who did what, when and why.

- **AC1** — **Given** any ledger entry, **when** it is written, **then** an audit record with actor, time, action, reason and related payment or transaction id is written in the same database transaction.
- **AC2** — **Given** any admin or support action (biller change, fee change, block, upgrade, refund approval), **when** it is saved, **then** it is audited with before and after values.
- **AC3** — **Given** audit records, **when** anyone tries to update or delete them, **then** the operation is refused (append-only).

#### US-30 Daily reconciliation report (FR-26; HC-7) — Should
**As a** support employee, **I want** a daily report comparing our payments with each biller's settlement file, **so that** I can fix differences.

- **AC1** — **Given** a settlement file that lists a payment PayLink has as `Failed`, **when** reconciliation runs, **then** the difference is flagged in the report for support to review. The payment state is not changed automatically.
- **AC2** — **Given** a payment PayLink has as `Unknown` that appears in the settlement file, **when** reconciliation runs, **then** the payment becomes `Completed`.
- **AC3** — **Given** a payment PayLink has as `Unknown` that does not appear in the settlement file covering its date, **when** reconciliation runs, **then** the payment becomes `Failed`, then `Refunded`.
- **AC4** — **Given** a payment PayLink has as `Completed` that is missing from the file, or has a different amount, **when** reconciliation runs, **then** it is flagged in the report.
- **AC5** — **Given** a reconciliation run, **when** it finishes, **then** the report shows counts of matched, missing at biller, missing at PayLink and amount mismatches.

#### US-31 Refund a completed payment with support approval (FR-27) — Could
**As a** customer, **I want to** request a refund of a completed payment, **so that** I can get my money back for a mistaken payment once the biller agrees.

- **AC1** — **Given** a `Completed` payment, **when** I request a refund with a reason, **then** a refund request is created as `PENDING_APPROVAL` and no money moves yet.
- **AC2** — **Given** a pending refund request, **when** a support employee approves it, **then** the payment moves from `Completed` to `Refunded`, and the total is credited back to my wallet as a `REFUND` ledger entry linked to the payment (see Q-11).
- **AC3** — **Given** a pending refund request, **when** support rejects it, **then** no money moves and I am told why.
- **AC4** — **Given** a payment that is already `Refunded`, **when** another refund is requested, **then** it is rejected with `ALREADY_REFUNDED`.
- **AC5** — **Given** an agent payment that is refunded, **when** the refund is approved, **then** the agent's commission for that payment is reversed with a compensating ledger entry.

#### US-32 Admin daily totals (FR-28) — Could
**As an** admin, **I want to** see daily totals, **so that** I can watch the business.

- **AC1** — **Given** a date, **when** I open the daily totals, **then** I see the number and value of completed payments, fees earned, commissions paid, and failures per biller for that date (Africa/Cairo day).
- **AC2** — **Given** the totals, **when** they are compared with the ledger for the same day, **then** fees earned and commissions paid match the ledger exactly.

### 4.9 Traceability

| FR | Priority | User story |
|---|---|---|
| FR-1 | Must | US-01 |
| FR-2 | Should | US-03 |
| FR-3 | Must | US-04 (and US-02) |
| FR-4 | Must | US-05 |
| FR-5 | Must | US-06, US-07 |
| FR-6 | Must | US-08 |
| FR-7 | Must | US-09 |
| FR-8 | Must | US-10 |
| FR-9 | Must | US-11 |
| FR-10 | Must | US-12 |
| FR-11 | Must | US-13 |
| FR-12 | Must | US-14, US-07 |
| FR-13 | Must | US-15 |
| FR-14 | Must | US-18 |
| FR-15 | Must | US-17, US-19 (US-20 NetCo: Won't) |
| FR-16 | Must | US-21 |
| FR-17 | Should | US-16 |
| FR-18 | Must | US-23 |
| FR-19 | Should | US-24 |
| FR-20 | Must | US-28 |
| FR-21 | Should | US-25 |
| FR-22 | Must | US-26 |
| FR-23 | Should | US-27 |
| FR-24 | Should | US-22 |
| FR-25 | Must | US-29 |
| FR-26 | Should | US-30 |
| FR-27 | Could | US-31 |
| FR-28 | Could | US-32 |

**Hard cases (brief section 2.7). Each one becomes at least one automated test in Phase 2.**

| HC | Situation | Story and criterion |
|---|---|---|
| HC-1 | Same payment sent twice | US-12 AC1, AC2 |
| HC-2 | ElectroCo answers after 12 s | US-15 AC1 |
| HC-3 | AquaCo refuses with an error code | US-14 AC2 |
| HC-4 | Two simultaneous payments, balance covers one | US-07 AC1 |
| HC-5 | SMS provider down | US-27 AC1, AC2 |
| HC-6 | TopUpNet callback sent twice | US-18 AC2 |
| HC-7 | Settlement file lists a payment we have as Failed | US-30 AC1 |
| HC-8 | A new biller is added | US-19 AC1, AC2 |

**Totals:** 32 user stories: 22 Must, 7 Should, 2 Could, 1 Won't (31 in scope).

---

## 5. Non-functional requirements

Each NFR has a number we can measure and a way of measuring it. The test or report that shows the number is named in the last column.

| ID | Quality | Requirement | Target (measurable) | How it is measured |
|---|---|---|---|---|
| NFR-01 | Correctness | No double charges and no negative balances | **0** double charges and **0** negative balances across the duplicate test (HC-1) and a concurrency test of 50 parallel payments on one wallet (HC-4) | Automated integration tests in CI; a test-time query asserts `MIN(available_balance) >= 0` and one charge per idempotency key |
| NFR-02 | Performance | Handle the busiest day of the month | **100 payments/second sustained for 60 seconds** against the mock billers, with **< 1% errors** and **p95 latency ≤ 1 s** for the payment request (excluding the biller's own delay) | Load test script (k6 or autocannon) run against the docker compose stack; results saved in the repository |
| NFR-03 | Resilience | One biller's outage does not stop others | With AquaCo's mock returning errors or timing out, **≥ 99%** of ElectroCo payments in the same run complete within 2 s | Integration test that switches the AquaCo mock to failure mode while paying ElectroCo |
| NFR-04 | Modifiability | Adding a biller is cheap and isolated | Adding a new mock biller changes files **only** in the Biller Integration module and configuration; **0** changed files in other modules; **0** existing tests changed | `git diff --stat` of the new-biller pull request and of the ElectroCo v2 change request, shown in the report |
| NFR-05 | Auditability | Every money movement is traceable | **100%** of ledger entries have an audit record with who, when and why | Automated test and SQL check: ledger entries without an audit record = **0** |
| NFR-06 | Testability | Domain logic is well tested | **≥ 70% line coverage** on domain logic (wallet, payment state machine, fees, fraud rules) | Coverage report produced by the CI pipeline on every push; the pipeline fails below 70% |
| NFR-07 | Money precision | Money is exact | **0** uses of floating-point types for money in code or database; all fee rules give exact results to 0.01 EGP | Unit tests on fee edge cases (US-21); database columns are `NUMERIC(14,2)`; code review |
| NFR-08 | Security | Credentials and access are protected | **100%** of passwords stored as salted hashes; **0** secrets committed to the repository; **100%** of wallet, payment and admin endpoints reject requests without a valid token or the right role | API tests for 401 and 403; secret scanning in CI (Phase 2) |
| NFR-09 | Operability | The system is easy to run | A teammate can start the full stack from a clean clone with **one command** (`docker compose up`), and `/health` returns HTTP 200 within **60 s** | Manual check before each tag; CI health check (Phase 2) |

NFR-01 to NFR-06 are the expected ones from the brief. NFR-07 to NFR-09 are extra.

---

## 6. Questions and ambiguities, with decisions

These are points the brief does not settle. Many were raised as questions by the AI while we wrote the requirements, and the team chose an answer for each one. We record every decision here so the design and tests stay consistent. If the TA rules differently, we change the decision here and in the affected stories.

| # | Question or ambiguity | Decision | Affects |
|---|---|---|---|
| Q-01 | Does the single-payment min/max (5 to 10,000 EGP) apply to the bill amount or to the total including the fee? | The bill amount, excluding the fee. The fee is PayLink's charge, not part of the payment to the biller. | US-23 |
| Q-02 | Does the daily limit count the bill amount or the total charged? | The bill amount, excluding fees, for consistency with Q-01. | US-23 |
| Q-03 | Which payments count towards the daily limit? | Every payment that holds or took money today: `FundsHeld`, `SentToBiller`, `Unknown` and `Completed`. `Rejected`, `Failed` and `Refunded` do not count. Otherwise a customer could start many payments at once and bypass the limit. | US-23 |
| Q-04 | What is "a day" for the daily limit and the reports? | The calendar day in Africa/Cairo time, from 00:00 to 23:59:59. | US-23, US-32 |
| Q-05 | Internet fee "2 EGP up to 200 EGP, 4 EGP above": which tier does exactly 200.00 fall in? | 200.00 or less → 2.00; more than 200.00 → 4.00. | US-21 |
| Q-06 | How are percentage fees and commissions rounded? | Exact decimal arithmetic, rounded half-up to 2 decimal places (0.01 EGP) once, at the end of each calculation. | US-21, US-16 |
| Q-07 | Is agent commission paid when the fee is 0 because of a promotion? | No. Commission is 40% of the fee actually charged, so it is 0.00. | US-16, US-21 |
| Q-08 | Can more than one promotion be active at the same time, and are the dates inclusive? | At most one active promotion per biller. Several billers may each have their own promotion at the same time. Start and end dates are inclusive, in Africa/Cairo time. | US-21 |
| Q-09 | When an agent pays for a customer, whose wallet is charged and whose limits apply? | The agent's wallet is charged (the agent collected cash). The agent's limits apply. The customer does not need a PayLink account; their phone number is optional, for the SMS receipt. | US-16 |
| Q-10 | Are the 1, 5 and 15 minute re-queries counted from when the payment became `Unknown`, or between attempts? | From the moment the payment became `Unknown` (at +1, +5 and +15 minutes). Delays are configurable. | US-15 |
| Q-11 | FR-27 (refund a completed payment) conflicts with the life cycle: `Completed` is final and `Refunded` is reachable only from `Failed`. | We add one transition: `Completed` → `Refunded`, allowed only when support approves the customer's refund request. The refund is credited with a `REFUND` ledger entry linked to the payment. Getting the money back from the biller is out of scope. Alternatives we rejected: a separate refund record with the payment staying `Completed`, and dropping FR-27. | US-13, US-31, state diagram |
| Q-12 | Can a customer pay a different amount from the inquiry (partial payment or overpayment)? | No, for inquiry-based billers (ElectroCo, AquaCo). The payment amount must equal the inquired bill amount. AquaCo rejects overpayment anyway. For TopUpNet mobile top-up the customer chooses the amount within the min/max. | US-11 |
| Q-13 | Is an `Unknown` payment that reconciliation does not find refunded automatically? | Yes, once the settlement file covering the payment's date has been processed and the payment is not in it: `Unknown` → `Failed` → `Refunded`. That counts as "the system is sure the biller did not receive it". | US-30 |
| Q-14 | How long do we wait for TopUpNet's callback after "accepted"? The 10 s timeout is for live answers. | The "accepted" reply must arrive within 10 s. After that we wait up to 30 minutes (configurable) for the callback, then the payment becomes `Unknown` and follows the re-query rules. | US-18 |
| Q-15 | How do we know a callback really comes from TopUpNet? | Callbacks must carry an HMAC signature with a shared secret (stored in environment variables). Unsigned or wrongly signed callbacks are rejected and logged. | US-18 |
| Q-16 | When the settlement file lists a payment we have as `Failed` (and already refunded), do we take the money back automatically? | No. It is flagged in the reconciliation report for support. Taking money from a customer automatically is risky and needs a human decision. | US-30 |
| Q-17 | Does the velocity rule count all payment attempts or only successful ones? | Every new payment request that reaches the fraud checks, including ones later rejected. Idempotent replays do not count. While blocked, the account cannot pay or top up. Refunds and commissions are still credited. | US-24 |
| Q-18 | Can a blocked account still receive money? | It cannot pay or top up. It can still view its wallet, and refunds and commissions can still be credited, so we never keep a customer's money from them. | US-25 |
| Q-19 | How long is an idempotency key remembered, and what is its scope? | Per account, for 24 hours. The same key with a different request body returns `IDEMPOTENCY_KEY_REUSED`. | US-12 |
| Q-20 | Who upgrades a customer to verified, and how? | The customer submits a simulated national ID number and a support employee approves it. There is no real identity check. | US-03 |
| Q-21 | How is a card top-up simulated? | A card mock that approves by default and can be told to decline, like the biller mocks. | US-05 |
| Q-22 | The brief mentions email in the Notifications module, but FR-22 only requires SMS and push. | SMS and push only. We do not send email. | US-26, US-27 |
| Q-23 | What does the API return when a payment becomes `Unknown`? | HTTP 202 with status `PROCESSING` (internally `Unknown`). The client can poll the payment by reference. | US-15 |
| Q-24 | Is NetCo (batch CSV) in scope? | No. Out of scope (Won't). FR-15 marks it optional, so we focus on the three live billers. | US-20 |
| Q-25 | Does every customer need a PayLink account to pay at an agent? | No (see Q-09). The customer gives an optional phone number for the SMS receipt. Only app payments need a customer account. | US-16 |
| Q-26 | Is there a limit on wallet top-ups? | No top-up limit in our scope. The brief only defines payment limits. | US-05 |
| Q-27 | Should the mock billers run as one server or several? | One container per mock biller, so one biller's outage can be tested while the others work. | US-17, NFR-03 |
| Q-28 | How do users log in? | Phone number + password. Login returns a JWT that expires and carries the role. | US-02 |
| Q-29 | How are admin and support accounts created? | The first admin and support accounts are created by a database seed. Admins then create agents and more staff accounts. | US-08, US-25, US-28 |
| Q-30 | Which client do we build? | A mobile app that calls the REST API. The brief says marks are for the backend, so the app stays minimal. | Section 3.1 |

---

## 7. Assumptions and out of scope

- All money is in EGP. There is no currency conversion.
- Billers, the card gateway and the SMS and push providers are mock servers that we write. They follow the contract in the brief and can be told to fail on purpose.
- There is no real KYC, no real card processing and no real SMS sending.
- NetCo (daily CSV batch) and email notifications are out of scope.
- The client is a minimal mobile app. The marks are for the backend.
- In Phase 2, ElectroCo v2 changes field names, moves amounts to piasters and adds request signing. Only the ElectroCo adapter may change for that.
