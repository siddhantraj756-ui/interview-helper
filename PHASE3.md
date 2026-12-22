# OpenCluely Phase 3 — Prepaid time, payments and credit management

**Planning baseline** · v1.0.32 · **Next sprint** · [3A — Wallet and ledger](#sprint-3a) · **Implementation** · 0 of 10 sprints complete

A customer buys three hours, uses 45 minutes of managed speech, chat and screenshots together, and has **2h 15m** left. They can use that balance on another day or device. Opening Settings, signing in and buying more time cost nothing.

**Start here.** Implement one sprint at a time. Check off its tasks, run its acceptance tests and record the evidence before moving on. A completed sprint does not automatically authorize a production deployment or a change to the minimum app version.

| Sprint | Deliverable | Depends on | Razorpay credentials |
|---|---|---|---|
| [3A](#sprint-3a) | Wallet, plan catalogue and credit ledger | Phase 2 accounts and PostgreSQL | None |
| [3B](#sprint-3b) | Mock checkout and payment confirmation | 3A | None |
| [3C](#sprint-3c) | Timed sessions and crash recovery | 3A, mock purchases from 3B | None |
| [3D](#sprint-3d) | Enforce access across managed features | 3C | None |
| [3E](#sprint-3e) | Desktop purchasing, timer and warnings | 3B–3D | None |
| [3F](#sprint-3f) | Payment history, usage history and receipts | 3E | None |
| [3G](#sprint-3g) | Admin tools and refunds | 3F | None |
| [3H](#sprint-3h) | Reliability, cost tracking and launch preparation | 3A–3G | None |
| [3I](#sprint-3i) | Razorpay test integration | 3H | Test keys and test webhook secret |
| [3J](#sprint-3j) | Production rollout and rollback verification | 3I | Live keys and live webhook secret |

## Product decisions to confirm

The example prices and policies below are **proposals**. Use them as test fixtures until approved. Keep plan data on the server so prices and validity can change without a desktop release.

| Example pack | Price | Active time | Validity from grant |
|---|---:|---:|---:|
| Trial | Free | 10 minutes | 7 days |
| Starter | ₹399 | 1 hour | 30 days |
| Professional | ₹1,000 | 3 hours | 60 days |
| Premium | ₹1,799 | 6 hours | 90 days |
| Ultimate | ₹2,999 | 12 hours | 180 days |

- [ ] **Before 3A** settle whether purchases expire, whether a top-up extends earlier purchases and how to prioritize credits. Proposed default is independent expiries, earliest expiry first, then oldest grant. Never shorten existing terms.
- [ ] **Before 3B** decide trial eligibility, which packs to offer and whether prices include applicable taxes. Start with one-time purchases and no automatic renewal. Introduce coupons, referrals and bonus offers later.
- [ ] **Before 3C** approve the charging rules below, including silence, disconnects, expiry during a session and outages.
- [ ] **Before 3D** decide how to honor existing subscriptions, complimentary users and the current monthly request cap. Preserve paid access through the promised end date and avoid consuming purchased seconds while equivalent access is complimentary or already covered.
- [ ] **Before 3G** agree on full and partial refunds, treatment of used credits, disputes and who can approve adjustments.
- [ ] **Before 3J** approve pricing against measured provider costs, published limits, support policies and the rollout plan.

### What counts as paid time

| Activity | Proposed behaviour |
|---|---|
| Login, onboarding, settings, history, balance checks, checkout or app updates | Free. Available at zero balance. |
| User selects **Start session** | Check service availability and balance. Start charging after the server confirms activation. |
| Managed chat, screenshot analysis, cloud transcription and automatic answers | One shared clock. Three features used for 30 minutes cost 30 minutes total. |
| Silence, muted microphone or reading an answer during an active session | Time continues. Make **Pause** visible and explain the rule before starting. |
| Paused or ended session | Stop managed work and billing. Reading saved answers remains available. |
| Personal provider keys (BYOK), local Whisper and local capture alone | No OpenCluely credits required. Personal providers may charge separately. Pause any active paid session before switching to free mode. |
| No remaining time | Stop managed processing, preserve completed answers and offer a top-up. Never silently send a request to a personal key. |
| App crash, lost connection or laptop sleep | End authorization after a short timeout. Return unconfirmed reserved time. Never bill the full offline gap. |
| Verified service outage | Suspend billing when the service is unavailable or issue an audited credit adjustment for confirmed lost time. |

**Worked example.** A ₹1,000 payment creates a grant of 10,800 seconds. Sessions of 45, 30 and 75 minutes use 9,000 seconds. The wallet has 1,800 seconds left. A second three-hour purchase brings it to 12,600 seconds, or 3h 30m. Keep the two grants and their expiry dates separate.

## Where the application stands

The [Phase 2 plan](PHASE2.md) describes the original subscription design. The following implementation is the starting point for Phase 3.

| Area | Existing behaviour | Change needed |
|---|---|---|
| [Accounts](server/src/users/service.js) and [authentication](server/src/auth/resolveAuth.js) | Clerk login, desktop sessions, user status and complimentary email access | Tie wallets to stable user IDs. Separate the ability to start a session from permission to use one now. |
| [Plan settings](server/src/config/access.js) and [marketing site](webapp/index.html) | ₹499 for 30 days is the current default offer | Serve versioned prepaid offers. Keep old offers identifiable for past buyers. |
| [Billing](server/src/billing/service.js) and [hosted checkout](server/src/routes/billing.js) | Razorpay orders, pending payments and a checkout page. Confirmation activates a time-limited subscription. | Save purchase terms at checkout. Route prepaid confirmations to one wallet grant. Keep legacy orders on their original terms. |
| [Webhook handler](server/src/routes/webhooks.js) | Signature checking and event records exist. A failed event can be mistaken for a processed duplicate. | Support retries and concurrent confirmations. Verify the payment against the stored order. |
| [AI](server/src/routes/ai.js) and [usage](server/src/usage/service.js) | Managed text and images share an endpoint. Default monthly limit is 500 requests. | Meter session time separately from request counts. Expose any retained limits clearly. |
| [Speech sessions](server/src/speech/sessions.js), [WebSocket](server/src/speech/ws.js) and [pipeline](server/src/speech/pipeline.js) | In-memory speech sessions default to 15 minutes. Automatic answers also use the AI request counter. | Allow multiple speech connections within one durable paid session. Enforce expiry on already-open streams. |
| [Desktop authentication](src/services/auth.service.js) and [Settings](src/ui/settings-window.js) | Subscribe opens browser checkout. Access can be cached and the purchase button disappears for entitled accounts. | Add top-ups, order status, session control, account-specific balance refresh and explicit mode selection. |
| [PostgreSQL migrations](server/migrations) | Users, subscriptions, payments, webhook events and monthly counters already exist | Extend additively. Preserve existing subscriptions, orders and user data. |

## Technical design

Use the existing Electron app, Express API and PostgreSQL database. Keep credit calculations, authorization and payment confirmation on the server. The desktop renders the countdown and sends user actions. It never submits a trusted price, balance or elapsed duration.

### Payment flow and provider selection

1. The signed-in customer selects a plan. The app sends the plan ID and one unique checkout request ID, reused if the same attempt is retried.
2. The server reads the plan, snapshots the terms, creates a pending local order and asks the selected provider to create checkout. Only the owner can retrieve the order. Give the browser a short-lived checkout link.
3. The provider confirms payment. A browser return can prompt a status refresh. It cannot grant credits.
4. The server verifies the provider, environment, order, customer association, currency, amount and captured status. It records the payment and grants credits in one database transaction.
5. The app refreshes the balance when it regains focus, after confirmation and on manual refresh. Closing the app during payment must never lose the grant.

| Proposed server setting | Allowed use | Behaviour |
|---|---|---|
| `PAYMENT_PROVIDER=mock` | Local development or isolated staging with approved testers | Simulate success, failure, cancellation, pending, delay, duplicate delivery and refunds. Show **Test payment — no real money**. |
| `PAYMENT_PROVIDER=razorpay_test` | Isolated integration environment | Use Razorpay test orders, Checkout, signatures, webhooks and refunds. |
| `PAYMENT_PROVIDER=razorpay_live` | Production after sign-off | Use live credentials and verified events. Disable all mock routes. |
| Missing, invalid or incomplete configuration | Any environment | Disable new checkout with a clear error. Preserve existing balances and account access. Never fall back to mock. |

Define a provider interface for creating checkout, verifying confirmations, fetching status and issuing refunds. Both providers send verified results to the same payment and wallet service. **Only the external payment interaction is simulated.** A desktop flag, URL parameter or unverified success callback must never authorize credits.

Keep `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` in the appropriate server environment. Only the public key ID may reach Checkout. Use different databases and secrets for testing and production. Switching providers applies to new orders. Retain each pending order's original provider and mode for reconciliation.

### Wallet and data model

Store money as integer paise, usage as integer seconds and timestamps in UTC. ₹1,000 equals 100,000 paise. Use a single transaction and lock the relevant wallet and grants whenever a balance changes.

| Proposed record | Responsibility |
|---|---|
| `plans` | Plan code, revision, display name, price, currency, seconds, validity, bonus and availability |
| Existing `payments` plus `payment_attempts` | Immutable terms at purchase, order owner, provider, mode, request ID, attempted payments and external references |
| Existing `webhook_events` | Provider event ID, processing state, retry count, failure reason and processed time |
| `credit_wallets` | One per user. Current available and reserved seconds, with a revision for stale responses |
| `credit_grants` | Individual purchase, trial, promotion or support grant with original amount, remaining time, expiry and source |
| `credit_ledger` | Append-only grant, reserve, consume, release, expiry, reversal and adjustment entries with unique operation IDs |
| `usage_sessions` and reservation allocations | User, device, state, start, last heartbeat, authorization deadline, consumed seconds and grant-level reservations |
| `refunds` and `invoices` | Refund requests, confirmed amounts, linked reversals, receipt or invoice details |
| `admin_audit_logs` and `provider_usage` | Administrative actor, action, reason and references. Separate usage and estimated cost by provider and session. |
| Future `coupons` and `coupon_redemptions` | Eligibility, campaign limits, validity and redemption history |

**Accounting rules**

- Available time excludes reservations. Display remaining usable time including the unconsumed portion reserved for the current session. Reserving time never counts as spending it.
- Keep available and reserved balances nonnegative. Prevent double spending across concurrent session starts, refunds, expirations and top-ups.
- One confirmed purchase creates at most one paid grant, even when different events describe the same payment. Repeated session actions and retries must also be safe.
- Correct mistakes through linked reversal entries. Preserve the original history. Reconcile wallet totals against grant balances and ledger entries.
- If a grant expires during a session, stop using it at its expiry and continue from the next valid grant if available. Unused expired time must not return to the available balance.

### Proposed API surface

All account-specific routes require authentication and ownership checks. Keep Phase 2 clients compatible during rollout. The names below describe planned additions or extensions.

| Method and route | Purpose |
|---|---|
| `GET /v1/billing/plans` | Available offers, terms and checkout availability |
| `POST /v1/billing/checkout` | Existing route extended with plan selection and required retry identifier |
| `GET /v1/billing/payments` and `GET /v1/billing/payments/:id` | Paginated history, confirmation status and receipt access |
| `POST /v1/webhooks/razorpay` | Existing raw-body endpoint for authenticated provider events |
| `GET /v1/me` and `GET /v1/me/entitlements` | Access mode, eligibility and reason when managed features are unavailable |
| `GET /v1/credits` and `GET /v1/credits/ledger` | Wallet summary, next expiry and paginated transactions |
| `POST /v1/usage/sessions` | Atomically start one active paid session for the account |
| `POST /v1/usage/sessions/:id/{heartbeat,pause,resume,end}` | Separate actions that return server time, authorized deadline, session state and current balance |
| `GET /v1/usage/sessions` and `GET /v1/usage/sessions/current` | Usage history and recovery after reconnect |
| `/v1/admin/…` | Restricted support, plan, refund, adjustment and reporting endpoints |

Keep paid usage sessions separate from `/v1/speech/sessions`. Return distinct error reasons for sign-in required, no available time, paused or expired session, another active device, payment pending and temporary provider outage. Preserve existing mandatory-update responses.

## Sprint backlog

### Sprint 3A

**Goal — build a wallet that can account for every second.** No payment gateway, desktop changes or production enforcement in this sprint.

- [ ] Prepare an isolated PostgreSQL database and test accounts for a regular user, a complimentary tester and an existing subscriber. Verify the database target before migrating. Both the [migration runner](server/scripts/migrate.js) and [test helpers](server/test/helpers.js) load `server/.env`.
- [ ] Add the next numbered SQL migration after `003` for plans, wallets, grants and the ledger. Include foreign keys, unique source IDs, expiry indexes and nonnegative balance constraints. Do not edit previously applied migrations.
- [ ] Implement wallet creation for existing and new users, grant issuance, reservation, consumption, release, expiry and reversal. Use a controllable clock in automated tests.
- [ ] Add authenticated read-only balance and ledger routes. Seed the example pack and trial only in test fixtures. No public endpoint for arbitrary credit issuance.
- [ ] Test an empty database and an upgrade from Phase 2. Re-run migrations to verify they skip applied files. Run migration commands only against the verified isolated database.

**Done when** a new wallet starts at zero, a single grant adds 10,800 seconds, a repeated grant adds zero, and the worked example ends at 12,600 seconds. Concurrent spending cannot overdraw the balance. Test mixed expiry, rollback on database failure, ledger reconciliation and cross-account denial. Existing Phase 2 account behaviour remains unchanged.

### Sprint 3B

**Goal — complete a purchase with no money and no Razorpay credentials.**

- [ ] Add order snapshots, provider selection, payment attempts and unique order references. Distinguish failed attempts from a final order outcome.
- [ ] Serve a plan list and hosted mock checkout. Restrict simulation to authorized testers in isolated environments. Use a metered tester outside `FREE_ACCESS_EMAILS`.
- [ ] Connect checkout retries to the original order. Handle interrupted provider order creation without blindly opening a second order.
- [ ] Implement one shared confirmation transaction. Prevent credit duplication across simultaneous events. Keep unsuccessful events retryable.
- [ ] Add trial eligibility and one-time grants if approved. Keep the legacy subscription handler available for earlier orders.

**Done when** a mock ₹1,000 confirmation adds exactly 180 minutes, even after repeated clicks, repeated events or a restart. Pending, cancelled, failed and mismatched payments grant nothing. Closing checkout and returning later shows the correct state. Production rejects mock mode and simulation requests.

### Sprint 3C

**Goal — charge exactly once for each active interval.**

- [ ] Persist session state and grant allocations. Enforce one active session per user in PostgreSQL, including simultaneous starts on two servers.
- [ ] Prototype a 15-second heartbeat with up to 30 seconds reserved ahead. Cap authorization at the available balance and grant expiry. Renew only after settling confirmed elapsed time using server timestamps.
- [ ] Make pause, resume and end safe to retry. On normal pause or end, settle the final interval and release unused time. Prevent stale heartbeats from reopening ended sessions.
- [ ] On missed heartbeats, revoke access at the deadline and release unused reservations. Run cleanup on startup, periodically and when the user reconnects. Resolve laptop sleep, logout, device transfer and server restart.
- [ ] Allow top-ups during an active session. A top-up after exhaustion requires an explicit restart.

**Done when** 20 active minutes, 10 paused minutes and 25 more active minutes consume exactly 45 minutes. A 12-second balance cannot authorize 30 seconds. Verify a crash, clock change, duplicate heartbeat, expiry, two devices and a server restart without negative balances or double deductions.

### Sprint 3D

**Goal — enforce the same access policy on every managed feature.**

- [ ] Centralize account status, complimentary access, legacy subscription coverage, session ownership and deadline checks. Distinguish eligibility to start from permission to send a managed request.
- [ ] Enforce the policy on [text and image requests](server/src/routes/ai.js), [speech creation](server/src/routes/speech.js), WebSocket connection, ongoing audio, and automatic answers. Stop active streams and release provider resources on pause, exhaustion, suspension or termination.
- [ ] Renew or reconnect the speech transport independently of the paid session. Keep one charge across the existing 15-minute speech lifetime.
- [ ] Review [provider selection](src/services/provider-manager.js) and [desktop session handling](src/main/application-controller.js). Require explicit consent to switch to personal keys. Keep free local features available.
- [ ] Track request and provider counts separately. Replace or disclose the monthly cap and apply fair request-rate and concurrency limits.

**Done when** 30 minutes of simultaneous chat, screenshots and speech consume exactly 30 minutes, including a speech reconnect. Direct API calls without a valid session fail. A paused or exhausted account cannot continue through an open socket. Complimentary and BYOK users retain their agreed access.

### Sprint 3E

**Goal — make time, cost and controls visible to the user.**

- [ ] Connect [IPC handlers](src/main/ipc-handlers.js), [preload](preload.js), [main window](src/ui/main-window.js) and [Settings](src/ui/settings-window.js) to the billing APIs. Clear cached data and session credentials on account change.
- [ ] Show available time, **Start session** and **Buy credits** before starting. During use show compact remaining time, elapsed active time, **Pause**, **Resume** and **End session**. Distinguish microphone mute from billing pause.
- [ ] Add **Account → Billing & Credits** with purchased, remaining, consumed, reserved and expiring time, pack comparison, top-ups, payment status, history and support. Keep top-up visible for paying accounts.
- [ ] Open checkout in the browser. Refresh on return, poll pending orders for a bounded period and offer manual refresh. Display clear failure, cancellation, pending and retry states.
- [ ] Show discreet warnings at 30, 15, 5 and 1 minute as thresholds are crossed. At zero show a recharge action. Avoid repeated alerts on reconnect. Explain connection loss and allow safe session recovery.

**Done when** a test user can sign in, buy a pack, see the balance, start, pause, resume, top up and end from the desktop. Verify zero balance, short trial, account switching and offline behaviour. Check Windows, macOS and Linux layouts and keyboard controls.

### Sprint 3F

**Goal — let customers explain every charge and balance change.**

- [ ] Add payment history with order reference, purchase date, plan, amount, status, refunds and downloadable receipt. Clearly label mock receipts. Generate invoices under the approved billing policy.
- [ ] Add usage history with session start, end, pauses and time charged. Provide a ledger view for trials, purchases, consumption, expiry, refunds and compensation.
- [ ] Show support contacts and copyable references. Plan opt-in reminders for expiring credit and transactional email for receipts and refunds.
- [ ] Restrict downloads to the owner or authorized staff. Exclude prompts, screenshots, transcripts, audio and credentials from billing records.

**Done when** payment totals, session history and wallet balance reconcile after purchases, pauses, expirations and reversals. Another user cannot read a receipt or session by changing its ID.

### Sprint 3G

**Goal — resolve support issues without manual database edits.**

- [ ] Build a protected admin area with server-enforced roles for read-only support, credit adjustments, finance and plan management. Require a reason for every change.
- [ ] Search by email, account ID or order ID. Show payments, grants, active sessions and account restrictions. Support session termination, suspension, correction and compensation.
- [ ] Add plan revisions, enable or disable offers, and report changes without rewriting historical orders. Keep pricing changes separate from credit adjustments.
- [ ] Implement mock refunds, partial refund review and disputes. Reserve affected unspent credits while pending, reverse the approved amount once on confirmation and release the hold if rejected. Escalate already-spent credits for review.
- [ ] Record actor, time, reason, affected account, original reference and outcome. Never mark complimentary credits as paid revenue.

**Done when** an authorized operator can trace a purchase, compensate a user, resolve a stuck session and process a simulated refund. Repeated refund events do not deduct twice. Ordinary users cannot access admin actions.

### Sprint 3H

**Goal — validate reliability, economics and customer communication before real payments.**

- [ ] Add reconciliation for pending payments, failed events, duplicate attempts, stale reservations and ledger discrepancies. Alert on paid orders without grants, abnormal spend and repeated confirmation failures.
- [ ] Measure speech seconds, model tokens, images, request volume, failures and estimated cost per session. Track active users, paying users, active sessions, revenue, refunds, outstanding time and estimated margin. Separate mock activity from real revenue.
- [ ] Run a three-hour simulated session and a representative long-running integration test. Include network loss, provider downtime, database failure, server restarts, simultaneous purchases and device changes. Test backup restoration and audit reconciliation.
- [ ] Review storage and log retention, access controls, rate limits and secret handling. Keep client-facing errors free of sensitive details.
- [ ] Update [website pricing](webapp/index.html), metadata, onboarding, checkout and release copy together. Explain time consumption, validity, trial conditions, personal-key mode, refunds, cancellation, limits, privacy, support and invoice availability. Review applicable business and tax requirements before launch.

**Economics check.** ₹1,000 for three hours is about ₹333.33 gross per sold hour before expenses. Measure Azure speech, OpenAI or Gemini text and image usage, hosting, database, gateway fees, applicable taxes and refunds. Compare typical and heavy-use sessions before approving prices.

**Done when** an operator can detect and recover a missing grant or stuck session without manual SQL, the three-hour scenario reconciles, and someone has reviewed measured costs and launch copy. This is the last sprint that can be completed without Razorpay keys.

### Sprint 3I

**Goal — prove the integration in Razorpay test mode.**

- [ ] Configure test credentials and a staging webhook at `/v1/webhooks/razorpay`. Reuse the [Razorpay client](server/src/billing/razorpay.js) and raw-body handling in [the Express app](server/src/app.js).
- [ ] Connect the provider interface to real test orders, hosted Checkout, server-side signature verification, status lookup and refunds. Keep API secrets out of Electron and browser code.
- [ ] Validate webhook signatures against the raw request body and use `x-razorpay-event-id` for delivery tracking. Independently deduplicate the purchase grant. Handle `payment.captured` and `order.paid` in either order.
- [ ] Verify the stored order, provider payment ID, captured status, amount, currency, environment and owner before crediting. Reconcile missing webhooks through authenticated provider status checks. An authorized but uncaptured payment earns no credits.
- [ ] Exercise rejection, delayed success, checkout dismissal, invalid signature, mismatched values, repeated delivery, failed processing followed by retry, refunds and receipt generation.

**Done when** the same tests that passed in mock mode pass through Razorpay test mode with no real money or production credit changes. A gateway switch requires no desktop rebuild.

**Provider references.** Use the official [Checkout integration guide](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps/), [webhook validation guide](https://razorpay.com/docs/webhooks/validate-test/) and [test and live key setup](https://razorpay.com/docs/payments/dashboard/account-settings/api-keys/).

### Sprint 3J

**Goal — release paid access gradually while protecting existing customers.**

- [ ] Review legacy subscribers, complimentary accounts, in-flight orders and old desktop clients. Back up the database and verify restoration. Keep separate controls for opening checkout and enforcing paid sessions.
- [ ] Deploy additive migrations and a compatible API first. Keep mock routes unavailable in production. Release the compatible desktop app as a soft update and pilot with restricted, metered accounts.
- [ ] Verify Windows, Linux and both Mac architectures, including an actual upgrade and full session. Confirm support and refund procedures. Configure live keys, webhook and monitoring only after launch approval.
- [ ] Confirm a separately authorized live purchase, credit grant and receipt before widening availability. Monitor failed orders, missing grants, provider costs and disconnects.
- [ ] If older clients cannot safely enforce paid sessions, follow the [release guide](DEPLOY.md). Use `[hard-update]` on the tagged release commit only for a deliberate mandatory rollout. Verify all downloads first. If `RAILWAY_TOKEN` is absent, follow the workflow summary and manually raise `MIN_CLIENT_VERSION` after verification.
- [ ] Verify supported clients can use the paid flow and unsupported clients receive the intended update notice. Check that app updates, account access and recharge remain reachable.

**Rollback.** Disable new purchases first. Continue receiving and reconciling payments already in flight. Stop billing affected sessions, release unused reservations and preserve order, grant and audit history. Restore the last compatible access policy and API before lowering any minimum version. Never switch production to mock or discard financial records to recover.

**Done when** production orders, grants, session consumption and refunds reconcile, customers can view their history, and the team has rehearsed rollback.

## Working agreement for every sprint

- [ ] Record the chosen policies, dependencies and deferred decisions. Keep changes within the current sprint.
- [ ] Add automated tests for the acceptance criteria and repeat the relevant earlier regression checks. Use synthetic accounts and a separate database. Verify the target before running `npm --prefix server run migrate` or `npm --prefix server test`.
- [ ] Run `npm test` for desktop changes and `npm run test:hard-update` for changes to access, speech or update behaviour. Record which checks used simulations and which used real devices.
- [ ] Update this plan, the relevant configuration examples and [deployment notes](DEPLOY.md). Record a commit or pull request, test evidence, known limitations and the next step.

### Sprint completion record

| Sprint | Status | Evidence and remaining work |
|---|---|---|
| 3A | Next | Confirm wallet rules and prepare an isolated database |
| 3B | Planned | Mock checkout |
| 3C | Planned | Session accounting |
| 3D | Planned | Managed feature enforcement |
| 3E | Planned | Desktop experience |
| 3F | Planned | Customer records |
| 3G | Planned | Admin and refunds |
| 3H | Planned | Readiness and cost review |
| 3I | Waiting for test credentials and 3H | Gateway validation |
| 3J | Waiting for launch approval and 3I | Live rollout |
