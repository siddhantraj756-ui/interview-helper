# OpenCluely Phase 3 — Prepaid time, payments and credit management

**Planning baseline** · v1.0.33 · **In progress** · [3E — Desktop purchasing, timer and warnings](#sprint-3e) · **Implementation** · 4 of 10 sprints complete

A customer buys three hours, uses 45 minutes of managed speech, chat and screenshots together, and has **2h 15m** left. They can use that balance on another day or device. Opening Settings, signing in and buying more time cost nothing.

**Start here.** Implement one sprint at a time. Check off its tasks, run its acceptance tests and record the evidence before moving on. A completed sprint does not automatically authorize a production deployment or a change to the minimum app version.

| Sprint | Deliverable | Depends on | Razorpay credentials |
|---|---|---|---|
| [3A](#sprint-3a) | Wallet, plan catalogue and credit ledger | Phase 2 accounts and PostgreSQL | None |
| [3B](#sprint-3b) | Razorpay test checkout and confirmation | 3A | Test keys and test webhook secret |
| [3C](#sprint-3c) | Timed sessions and crash recovery | 3A, test purchases from 3B | None |
| [3D](#sprint-3d) | Enforce access across managed features | 3C | None |
| [3E](#sprint-3e) | Desktop purchasing, timer and warnings | 3B–3D | Reuse test integration |
| [3F](#sprint-3f) | Payment history, usage history and receipts | 3E | None |
| [3G](#sprint-3g) | Admin tools and refunds | 3F | Test keys for refunds |
| [3H](#sprint-3h) | Reliability, cost tracking and launch preparation | 3A–3G | None |
| [3I](#sprint-3i) | Razorpay staging verification | 3H | Test keys and test webhook secret |
| [3J](#sprint-3j) | Production rollout and rollback verification | 3I | Live keys and live webhook secret |

## Product decisions to confirm

The example prices and policies below are **proposals**. Use them as test fixtures until approved. Keep plan data on the server so prices and validity can change without a desktop release.

| Example pack | Price | Active time | Validity from grant |
|---|---:|---:|---:|
| Starter | ₹399 | 1 hour | 30 days |
| Professional | ₹1,000 | 3 hours | 60 days |
| Premium | ₹1,799 | 6 hours | 90 days |
| Ultimate | ₹2,999 | 12 hours | 180 days |

- [ ] **Before publishing packs** approve the provisional 3A rules. Each grant retains its own expiry, top-ups do not extend previous grants, and spending uses earliest expiry then oldest grant. Non-expiring grants come last.
- [x] **3B decision.** Keep automatic trials disabled. New wallets start at zero. Signing in never grants minutes. Preserve complimentary access through `FREE_ACCESS_EMAILS` independently of purchased credits. Test only one Professional pack at ₹1,000 for 180 minutes with 60 days of validity and no renewal.
- [ ] **Before publishing prices** approve the live catalogue and tax treatment. Revisit trials only after session metering and access enforcement are verified, with explicit eligibility, cost limits and duplicate prevention. Keep trial offers out of the app and website until approved.
- [ ] **Before 3C** approve the charging rules below, including silence, disconnects, expiry during a session and outages.
- [x] **Legacy orders.** The 3A inventory found none to convert. Preserve complimentary access and any subsequent valid legacy rights through their original end dates. Repeat inventory before cutover.
- [x] **3D test policy.** Complimentary and current paid subscriptions take priority. Retain and disclose the configured monthly answer cap.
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

The [Phase 2 implementation record](PHASE2.md) lists delivered features, historical test results and [outstanding requirements](PHASE2.md#outstanding-requirements-and-their-owners). This file is the single checklist for future work. Each sprint must satisfy both its checkboxes and its **Done when** criteria. Record evidence in the [completion table](#sprint-completion-record).

**Transition rule.** Keep personal keys local and preserve account-free use. Keep the existing API and PostgreSQL. New purchases use prepaid packs. Preserve valid legacy rights without creating a second renewal system. If no legacy purchases or orders exist, document that finding and avoid building an unused activation path. Never leave an unguarded legacy checkout or entitlement route available.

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
| `PAYMENT_PROVIDER=razorpay_test` | Isolated integration environment | Use Razorpay test orders, Checkout, signatures, webhooks and refunds. |
| `PAYMENT_PROVIDER=razorpay_live` | Production after sign-off | Use live credentials and verified events. Disable test checkout. |
| Missing, invalid or incomplete configuration | Any environment | Disable new checkout with a clear error. Preserve existing balances and account access. Never grant credits without confirmation. |

Use Razorpay test mode for checkout from 3B onward. Keep deterministic fixtures for automated tests only. No dummy checkout or bypass endpoint. A desktop flag, URL parameter or unverified success callback must never authorize credits.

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

- [x] The [test runner](server/scripts/test-postgres.js) creates disposable local PostgreSQL databases for clean installs and upgrades. It verifies the target and runs tests with isolated credentials. [Synthetic accounts](server/test/credits.test.js) cover regular, complimentary and legacy users. Test tokens are rejected outside test mode.
- [x] **Read-only inventory.** The database configured for the audit had three accounts, two matches to the local complimentary list, zero subscriptions, zero payments or pending orders, zero paid records with missing dates and zero unresolved webhook events. No legacy conversion is needed for this snapshot. Preserve complimentary access. Recheck target data before cutover and honor any intervening purchases.
- [x] Added [subscription fixtures](server/test/credits.test.js) for before, at and after expiry, past-due, cancelled and complimentary access. The current status-only policy still accepts stale active rows. Fix and invert the regression expectation in [3D](#sprint-3d) before enabling paid access.
- [x] Add the next numbered SQL migration after `003` for plans, wallets, grants and the ledger. Include foreign keys, unique source IDs, expiry indexes and nonnegative balance constraints. Do not edit previously applied migrations.
- [x] Implement wallet creation for existing and new users, grant issuance, reservation, consumption, release, expiry and reversal. Use a controllable clock in automated tests.
- [x] Add authenticated read-only balance and ledger routes. Seed the example pack and trial only in test fixtures. No public endpoint for arbitrary credit issuance.
- [x] Test an empty database and an upgrade from Phase 2. Re-run migrations to verify they skip applied files. Run migration commands only against the verified isolated database.

**Done when** a new wallet starts at zero, a single grant adds 10,800 seconds, a repeated grant adds zero, and the worked example ends at 12,600 seconds. Concurrent spending cannot overdraw the balance. Test mixed expiry, rollback on database failure, ledger reconciliation and cross-account denial. Existing Phase 2 account behaviour remains unchanged.

### Sprint 3B

**Goal — complete a purchase through Razorpay test mode without moving money.**

- [x] Add order snapshots, provider selection, payment attempts and unique order references. Distinguish failed attempts from a final order outcome.
- [x] Extend the [existing Razorpay integration](server/src/billing/razorpay.js) for test orders, hosted Checkout, verified callbacks, captured payment confirmation and status lookup. Use the same database transaction for payment status and wallet issuance. Keep credentials in the isolated server environment only.
- [x] Serve the plan list and test checkout. Verify signed events against the raw body and track `x-razorpay-event-id`.
- [x] Verify a real Razorpay Test Mode checkout and webhook for a regular account on isolated Neon Dev through zrok. Repeat on the deployed staging service during the staging dry-run. [Setup and test steps](server/README.md#razorpay-billing).
- [x] Connect checkout retries to the original order. Handle interrupted provider order creation without blindly opening a second order.
- [x] Match the stored order, account, provider, mode, captured payment, amount and currency before granting access. Use the stored product revision and duration even if terms change. Reject conflicting references and unauthorized or incomplete payments. The client supplies the plan ID and retry identifier only.
- [x] Implement one shared confirmation transaction with a unique fulfillment per order and provider payment. Track received, processing, failed and processed events. A recorded event alone does not prove success. Retry failed or interrupted processing without granting twice. Test a database failure between receipt and fulfillment followed by redelivery, concurrent events for one order, and duplicate checkout requests.
- [x] Keep trials disabled. [Account tests](server/test/credits.test.js) verify first and repeat sign-ins issue no grants, the paid catalogue excludes the trial fixture, and complimentary accounts retain managed access with zero minutes.
- [x] Neon Dev has zero pending legacy orders and zero mixed orders. The validated prepaid order constraint requires a null subscription ID. Repeat the legacy inventory before production cutover and preserve original terms for any outstanding orders.

#### Sprint 3B verification

Use the same regular test account on Neon Dev. Check Razorpay Test Mode against the wallet and ledger after each step. The amounts below are cumulative for this test run.

- [x] **First purchase.** ₹1,000 captured once. One purchase grant added 10,800 seconds (180 minutes).
- [x] **Top-up.** A distinct ₹1,000 order added one more grant of 10,800 seconds. Both Razorpay receipts and captured payment IDs match Dev. Wallet and ledger agree at 21,600 seconds (360 minutes), with zero reserved.
- [x] **Failed attempts followed by success.** Razorpay recorded four failures and one capture on the second order. Only the capture has a matching paid reference and the order has one grant.
- [x] **Concurrent confirmation on Dev.** Rechecked the first paid order twice concurrently against Razorpay. Both calls returned paid. Wallet revision stayed at 2 with two total purchase grants and 360 minutes. No webhook delivery was involved.
- [x] **Isolated server checks.** All 37 tests passed, including production and live key rejection, invalid signatures, amount mismatch, interrupted order creation, transaction rollback, concurrent confirmation and duplicate webhook delivery. Gateway responses in these tests are simulated.
- [x] **Repeated refresh.** The tester confirmed both purchases and 360 minutes after three refreshes. Neon Dev still showed two grants, 21,600 seconds in the wallet and ledger, and no reservations.
- [x] **Restart after purchase.** The tester reported 360 minutes after reopening. The running desktop process started after both captures. Neon Dev still showed 21,600 seconds and two grants.
- [x] **Pending order.** The third order matched its provider receipt, had zero attempts and ₹0 captured. No grant was created. The wallet and ledger remained at 360 minutes.
- [x] **Cancel before payment.** The tester closed checkout and refreshed. The same third order remained pending in Dev and created in Razorpay, with zero attempts, ₹0 captured and no grant. Desktop, wallet and ledger all showed 360 minutes. No seconds were reserved.
- [x] **Resume after cancellation.** Reopening checkout in the same desktop session reused pending order `da3764e3…`. The Razorpay receipt matched. Dev still had three orders, two grants and 360 minutes. No payment attempts or captures occurred on the reopened order.
- [x] **Balance after reported failure.** After the tester selected Failure and refreshed, order `da3764e3…` was still pending in Dev. Razorpay showed ₹0 paid. There was no grant for this order. The desktop, wallet and ledger agreed at 360 minutes with zero reserved.
- [x] **Failure without completion.** Repeated the third checkout in Razorpay Test Mode and selected Failure in the demo bank. Checkout displayed a decline. Razorpay reported one failed ₹1,000 attempt, order status `attempted` and ₹0 paid. Dev kept the order pending for retry, issued no grant and retained 360 minutes.
- [x] **Local failure webhook and duplicate delivery.** Before delivery, Dev had no attempt for this order. Sent a locally signed `payment.failed` test event referencing the actual failed payment twice to the loopback API. The handler verified the payment with Razorpay. Both requests returned 200 and the second was marked duplicate. Dev recorded one processed event and one matching failed attempt. Wallet and ledger stayed at 21,600 seconds with two grants and zero reserved. Public Razorpay delivery remains unverified.
- [x] **Isolated listener.** Verified the zrok 2.0.12 Windows download checksum and started the [Dev listener](server/scripts/dev-webhook.js) on loopback port 8788 with Neon Dev. Login, account and checkout routes returned 404. An unsigned webhook returned 400.
- [x] **Automated recovery.** All 39 isolated server tests passed. With the checkout API stopped, the listener accepted a simulated signed `order.paid`, identified a replay and processed a later `payment.captured` for the same order. After restart, the disposable database showed one grant and 10,800 seconds. This test uses simulated provider responses.
- [x] **Public tunnel.** Enabled zrok and shared only the Dev listener on port 8788. Public probes returned 404 for the root, account and checkout paths and 400 for unsigned webhook POSTs. Razorpay Test Mode registered the HTTPS endpoint with a secret for `payment.authorized`, `payment.failed`, `payment.captured` and `order.paid`.
- [x] **Webhook recovery.** With Electron and the main API offline, served the existing pending order through a temporary GET-only local checkout, so browser confirmation could not grant time. Razorpay Test Mode captured ₹1,000 on the third order. The zrok listener verified and processed signed `payment.authorized`, `payment.captured` and `order.paid` events. One new 10,800-second grant raised the balance from 360 to 540 minutes.
- [x] **Public replay and restart.** Sent locally signed replays referencing that capture to the public URL with the original event ID and then a fresh ID. Both returned 200. The first was marked duplicate. After restarting the API and launching Electron, the wallet service and Dev ledger showed 32,400 seconds, zero reserved, three grants in total and one ledger row for this purchase. These retries were generated locally, separate from the original provider deliveries.

**Done when** a Razorpay test ₹1,000 confirmation adds exactly 180 minutes, even after repeated clicks, repeated events or a restart. Pending, cancelled, failed and mismatched payments grant nothing. Closing checkout and returning later shows the correct state. Production rejects test payments.

### Sprint 3C

**Goal — charge exactly once for each active interval.**

- [x] Persist session state and grant allocations. Enforce one open session per user with a wallet lock and partial unique index in [migration 006](server/migrations/006_usage_sessions.sql). Concurrent independent service instances tested against PostgreSQL.
- [x] Prototype a 15-second heartbeat with up to 30 seconds reserved ahead. Cap authorization at available grant time and expiry. [Session service](server/src/usage/sessions.js) uses server time, carries fractional seconds, settles confirmed time and releases unused holds.
- [x] Retry start by session UUID and other actions by revision. [Integration tests](server/test/usage-sessions.test.js) confirm 20 active minutes, 10 paused and 25 active consume 2,700 seconds. Stale heartbeats cannot reopen ended sessions.
- [x] Stop session authorization at the deadline. Release unconfirmed holds on startup, periodic sweep and reconnect. Verified stale leases, restart, clock rollback and device transfer in disposable PostgreSQL. Desktop requests pause on suspend, ends on logout or quit, and stops renewing after a failed pause. Physical sleep and multi-machine testing remain in the staging dry-run.
- [x] Allow top-ups during an active session. Verified a 12-second cap, continued spending from a second grant and explicit restart after exhaustion.
- [x] Verify the [desktop test controls](src/ui/session-panel.js) and toolbar badge against the session API. Show pack terms, pending checkout and top-up alongside the test timer. Keep metering separate from the 3D access rollout.

**Prototype boundaries.** Only the test environment exposes this timer. The server measures active time even in silence. Short final holds allow up to two seconds for the confirming request to arrive, with elapsed time capped at the original deadline. The 15-second cleanup task releases missed holds after that grace period. An explicit resume can move a paused session to another device. For a new device when the first is active, pause there or wait for timeout. Production charging rules, provider availability checks and outage handling still need approval and integration with 3D.

**Reproduction.** Run `npm --prefix server test` and `npm run test:session-ui` with Docker running. The [Windows Electron check](server/scripts/preview-session.js) uses real IPC, local HTTP and disposable PostgreSQL with simulated Razorpay responses, browser handoffs and updater actions. Run `npm test` and `npm run test:hard-update` for desktop and update regressions. No Neon credits are consumed by these checks.

**Done when** 20 active minutes, 10 paused minutes and 25 more active minutes consume exactly 45 minutes. A 12-second balance cannot authorize 30 seconds. Verify a crash, clock change, duplicate heartbeat, expiry, two devices and a server restart without negative balances or double deductions.

#### Sprint 3C verification

- [x] Account buttons — Buy and Reopen reused one order. Refresh displayed three hours after capture and preserved the running session. Refresh session recovered after a simulated request failure. Login, sign-out and update button routing passed. Sprint 3D adds automatic Managed routing to this timer.

- [x] Neon Dev already recorded migration 006. Two migration runs skipped it safely. Verified the primary key, unique open-session index, deadline and history indexes.
- [x] Disposable PostgreSQL with an accelerated clock — 20 active + 10 paused + 25 active minutes debited 2,700 seconds exactly. Duplicate start, heartbeat, pause, resume and end left 8,100 seconds available and zero held. All 46 server tests passed.
- [x] Isolated Neon Dev schema — two concurrent device IDs produced one winner. Pause and explicit resume transferred ownership. The previous device and another account could not change the session.
- [x] Isolated Neon Dev schema — a 12-second balance authorized exactly 12 seconds. Fractional intervals, an active top-up, exhaustion and explicit restart passed.
- [x] Isolated Neon Dev schema — a grant expiring in 9 seconds stopped at its deadline. The newer 75-second grant remained intact until the next interval, then ended with 71 seconds after 4 seconds of use.
- [x] Isolated Neon Dev schema with a controlled clock — missed heartbeats, clock rollback, fresh service cleanup and reconnect released all holds. Only the confirmed 15 seconds were spent.
- [x] Isolated Neon Dev schema with real server time — stopped the test API process after 13 confirmed seconds, waited past the deadline and started a fresh process with startup cleanup. Reconnect showed no open session and 107 of 120 seconds available. A late heartbeat left the balance unchanged.
- [x] Windows Electron against disposable PostgreSQL — zero balance, top-up, start, toolbar badge, live heartbeat, pause, resume, end and sign-out passed with zero outstanding holds. All 91 desktop tests passed.

### Sprint 3D

**Goal — enforce the same access policy on every managed feature.**

- [x] Verify [Sprint 3C on dev](https://github.com/siddhantraj756-ui/interview-helper/commit/8ecdd445e4cc5f63d6ce7b9888d07b2e5f0337b3).
- [x] Account Refresh shows a spinner, disables duplicate clicks, timestamps successful reads and offers Retry on failure. Verified in Electron with simulated payment capture and connection failure.
- [x] Restrict legacy subscription lookup and shared entitlements to the current paid interval. Tested start, expiry, stale active status and complimentary access. 46 server and 91 desktop tests passed.

- [x] **Legacy expiry.** Where subscription access remains, fix [the user access check](server/src/users/service.js). Require an active status and a valid current paid period. Deny expired access even if status still says active. Test the 3A fixtures through the account, subscription, AI and speech paths. Recheck ongoing streams at expiry and keep complimentary access distinct. Do not silently start spending prepaid seconds.
- [x] **A7 — automatic desktop sign-in renewal.** Access tokens last at most an hour. Renew five minutes early by default, on launch or wake when due, and before authenticated requests. Require a fresh browser sign-in for existing installations to enroll. Each login lasts at most 30 days and depends on the original Clerk session remaining active.
  - [x] Migration 007 stores hashed renewal credentials and deadlines. The desktop uses encrypted OS storage, stages the replacement before rotating, and shares one renewal across concurrent requests. Online logout revokes the login. Offline logout clears the device but cannot confirm server revocation.
  - [x] Test automatic scheduling, concurrent calls, provider outage, a lost response followed by restart, stale replies after account changes and replay with a different replacement.
  - [x] On disposable PostgreSQL, shorten the login deadline and keep one speech socket open through renewal with a concurrent heartbeat and account refresh. Verify unchanged session and device, one usage row, exact consumed seconds deducted and no remaining hold after Stop. Verify logout, suspension and absolute expiry deny renewal.
  - [x] Local regression run passed 100 desktop tests, 55 server tests, 21 update checks and the Electron session preview. Mocked Clerk checks covered outages, revoked or missing sessions and mismatched users.
  - [x] Applied 007_desktop_logins.sql on Neon Dev through the guarded migration runner. Migrations 001–006 were already present.
  - [x] Confirmed one migration record and three indexes on Neon Dev. Used an isolated complimentary identity with simulated Clerk, AI and speech providers. Verified handoff, desktop polling, account lookup, hashed credential storage, Managed chat and speech connection through the local API.
  - [x] Neon Dev timed check with a 60-second access token. The desktop timer renewed once without input, rotated the stored digest on the same login and extended its deadline. After natural expiry the old token returned 401, the new token retained the same account, chat answered and the original speech socket accepted audio data.
  - [x] Recreated the desktop auth service using retained credentials. Confirmed account recovery, logout, deletion of the login, rejection of the renewed access token and closure of the speech connection. Rolled back the test transaction and verified no temporary user, login or handoff remained. The migration stayed committed.
  - [x] Reran 14 desktop auth and usage checks. Separately verified paid heartbeat, speech continuity, session ownership and wallet settlement on disposable PostgreSQL. No real credits used.
  - [x] 24 Dec 2026, Neon Dev. Confirmed a fresh active Clerk desktop login with a renewal digest, a 30-day maximum login window and an initial access deadline of 15:33:23 IST. Enrollment alone does not prove the timer fired.
  - [x] Live Clerk recovery on Neon Dev. The later desktop login enrolled at 15:02 IST persisted across restart. Its original access token expired at 16:02:26 IST while the desktop was offline. The app recovered the same login after launch at 16:15 IST and Neon recorded additional automatic rotations with the original maximum login deadline.
  - [x] Live desktop, Clerk, Managed AI, Azure speech and Neon Dev with a two-minute access token. The app rotated the credential on the same login. The expired token returned 401. Chat completed before and after expiry, seven heartbeats succeeded and the original speech connection accepted silent PCM frames through expiry. A regression test verifies that a sliced Node buffer supplies only its audio bytes to the Azure SDK.
  - [x] Verified the three live test sessions ended with 10, 116 and 129 seconds consumed. Combined test usage was 255 seconds. The wallet showed 31,806 seconds available and zero held. A separate 137-second session accounts for the rest of the change from the initial balance.
  - [x] Restored the default access lifetime on the local Dev backend. At 17:56 IST Neon recorded another rotation for the same login, with a new access deadline of 18:55:50 IST.
  - [x] Verified the default one-hour schedule on the live Dev desktop after restart. Neon recorded two successive rotations at 17:56:15 and 18:51:15 IST, 55 minutes apart. The access deadline advanced from 18:55:50 to 19:50:51 IST on the same login. This idle check used no credits. All 100 desktop and 56 server tests passed.
  - [ ] Confirm the production Clerk inactivity and maximum lifetimes before release. Extended outages may still interrupt billing when the paid lease expires.
- [x] **A8 — access.** With a signed-in non-tester who has no subscription, trial or balance, verify server denial for managed chat, images, speech and session creation. Account details, checkout and personal-key use must remain available.
- [x] Centralize account status, complimentary access, legacy subscription coverage, session ownership and deadline checks. Distinguish eligibility to start from permission to send a managed request.
- [x] Enforce the policy on [text and image requests](server/src/routes/ai.js), [speech creation](server/src/routes/speech.js), WebSocket connection, ongoing audio, and automatic answers. Stop active streams and release provider resources on pause, exhaustion, suspension or termination.
- [x] Renew or reconnect the speech transport independently of the paid session. Keep one charge across the existing 15-minute speech lifetime.
- [x] Review [provider selection](src/services/provider-manager.js) and [desktop session handling](src/main/application-controller.js). Require explicit consent to switch to personal keys. Keep free local features available.
- [x] Track request and provider counts separately. Replace or disclose the monthly cap and apply fair request-rate and concurrency limits.

#### Sprint 3D verification

- [x] Local results — 52 server tests, 92 desktop tests, 21 update checks and the Electron session preview passed. Open sockets closed on login and balance expiry. The expired login could not confirm another heartbeat. A freshly issued credential restored account access.
- [x] Run `npm --prefix server test`, `npm test`, `npm run test:hard-update` and `npm run test:session-ui`. Repeat with live provider credentials and packaged devices in staging (3I).

- [x] [Electron checks](server/scripts/preview-session.js) observed Managed on Start and Resume, Managed off on Pause and End, then BYOK after choosing **Use personal keys**. The provider test confirms denial does not trigger personal billing. Persistent preferences across restarts belong to 3E.
- [x] [API and WebSocket tests](server/test/managed-session.test.js) used disposable PostgreSQL, simulated provider responses and real HTTP and WebSocket connections. Covered zero balance, foreign devices, automatic speech answers, concurrent text and image requests, suspension, paused sockets and legacy expiry.
- [x] Accelerated 120 billing intervals of 15 seconds with a speech reconnect halfway through. The 3,600-second fixture retained 1,800 seconds including the hold. Successful periodic rechecks renew the speech connection without extending the paid deadline.
- [x] Stop local streams on session revocation. Recheck remote changes every two seconds and set a separate deadline timer. Abort upstream requests and stop recognizers on disconnect.
- [x] Disclose the configured answer cap (default 500/month). Each server process allows 30 starts per minute and three concurrent managed answer requests per account. Provider attempt counters are process-local. The monthly successful-answer counter remains in PostgreSQL.

**Done when** 30 minutes of simultaneous chat, screenshots and speech consume exactly 30 minutes, including a speech reconnect. Metered requests without a valid session fail. A paused or exhausted paid session cannot continue through an open socket. Valid legacy, complimentary and BYOK users retain their agreed access. A7 and A8 pass at the API level.

### Sprint 3E

**Goal — make time, cost and controls visible to the user.**

#### Sprint 3E verification

- [x] [Desktop routing regression](server/test/desktop-routing.test.js) sends chat while Start is pending, loses one heartbeat response and replays the same revision. Both answers used Managed. Pause blocked the request and an explicit switch settled the wallet before BYOK.
- [x] Isolated Neon Dev replay with simulated answers verified four managed chats, two automatic heartbeats, pause, resume and end. The 180-second fixture spent 43 seconds and retained 137 with zero held. A separate live managed-provider request registered once and left no hold. Both temporary schemas were removed.
- [x] Separate expired login from offline Retry. Preserve authorization when an incidental balance refresh fails and retain the session controls during a temporary account outage. Check recovered Start before switching to personal keys.

- [x] All 94 desktop tests passed. The Windows Electron preview verified two-pack selection, switching a complimentary account to personal keys, and a second account with zero time and no prior history. Browser authentication and payment capture were simulated.
- [x] Windows Electron loaded onboarding signed out, selected personal mode and opened simulated browser login for Managed. A simulated expired account response displayed the login prompt and sign-in restored the account.
- [x] The checkout page handled dismissal and enabled retry. An unsuccessful gateway attempt surfaced on Refresh with zero credit. A subsequent captured attempt on that order unlocked Start. The test used simulated Razorpay responses and disposable PostgreSQL.
- [x] The one-minute warning remained unchanged across a simulated disconnect and session refresh. All 21 update regression checks passed. The last Electron run used DOM assertions because screenshot capture was unavailable.
- [ ] Repeat A7 and A8 with a fresh packaged install. Repeat keyboard and layout checks on macOS and Linux.

- [x] Windows Electron verified the timer, active and paused controls, all four low-time thresholds with injected snapshots, connection recovery, and Enter on **Use my keys**. The open session settled before personal mode took effect. Selecting Managed while signed out invoked browser login.
- [x] All 52 server tests passed. The billing overview returned the buyer's paid order and expiry, an empty history for another account and HTTP 401 without authentication.

- [x] [Sprint 3D](https://github.com/siddhantraj756-ui/interview-helper/commit/36a3d18) pushed to dev only.
- [x] The Electron preview displayed 180 minutes and 60 days, then a simulated successful capture unlocked Start on browser focus without manual refresh. Billing showed the purchase, expiry date and paid order.
- [x] Recreating the desktop authentication service restored the saved preference. Changing accounts or API environments isolated preferences. An offline API returned promptly and retained the stored login.

#### Implementation checklist

- [x] **Mode choice.** Add a persistent **Use my keys** or **Managed** choice to onboarding and Settings, including when both modes are available. Selecting Managed while signed out prompts login. Switching away settles the paid session first. Never upload personal keys or silently switch who pays. Verify the selected mode after restart and account changes.
- [x] **A7 — desktop staging.** Verified silent renewal during chat and cloud speech, Clerk revocation, sign-in recovery and offline Retry using the Windows Electron test harness against temporary Railway staging. Packaged release and interactive sign-in checks remain in the release matrix.
  - [x] 28 Dec 2026, local Windows Electron with a separate fixture account and disposable PostgreSQL. Stopped the test HTTP server. Refresh returned to an enabled Retry button within the test timeout, and the account stayed signed in. Restarted the server on the same port and clicked Retry. Refresh returned and the API reported the same user ID.
  - [x] 28 Dec, temporary Railway staging. Deployed the dev API with an isolated PostgreSQL database and a deployment-only migration check scoped to the temporary environment, service and private database host. Migrations 001–007 and the database health check passed. Verified a separate Clerk test account through handoff, desktop polling and account lookup.
  - [x] Staging offline Retry. In an isolated Windows Electron test process, forced the staging API requests to fail locally. Refresh returned to Retry within the timeout. Sign out stayed visible, Log in stayed hidden, and retrying after restoring connectivity returned the same staging account ID.
  - [x] Revoked the designated test session through Clerk and confirmed Clerk returned revoked.
  - [x] At scheduled renewal, Electron cleared the revoked login and showed the expiry message and Log in button. The old bearer returned HTTP 401. Clicked Log in, completed the staging login page with a one-time Clerk test ticket in an isolated browser, and verified a new renewable credential and the original staging account ID.
  - [x] Staging continuity with a 90-second token. The separate complimentary test account received completed Managed chat responses before and after expiry. The access token rotated, account identity stayed the same and the original Azure speech connection remained ready and open with silent PCM and zero reported errors.
  - [x] Repeated revocation and browser recovery after the live session. Deleted the test user and verified Clerk returned 404. Deleted a7-staging-temp with its API and PostgreSQL service. Railway listed only production and the staging health URL returned 404.
- [x] **A8 — desktop.** Verified the purchase path, pack terms, BYOK routing, automatic first-purchase unlock and legacy validity in the Windows Electron harness using a separate zero-balance account.
  - [x] 28 Dec, isolated Windows Electron test with a new regular fixture account and disposable PostgreSQL. At zero seconds Start was disabled. Switched to BYOK and back to Managed. The offer displayed ₹1,000, 180 minutes and 60 days before checkout. The first Razorpay Test Mode order was pending with zero grants and zero reserved seconds.
  - [x] Cancelled Razorpay checkout with Yes, exit. The browser confirmed cancellation and offered retry. The order stayed pending, Razorpay listed zero attempts, the wallet stayed empty and Start stayed disabled.
  - [x] Selected Failure in Razorpay’s demo bank. Razorpay and payment_attempts recorded one failed ₹1,000 attempt. On window focus the desktop offered Reopen checkout, Start stayed disabled and the wallet had zero available or held seconds.
  - [x] Reopened the same order in Electron and chose Success at the demo bank. The browser confirmed the credit and desktop polling enabled Start test session without focus or manual refresh after payment. Both Razorpay and PostgreSQL showed one failed and one captured attempt of 100,000 paise on one paid order. One grant credited 10,800 seconds with zero reserved.
  - [x] Confirmed payment ownership, expiry 60 days from paid_at to millisecond precision, one purchase ledger entry of +10,800 seconds and no usage session. Refresh after automatic unlock kept one grant and the same balance.
  - [x] The Windows Electron regression test confirmed BYOK routing at zero balance and displayed the exact local end date for an active legacy plan. All 100 desktop and 56 server tests passed, including simulated webhook replay and duplicate fulfillment checks.
- [x] Connect [IPC handlers](src/main/ipc-handlers.js), [preload](preload.js), the [hub session panel](src/ui/session-panel.js) and [Settings](src/ui/settings-window.js) to the billing APIs. Clear cached data and session credentials on account change.
- [x] Show available time, **Start session** and **Buy credits** before starting. During use show compact remaining time, elapsed active time, **Pause**, **Resume** and **End session**. Distinguish microphone mute from billing pause.
- [x] Add **Account → Billing & Credits** with purchased, remaining, consumed, reserved and expiring time, pack comparison, top-ups, payment status, history and support guidance. Show the 20 latest orders. Keep top-up visible for paying accounts.
- [x] Open checkout in the browser. Refresh on return, poll pending orders for a bounded period and offer manual refresh. Display clear failure, cancellation, pending and retry states.
- [x] Show discreet warnings at 30, 15, 5 and 1 minute as thresholds are crossed. At zero show a recharge action. Avoid repeated alerts on reconnect. Explain connection loss and allow safe session recovery.

**Done when** a test user can sign in, buy a pack, see the balance, start, pause, resume, top up and end from the desktop. Verify zero balance, no trial offer, complimentary access, account switching and offline behaviour. Check Windows, macOS and Linux layouts and keyboard controls.

### Sprint 3F

**Goal — let customers explain every charge and balance change.**

- [x] Verify owner-only test payment history and receipt data including plan, order, purchase date, amount and paid/refunded status. Reject pending receipts, anonymous requests and another account's ID. Return only billing fields. Staff access waits for 3G roles.
- [x] Record pauses from migration 008 onwards, including ending while paused. Mark older sessions as incomplete. Verify session duration, credit changes, expiry and reversal across ledger pages. Temporary holds and releases leave total seconds unchanged.
- [x] Verify desktop payments, sessions and credit history, matching order and session references, receipt save and cancel, copy reference, support email and account switching.
- [ ] Confirm the customer-facing support inbox and set `BILLING_SUPPORT_EMAIL`. Until configured, direct users to their account administrator.
- [ ] Generate invoices once the seller details, numbering, tax treatment and invoice policy are approved. Test receipts are simulated. Partial refunds and provider-confirmed adjustments depend on 3G.
  - [x] **Decision 28 Dec 2026.** Keep labelled test receipts for now. Invoices wait for the approved seller details and tax policy before 3J.
- [x] Plan notifications. Default expiry reminders off. Obtain per-account consent, allow opt-out, check unspent seconds again before sending and deduplicate by grant and expiry. Send transactional receipt and refund notices only after confirmation to a verified address, once per payment or refund ID. Link to authenticated history. Retry transient delivery failures independently of credit changes. No mail sent in 3F.

**Local verification.** Disposable PostgreSQL, fresh and upgrade migrations, 57 server tests passed. A simulated 10,800-second purchase minus 15 seconds used and 10,785 reversed, plus 50 trial seconds that expired and 16 support seconds, left 16 seconds. Pauses of 60 and 12 seconds were uncharged. Refund status was seeded for display testing. No provider refund was issued.

**Desktop verification.** 100 desktop and 21 update tests passed. Windows Electron exercised the real API and a disposable database with simulated Razorpay capture, file picker and clipboard. Checked the saved receipt contents, rendered controls and account isolation. Screenshot capture was unavailable.

**Neon Dev verification · 28 Dec 2026**

- [x] Applied migration 008 on the verified Dev branch. All 11 existing sessions retained 728 charged seconds in total and were marked as missing historical pause data. Available credit stayed at 31,672 seconds with zero held. Production was untouched.
- [x] Compared four existing test orders with Razorpay. Three ₹1,000 captures matched the stored payment IDs, amounts and currency, with five failed attempts across those orders and no refunds. The fourth order was unpaid with no attempts.
- [x] Called the history and receipt handlers directly on Dev. Each paid order had one 10,800-second grant and a matching test receipt. The unpaid order had neither. An unrelated account ID returned no receipts or history via another owner's cursors.
- [x] Reconciled all 52 unique entries across four pages. Three grants totaled 32,400 seconds. The 49 deductions matched all 11 session totals individually, including one timeout. Remaining balance was 8h 47m 52s.
- [x] Simulated session transitions in a rolled-back transaction on Dev. Initial activation and heartbeat added no pauses. Resume closed a 60-second pause and ending while paused closed a 12-second pause. Verified no test rows remained.
- [x] Rendered the Dev history responses in an isolated Windows Electron billing panel at 405 px width. Verified 8:47:52 remaining, four order references, three receipt actions, the support fallback, 11 historical sessions with incomplete pause notices, one timeout, all four ledger pages, no horizontal overflow and clearing on sign-out. This replay used simulated desktop callbacks for copy and save. It did not use the installed app login or write customer receipts to disk.

**Done when** payment totals, session history and wallet balance reconcile after purchases, pauses, expirations and reversals. Another user cannot read a receipt or session by changing its ID.

### Sprint 3G

**Goal — resolve support issues without manual database edits.**

**Provisional test policy · 28 Dec 2026.** Used until the refund decision above is approved.

- Refund amounts map to time pro rata. Cumulative rounding returns exactly the purchased seconds on a full refund. Unspent time is held while the refund is pending.
- Spent time is never clawed back. A refund larger than the unspent share goes to review, and a second finance operator must approve it. The unrecovered seconds are recorded.
- Purchased time leaves a wallet only through a refund. Corrections apply to support, trial and promotion grants. One compensation can grant up to 12 hours.
- Operators cannot act on their own account. Roles are `support` (read-only), `credits`, `finance` and `plans`. They are granted only through `server/scripts/admin-role.js`, which records each change in the audit log.
- Disputes hold unspent time while open, reverse it when lost and release it when won or closed.

- [x] Build a protected admin area with server-enforced roles for read-only support, credit adjustments, finance and plan management. Require a reason for every change.
  - [x] [Operator API](server/src/routes/admin.js) and [page](server/src/routes/admin-page.js) at `/admin` with Clerk sign-in. Anonymous requests return 401. Accounts without a role, and roles without the needed permission, return 403 `ADMIN_FORBIDDEN`. Every change requires a 5–500 character reason and a request key. A repeated key returns the recorded outcome without acting again.
  - [x] Browser preview on disposable PostgreSQL. A customer token saw "no operator role". A support-only viewer saw payments, refunds, grants, sessions and the audit trail with no action forms, and a direct compensation request returned 403. A customer email containing an HTML tag rendered as text.
- [x] Search by email, account ID or order ID. Show payments, grants, active sessions and account restrictions. Support session termination, suspension, correction and compensation.
  - [x] Search matches an email prefix, account ID, payment ID, `order_` and `pay_` references. LIKE wildcards are escaped.
  - [x] Ending a session charges only confirmed time and releases the hold. An expired authorization charged nothing. Suspension ends the open session in the same transaction, and the customer gets 403 until restored. Corrections refuse purchase grants and cannot overdraw a grant.
- [x] Add plan revisions, enable or disable offers, and report changes without rewriting historical orders. Keep pricing changes separate from credit adjustments.
  - [x] A new revision is created disabled. Enabling it retires the other revisions of that code. Existing orders keep the revision, price, time and validity they were sold under. Plan changes need the `plans` role and are listed under `plan.` in the audit log.
- [x] Implement Razorpay test refunds, partial refund review and disputes. Reserve affected unspent credits while pending, reverse the approved amount once on confirmation and release the hold if rejected. Escalate already-spent credits for review.
  - [x] [Refund service](server/src/billing/refunds.js), simulated Razorpay. A ₹500 partial refund held 5,400 seconds. Its lost provider response was recovered by receipt with one provider call. Two webhooks and a status check reversed it once.
  - [x] After 2,000 seconds of use, the remaining ₹500 went to review with 3,400 seconds held. The requester could not approve it. Rejection released the hold, and a provider failure released it again. A second operator's approval reversed 3,400 seconds and recorded 2,000 as unrecovered. A late capture event for the refunded order granted nothing.
  - [x] A dashboard refund without a local request was recorded and reversed unspent time once. A won dispute released its hold. A lost dispute reversed once across replays.
- [x] Record actor, time, reason, affected account, original reference and outcome. Never mark complimentary credits as paid revenue.
  - [x] `admin_audit_logs` is append-only: updates and deletes raise errors. Provider outcomes are attributed to `razorpay`, and role changes to `cli:<user>`. The finance summary separates gross, refunds, lost disputes and net from complimentary seconds.

**Local verification.** 59 server tests passed, including the [admin](server/test/admin.test.js) and [refund](server/test/refunds.test.js) suites. Fresh and upgrade migrations confirm that no plans or roles are seeded. Removing the refund reversal made the refund test fail, which confirms the test checks it.

**Neon Dev verification · 28 Dec 2026.** Migration 009 applied. Fixture accounts only; no real customer account was touched. A Razorpay Test Mode checkout granted 10,800 seconds. An operator found the order by email, account ID, `order_` and `pay_` reference; the buyer got 403 on the admin API. A ₹500 refund held 5,400 seconds, and Razorpay processed `rfnd_UHPsuc29zlRAFh`, which reversed them. After 11 seconds of use, the remaining ₹500 went to review with 5,389 held. The requester's own approval returned `SECOND_APPROVER_REQUIRED`. A second finance operator approved it, and `rfnd_UHPtbkn9j4JEwv` reversed 5,389 seconds, recording 11 as unrecovered. Razorpay shows the payment fully refunded. Repeated status checks and a replayed capture changed nothing. A 900-second compensation, a 300-second correction, ending a live session and suspend/restore left wallet, grants and ledger at 590 seconds. Audit updates and deletes were rejected. Disputes and refund webhooks were not delivered to the local API, so they remain covered by the simulated tests.

**Done when** an authorized operator can trace a purchase, compensate a user, resolve a stuck session and process a Razorpay test refund. Repeated refund events do not deduct twice. Ordinary users cannot access admin actions.

#### Admin panel workflow review

Run `npm run test:admin-ui` with Docker. The Windows Electron test uses disposable PostgreSQL, synthetic logins and a simulated gateway. It does not change Dev accounts or issue real refunds.

- [x] Accounts. Verified customer denial, lookup by email, ID, order and payment reference, escaped text, empty results, opening and refreshing, required reasons, cancellation, session termination, suspend and restore. A cancelled suspension stays cancelled when the next action is confirmed immediately.
- [x] Credits. Granted ten minutes of support time and removed 120 seconds. Verified 480 seconds remained in the grant.
- [x] Plans. Created a ₹899.50 revision, activated it, verified the previous revision retired, disabled the new one and restored the original.
- [x] Operations. Opened a linked account, restored a missing grant, refunded a duplicate capture and released unowned holds.
- [x] Finance. Verified a ₹125 partial refund through Check status and a ₹1,000 request requiring independent approval. Rejected and resubmitted the request, confirmed the requester could not approve it, then verified the second operator's approval and ₹1,125 total refunded.
- [x] Reports and audit. Checked both date ranges, Refresh, finance totals, audit entries and support-only controls. The narrow desktop viewport had no page-level horizontal overflow.
- [x] Recovery. Refreshed issues, checked an authorized order against the simulated gateway, confirmed capture, ended an overdue session and verified the operations view returned to zero issues.
- [x] Retry safety. Simulated a lost response after a successful credit grant. Retrying the same form issued the grant once. A delayed Plans response did not reopen the tab after switching to Accounts.
- [x] Simulated sign-out failure, retried successfully and verified the operator identity and panel were cleared on reload. Reviewed desktop and narrow screenshots.
- [ ] Repeat sign-in and sign-out using hosted Clerk in staging. Verify refund and dispute delivery with Razorpay Test Mode during 3I.

### Sprint 3H

**Goal — validate reliability, economics and customer communication before real payments.**

- [x] Add reconciliation for pending payments, failed events, duplicate attempts, stale reservations and ledger discrepancies. Alert on paid orders without grants, abnormal spend and repeated confirmation failures.
  - [x] [Reconciliation](server/src/ops/reconcile.js) runs every five minutes while billing is configured. It re-checks pending orders with Razorpay on a widening interval and syncs unsettled refunds. It reports paid orders without time, purchase grants without a paid order, second captures, authorized but uncaptured payments, failed or stalled webhook events, unsettled refunds, refunds waiting for approval, sessions past their authorization, holds that no session or refund owns, wallet, grant and ledger mismatches, and unusual usage. Events that fail three times are critical.
  - [x] Each issue is alerted once when it opens or reopens: an `[alert]` log line and an optional `OPS_ALERT_WEBHOOK_URL` post with IDs only. Issues close automatically once fixed. Choose the alert destination before 3J.
  - [x] The Operations tab in `/admin` lists open issues. Finance can grant time for a paid order whose grant was lost, unless its validity has passed, ask Razorpay about a pending order, or refund a second capture in full. Credits can end a session past its authorization and release unowned holds. Every action requires a reason and is audited. A repeated request key acts once.
  - [x] A second capture on a fulfilled order is now recorded instead of failing the webhook. It never grants time. A failed refund of it reopens the issue.
  - [x] [Tests](server/test/ops.test.js) cover each check, the one-time alert, recovery and replay, the support role's 403 and refund retry. Removing the second-capture guard made the test fail. In a browser preview, an operator granted a lost purchase, refunded a second charge and released an unowned hold plus a stuck session, which closed all three issues with reasons recorded.
  - [x] Neon Dev: migration 010 applied. The first sweep found no issues across existing Dev data. An injected 120-second hold on a fixture account was detected, alerted once, released by an operator and closed on the next sweep. The balance was unchanged.
- [x] Measure speech seconds, model tokens, images, request volume, failures and estimated cost per session. Track active users, paying users, active sessions, revenue, refunds, outstanding time and estimated margin. Separate test activity from real revenue.
  - [x] Added migration 011 and [managed usage metering](server/src/usage/meter.js). Store aggregate counters per attempt, including separate fallback calls, with no prompts, audio or image content. Track OpenAI and Gemini streaming totals and Azure PCM duration.
  - [x] Verified [analytics](server/test/analytics.test.js) on disposable PostgreSQL with synthetic rates. A 1,000-input and 100-output token request including an image plus 1.5 seconds of audio cost ₹0.155. The wallet did not change. A failed request followed by Gemini fallback counted both attempts. Unknown rates or token totals suppress margin. A live-mode fixture was excluded from test sales.
  - [x] Verified Azure startup buffering, rejected connections, failed handshakes, duplicate shutdown and unpriced or unfinished calls. Only audio written to the recognizer counts. The update compatibility test uses a simulated meter and verifies two accepted connections.
  - [x] Verified finance-only reporting, support denial, test activity labeling, provider and session costs, the reporting period selector and Refresh. The Windows Electron preview used simulated providers and disposable PostgreSQL. Local checks passed with 62 server tests, 100 desktop tests and 21 update tests.
  - [x] Applied 011 to verified Neon Dev on 28 Dec 2026. Seven wallets retained 32,262 available seconds and zero held. No earlier sessions were assigned provider costs. The 30-day test report showed two buyers, ₹4,000 gross, ₹1,000 refunded and ₹3,000 net. Margin was withheld for this period because it predates tracking.
  - [x] Configured the Git-ignored local server environment for the owner's confirmed free tiers. Gemini 3.5 Flash-Lite input and output and Azure Speech are explicitly ₹0 while free. OpenAI is not configured. Rates are manual and must be updated before switching tiers.
  - [x] Ran one real Gemini prompt and streamed one second of synthetic silence to Azure in a temporary Dev session. Gemini reported 8 input and 1 output token. The session report matched both attempts with zero failures. The paid planning estimate of ₹0.026263182 matched an independent calculation. Replayed the counters with the final free rates and verified ₹0 cost, zero unpriced calls and no margin percentage when sales were zero. Rolled back test rows without using customer time.
  - [x] Verified the report against Dev payment, refund and wallet totals. A separate simulated image request with one million tokens each way and one hour of speech gave ₹353.012961 at planning rates. An unfinished call suppressed margin. Test sales are simulated and exclude real revenue.
  - **Paid planning only.** [Gemini 3.5 Flash-Lite standard](https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite) at $0.30 input and $2.50 output per million tokens converts to ₹27.868303 and ₹232.235858 using the [ECB reference rates](https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml) retrieved for 24 Dec 2026 (99.3505 INR / 1.0695 USD per EUR). [Azure Retail Prices](https://prices.azure.com/api/retail/prices?currencyCode='INR'&$filter=armRegionName%20eq%20'centralindia'%20and%20meterName%20eq%20'S1%20Speech%20To%20Text') listed ₹92.9088/hour for Central India S1 speech to text.
  - [ ] Before paid launch, compare representative usage against account billing records, including currency conversion and discounts. No invoice was verified. The estimate excludes fees, taxes and hosting.
- [ ] Run a three-hour simulated session and a representative long-running integration test. Include network loss, provider downtime, database failure, server restarts, simultaneous purchases and device changes. Test backup restoration and audit reconciliation.
  - [x] `npm run test:endurance:fast` passed in 44.3 seconds on disposable PostgreSQL. A unique empty test account received 10,800 support seconds. Advanced the server clock through 720 heartbeats, replayed 12 revisions and checked wallet, grants, session and ledger every simulated 15 minutes. Reached the 30, 15, 5 and 1 minute thresholds. Exhausted exactly at 10,800 seconds, with no outstanding hold. A new start was denied at zero.
  - [x] `npm run test:endurance:smoke` passed after fixing the test's renewal counter to use the original request path. The 45-second run used a shortened login lifetime, renewed once, completed three heartbeats and three chats including one image, metered 43 silent audio frames and stopped at zero. Further managed chat was denied and speech disconnected.
  - [x] Launched the independent three-hour run on 28 Dec 2026 at 18:37:51 IST using [the Windows launcher](server/scripts/start-endurance.ps1). The isolated test account connected, completed its first chat and reconciled 10,770 available plus 30 held seconds. Keep Windows awake and Docker running. The equivalent foreground command is `npm run test:endurance:real`.
  - [x] Reviewed the interrupted run in `dist/endurance/realtime-1798463269267/events.jsonl` on 29 Dec. On 28 Dec the connection lasted from 18:37:51 to the last recorded check at 19:18:51 IST (41 minutes). Windows logged a shutdown request at 19:18:57 (event 1074). Neither a pass nor an application failure was recorded.
  - [x] Verified 163 consecutive heartbeats (maximum gap 16.422 seconds), nine simulated chat responses and all 42 wallet checks. The last active snapshot reconciled 2,454 charged + 8,316 available + 30 reserved = 10,800 seconds. Ledger and grants both showed 8,346 seconds remaining. Peak sampled Node memory was 78 MB. The last reservation was still active when logging stopped.
  - [ ] Repeat the uninterrupted three-hour run. The first renewal was due at 19:32:50 IST, after shutdown. One-hour continuity, three renewals, low-balance thresholds, final provider totals, exhaustion and release of all holds remain unverified in real time. The run uses the desktop auth and session services, local API, disposable database and WebSocket. Clerk, Gemini and Azure are simulated.
- [ ] Complete deployment isolation and access review before gateway testing.
  - [x] On 29 December 2026, compared Neon branch and compute metadata with the local backend configuration. Dev and production have separate endpoints. The local server matches Dev only. Both branches reported branch protection disabled. No database settings or credentials were changed.
  - [x] Migration target tests reject unexpected remote targets, local access to production through the migration command and production migration outside the expected main deployment. No direct PostgreSQL connection or Neon URL found in desktop or website sources.
  - [x] Extended the migration target check to every new backend pool connection. A read-only Neon Dev ping passed. Mock branch identities tested local Dev, the expected production deployment, mismatched branches, incomplete Railway settings, unknown targets and unavailable identity. A real disposable PostgreSQL pool rejected production settings and recovered in local test mode. No production SQL ran.
  - [x] Checked Neon project membership and production role metadata. One project administrator and one password-authenticated role with an owner-style name were listed. This inventory does not establish effective SQL privileges. The separate permissions endpoint returned project not found.
  - [ ] Native branch protection remains off. Neon declined the production-only request on the current plan. Enable it when available and verify the setting again. The pool check prevents accidental backend misrouting but cannot protect against deletion in Neon or direct credential use.
  - [x] Tested [separate migration and API logins](DEPLOY.md#restricted-api-rollout) on disposable PostgreSQL 16. The migration owner applied SQL through 012 and issued repeatable grants. A dedicated API login passed account lookup, wallet grant, session start/pause/resume/end, pause history, audit insertion and request budget checks. PostgreSQL denied schema changes, role assignment, ledger deletion and audit edits. Startup rejected missing migrations, the owner login, excess admin permissions and an invalid mode.
  - [x] On 29 December 2026 verified Neon Dev before applying migration 012. Confirmed 12 migration records, the request_limits table and the claim_request function. A second run with the separate migration profile skipped all 12 files.
  - [x] Created the dedicated opencluely_api login on Dev and applied the explicit grants. Verified the pooled identity, schema history and permission checks. Switched the local backend to restricted mode. The direct migration credential is stored separately outside the repository. See [local Dev migration instructions](DEPLOY.md#local-restricted-dev).
  - [x] Started the normal backend on loopback without migrations. Health and liveness passed, test checkout was configured, the admin page loaded, plans and version responded, and unauthenticated account access returned 401.
  - [x] Using a temporary signed identity and rollback-only Neon Dev transactions, verified ordinary user access, admin denial (403), empty balance rejection (409), plan and billing history, audit insertion, request concurrency and wallet settlement. Start, heartbeat, pause, resume and end reconciled 10,786 available + 14 consumed + 0 held = 10,800 seconds.
  - [x] On the same restricted Dev login, simulated Razorpay responses for the ₹1,000 plan. Duplicate checkout reused one order, invalid signature returned 400, authorization alone left zero credit, then capture, webhook replay and callback produced one payment and one 10,800-second ledger grant. Verified rollback of both temporary accounts. No external charge or live webhook delivery.
  - [x] Repeated the local regression run with 104 desktop, 71 server and 22 update and speech tests plus Electron session and admin workflows. These used isolated data and simulated integrations. Live Clerk, provider calls and staging gateway delivery remain separate checks.
  - [ ] Review production grants, network access and hosted permissions before cutover. Check whether existing Dev and production roles share credentials and plan independent rotation. Confirm only the API and approved operational tools have access. Recreate staging for 3I and compare the deployed database targets, signing secrets, payment keys and webhook secrets before testing. The temporary A7 environment was removed.
- [ ] Complete public build and privacy review. Local checks on 29 December 2026 passed 103 desktop, 21 update and 65 server tests using disposable PostgreSQL for integration tests.
  - [x] Found two log files in an older local Windows archive. Restricted packaging to runtime files. Rebuilt Windows x64, Windows ia32 and Linux x64 unpacked applications locally. Each app.asar passed scripts/check-public-artifacts.js across 10,755 files. Website validation and scanning of 18 webapp files passed. Checks cover server files, logs, environment files, known local secret values and common credential patterns.
  - [x] Added pre-upload scans to the desktop release workflows. Verified workflow ordering and architecture coverage locally. The website and existing Windows x64, Windows ia32 and Linux x64 archives passed rescanning. Legacy standalone macOS tags without a scanner retain their prior behavior.
  - [ ] Inspect macOS arm64 and x64 on a Mac runner. Windows cannot build macOS packages. Run `node scripts/check-public-artifacts.js webapp <path-to-app.asar>` for each release build before publication. Check previously published artifacts separately.
  - [x] Synthetic OpenAI and Gemini requests verified provider hosts and header delivery for personal keys. Both Gemini HTTPS paths and managed Gemini omit the key from the URL. Managed fallback and personal-key consent tests passed.
  - [x] Synthetic diagnostic metadata, crash formatting, malformed HTTP bodies, managed chat and image failures, and Azure recognition errors passed privacy checks. Fixtures covered tokens, resume data, prompts, transcripts, audio and screenshots. Removed raw error bodies, login state and transcription payloads from the reviewed diagnostics. No live provider calls were needed.
  - [x] Reviewed desktop rotation settings. Application and error logs rotate at 20 MB with 14 and 30 day retention respectively. Exception and rejection files now have a 5 MiB limit with up to three files each. Verified per-user managed limits of three concurrent requests and 30 starts per 60 seconds per server process, including release, isolation and reset. Monthly usage cap tests passed.
  - [x] Verified migration 012 with two independent local connection pools. The shared rolling window enforces 30 managed starts per minute and three concurrent requests per user. Covered concurrent claims, repeat release, separate users, simulated stale slots and expiry. The API returned 429 for speech session creation, login handoff, exchange, renewal and polling at the configured thresholds.
  - [x] Verified one-time handoff consumption clears the stored token, stale handoffs, login records and request buckets are pruned, and database failures return generic health and rate-check responses. A failed limit check returns 503 before a provider call.
  - [x] Verified oversized speech messages close with code 1009 above 1 MiB. The final local checks passed 104 desktop, 71 server and 22 update and speech tests, plus desktop session and admin UI workflows.
  - [ ] Check real Railway replica behavior, proxy address sharing, hosted log retention, synthetic traffic and speech reconnects before launch. Shared request limits do not replicate the in-memory speech session. Confirm session affinity or implement shared routing before allowing multiple speech replicas.
- [ ] Complete release dependency review.
  - [x] On 29 December 2026 the initial npm audit on dev reported 17 desktop findings (2 critical, 9 high, 5 moderate, 1 low). Backend and website each had zero. After the changes, npm audit reported zero in all three directories. A clean desktop npm ci and npm ls --all passed. Deprecated transitive dependencies still produce warnings.
  - [x] Updated Electron from 29.4.6 to 43.10.1 to preserve Windows ia32 support, upgraded electron-builder to 26.18.0 and pinned patched dependency ranges for semver, tar and minimatch. Replaced the legacy Markdown dependency and bundled parser with Marked and DOMPurify. The Electron renderer test (npm run test:markdown) passed formatting, tables, code, link handling, media filtering and escaped fallback.
  - [x] Passed 103 desktop, 21 updater and 67 server tests. The Electron session and admin UI suites passed with disposable PostgreSQL. Windows x64, Windows ia32 and Linux x64 unpacked builds each passed the updated 10,729-file archive scan including required renderer dependencies.
  - [ ] Verify macOS builds, installers, installed upgrades and device audio capture on the upgraded runtime. Repeat npm audits on the release revision, review the dependency overrides and recheck GitHub alerts after merge. GitHub reported 73 alerts on the default branch during the dev-only push. This is a separate result from npm audit on dev.
- [ ] Complete the customer purchase journey. A separate customer web portal is outside scope.
  - [x] Align [website pricing](webapp/index.html), metadata, desktop onboarding, Billing & Credits, browser checkout and release instructions with the Neon Dev test offer. Professional costs ₹1,000 for 180 minutes, valid for 60 days from payment. Explain personal keys, time consumption, limits, no automatic trial, cancellation, payment recovery, privacy, refund review and test receipts.
  - [x] Verify local pricing and download navigation at 320, 390 and 1280 pixels. npm run test:pricing passed with sample Windows, Linux and macOS release assets, both Mac processor choices and a simulated release service outage. node scripts/validate-webapp.js passed.
  - [x] Verify the desktop purchase flow with disposable PostgreSQL and simulated Razorpay. npm run test:session-ui covered checkout terms, missing checkout library, dismissal, reopening the same pending order after pack retirement, confirmation, duplicate handling, 180 credited minutes, payment history and session use. Admin UI checks and 104 desktop, 71 server and 22 update tests passed.
  - [x] Checked the hosted staging pricing CTA and five actual v1.0.33 installer links. Windows, both macOS DMGs, Debian and AppImage returned HTTP 200. Verified the desktop purchase steps separately in the Windows harness against Railway with Razorpay Test. See Sprint 3I.
  - [ ] Repeat the journey from download through installation, interactive sign-in, checkout and support on packaged staging builds. Public v1.0.33 predates this change.
  - [ ] Before publishing live prices, approve the catalogue, billing support contact, cancellation and refund terms, invoice availability, business and tax requirements. Recheck the site, app, checkout and release copy against the live catalogue at cutover.

**Economics check.** ₹1,000 for three hours is about ₹333.33 gross per sold hour before expenses. Measure Azure speech, OpenAI or Gemini text and image usage, hosting, database, gateway fees, applicable taxes and refunds. Compare typical and heavy-use sessions before approving prices.

**Done when** an operator can detect and recover a missing grant or stuck session without manual SQL, the three-hour scenario reconciles, and someone has reviewed measured costs and launch copy.

### Sprint 3I

**Goal — prove the integration in Razorpay test mode.**

- [x] 29 Dec 2026, temporary Railway staging for dev `191999e`. Migrated isolated PostgreSQL through 012, removed the migration credential and verified database health with the restricted login. The hosted preview and catalogue agree on ₹1,000, 180 minutes and 60 days. A new Clerk test user completed handoff and polling. Windows Electron harness checked onboarding choices, blocked Start at zero balance, BYOK switching and reopening the same Razorpay Test payment. The harness supplied the login result after handoff and exited before payment.
- [x] Staging Razorpay Test webhook enabled with a secret. Cancelled checkout showed retry instructions. The simulated bank decline appeared as a failed attempt in the staging payment history before any manual refresh or status reconciliation request from the desktop. Razorpay showed one failed attempt, the original order remained pending and purchased time stayed at zero.
- [x] Retried the same ₹1,000 order in Razorpay Test netbanking with the desktop closed. Razorpay confirmed two attempts and one captured payment. OpenCluely confirmed 180 minutes. A staging database query verified one processed, signature-valid event each for payment.failed, payment.captured and order.paid, and one grant for 10,800 seconds.
- [x] Reopened the Windows Electron harness with a new login for the same user. The first receipt check timed out. Repeat checks passed including default settings. Verified three hours, expiry, payment history, copying the reference, cancelling and saving a test receipt, matching its order to Razorpay, the purchase ledger and Refresh. A paid session settled 3 seconds, leaving 10,797 seconds.
- [x] Independently signed a test replay using the captured payment references. Changing one byte returned INVALID_SIGNATURE (400). The original body succeeded, repeating its event ID returned duplicate and status refresh still showed only one grant.
- [x] Removed the test Clerk user and temporary Railway environment including PostgreSQL. Verified only production remained. Razorpay denied webhook deletion. Disabled the temporary Test webhook, replaced its secret and verified it was inactive.
- [ ] Retest receipt loading on a fresh packaged install. Confirm support routing once BILLING_SUPPORT_EMAIL is set. The first run used existing test credentials and a dedicated endpoint. See the follow-up run below for providers, refunds and recovery.

**Temporary Railway staging on dev `c80b714`**

- [x] Missing webhook and browser confirmation. Used two new zero-balance Clerk customers with isolated PostgreSQL, no staging webhook and a staging-only HTTP 503 on the browser confirmation route. Both Windows desktop checkouts opened Razorpay Test and both demo bank successes showed pending instructions. On one order, verified zero before recovery, then sent two concurrent authenticated refreshes. Both returned paid, with one grant of 10,800 seconds and zero held.
- [x] Recovered purchase to Managed providers. A single active session streamed three Gemini answer chunks and completed. Azure Speech returned the full synthetic sentence over the same lease with no reported errors. Ending released all holds and charged nine seconds once, leaving 10,791 seconds. No microphone or customer audio was used.
- [x] Partial refund on the used pack. Customer admin access failed with 403 and an excessive refund failed with 409. A finance operator requested ₹250 twice with the same key. Razorpay Test processed one refund. Sync reversed 2,700 seconds once, leaving 8,091 available and zero reserved in both admin and customer reads. Repeat sync returned processed.
- [x] Refund review and rejection. The remaining ₹750 represents 8,100 seconds. Because nine seconds were already consumed, the system held only the available 8,091 seconds for review. The original requester could not approve. A second finance operator rejected the request and all 8,091 seconds became available again.
- [x] Repeated the ₹750 request and approved it as a different finance operator. Enabled only refund.processed delivery, with no payment webhooks. Read-only polling observed processed before manual sync. Razorpay and admin showed ₹1,000 refunded in total, 8,091 seconds reversed on the second refund, and zero balance or holds. Repeat sync was safe.
- [x] After reversal, session creation returned CREDITS_INSUFFICIENT, chat and speech returned ENTITLEMENT_REQUIRED and refreshing the payment did not regrant credits. The staging admin account and finance report showed refunded status, ₹0 net and nine seconds consumed. The ledger summed to zero. The dashboard harness supplied a valid test finance login.
- [x] Windows desktop after refund. Start was disabled, the saved receipt said refunded and the ledger showed +3:00:00, −00:09, −45:00 and −2:14:51. A different customer received 404 for the order, receipt and refresh. Reviewed the checkout options and desktop sources for server-only Razorpay credentials.
- [x] Scheduled recovery on the untouched order. Razorpay showed captured while staging showed pending with zero grants. No customer status refresh, payment webhook or browser confirmation recovered this order. The staging sweep ran every 30 seconds with the normal ten-minute eligibility rule. Database timestamps showed exactly one 10,800-second grant after 610.092 seconds. An initial timing assertion mixed PC and server clocks, which differed by about 28 seconds. Comparing database timestamps passed.
- [x] Full refund of the untouched pack. One ₹1,000 refund reversed 10,800 seconds. The desktop showed a refunded receipt and disabled Start. Repeated sync and refresh left zero available and reserved. Both refunded users lost Managed access. Staging recorded two valid, processed refund.processed webhook events and no payment events.
- [x] Reconciled the staging database, customer ledgers, finance dashboard and Razorpay Test. Two grants totalled 21,600 seconds. Three processed refunds reversed 21,591 seconds. The remaining nine seconds were used, with no outstanding holds or wallet mismatches. Gross and refunds were both ₹2,000 and net sales ₹0. The scheduled check ran at order age 608 seconds.
- [x] Checked provider records. One Gemini response and one Azure transcription completed. The harness sent stop without flush:false and immediately closed its socket. The default flush of buffered text coincided with one cancelled Gemini attempt with no token totals. Session usage remained nine seconds. Provider-side billing for that attempt was not verified.
- [x] Restored the previously inactive Razorpay Test webhook to disabled with a new random secret. Deleted all four temporary Clerk users and removed the temporary Railway environment and database. Railway listed only production and the staging health endpoint returned 404.

**Windows x64 packaged checks from dev `3d24557`**

- [x] Built a separate QA copy with its own product name, app ID, protocol registration and loopback API URL. Checked all 10,729 archive files with the release scanner, zero findings. Disposable PostgreSQL migrated through 012 with one ₹1,000 test pack. This run does not certify production signing or the public callback scheme.

- [x] Installed the unsigned 1.0.33 x64 NSIS QA package per user on Windows 11 with silent setup. Installer exit 0, installed archive SHA-256 matched the scanned file. Desktop and Start menu shortcuts used the packaged owl icon. Start menu launch opened Welcome in a new profile and reached the local API.

- [x] Both shortcuts resolved to the installed 1.0.33 executable. The QA callback scheme points to the same file. A second launch exited and left the original onboarding process and one visible window. The package requested /version and /healthz successfully.

- [x] Installed archive in an Electron integration harness with isolated Windows encrypted storage. Verified signed-out personal-key selection, Managed selection, a fresh Clerk test session supplied via the handoff endpoint, actual desktop polling, zero-balance Start lock and reopening the same pending order. Completed one ₹1,000 Razorpay Test purchase after closing the harness. The restarted harness recovered the login and showed 3:00:00 with one paid order. Start switched to Managed. End settled two seconds and released the other 28 reserved seconds. The UI and database agreed on 10,798 available and zero held.

- [x] Exported a paid receipt after another relaunch. Forced the test profile renewal timer due and verified two concurrent requests returned the same rotated access token. Stopped the API, observed Retry while signed in and restarted it. Retry restored 2:59:58. Logout cleared local renewal data, returned 204 and left zero desktop login rows.
- [x] The separate Electron regression suite loaded installed app.asar renderer, IPC, preload and auth files. Covered simulated checkout and updater controls, expiry, reauthentication, legacy access, heartbeat, pause, resume, end, history and sign-out settlement. The live test checkout above used Razorpay Test.

- [x] Silent uninstall returned 0. Verified removal of the QA installation, both shortcuts and its Windows profile. Deleted the Clerk test account, stopped the API and removed the disposable database.
- [x] Resolved the stale QA callback after uninstall. See the installed checks below.
- [ ] Manually verify browser credential entry and pointer interaction with the protected Welcome window. Installed tests below used automated controls and a Clerk test handoff.

**Windows installed upgrade and callback cleanup**

- [x] Compiled the revised uninstall hook with NSIS and exercised a temporary per-user registry fixture. A different install path survived, the matching command survived update mode and a final uninstall removed the matching command. The fixture key was empty and removed.

- [x] 105 desktop tests passed, including the new Windows registry test. Installed 1.0.33 QA, confirmed the registered command belonged to the installed executable, then ran its silent uninstaller. Exit 0 and the callback key, installation directory and profile were gone. This also cleared the prior QA registration.

- [x] Reinstalled the isolated Windows QA package. Automated Get Started, Managed, browser launch, Clerk test handoff, desktop polling, Skip speech and Finish inside the installed app. Start was disabled at zero. Refresh unlocked Start after a 180-second test grant. Relaunch retained the account and displayed 03:00.

- [x] Reproduced an update check returning API version 0.1.0. Speech initialization replaced the native URL parser and discarded the feed path. Removed that override and verified the regression test plus the full desktop suite (106 passed).

- [x] Installed upgrade on Windows x64. The corrected 1.0.33 QA app detected a soft update, fell back to the full download without a blockmap and launched the installer through the app controls. 1.0.34 restarted automatically with the same login and 03:00 balance. Verified executable version, installed archive hash, both shortcuts, onboarding marker and callback command. Used unsigned test builds, isolated app identity, local feed and silent install. Public GitHub delivery and signed installer prompts remain untested.

- [x] In installed 1.0.34, the next check reported no update. Started Managed and played a synthetic phrase over Windows system audio. The desktop received a matching transcript and Azure usage recorded 237,568 bytes, completed. Ended after 9 seconds. The app showed 02:51 and isolated PostgreSQL confirmed 171 available, 0 reserved, 9 consumed and 0 held.

- [x] Sign out hid billing and reduced desktop logins from one to zero. Uninstalled upgraded 1.0.34 with exit 0. Confirmed removal of both shortcuts, QA callback, profile and install directory. Deleted the Clerk test user, stopped the local API and removed the disposable database.

- [ ] Repeat [3C recovery checks](#sprint-3c-verification) with physical sleep and wake, then two separate computers. Verify no charge during sleep, no overlapping active sessions and no outstanding holds after timeout. Confirm explicit resume transfers a paused session.

- [ ] **Phase 2 staging dry-run.** Use a signed-in regular account without any complimentary access. Complete a test payment from desktop checkout, close the app before confirmation, reopen it and verify one grant, the correct receipt, a paid session, a streamed answer and managed speech. Repeat a failed payment with a fresh zero-balance account and confirm no access. If legacy orders remain supported, separately verify a signed event activates only the original term and expiry ends it.
- [ ] Configure the deployed staging service with separate test credentials and its own webhook at `/v1/webhooks/razorpay`. Repeat the 3B recovery and replay checks with an account outside `FREE_ACCESS_EMAILS`. Verify the staging endpoint uses the original raw request body. The temporary Dev tunnel is only for local tests.
- [x] Verify the 3B checkout, confirmation and status lookup and the 3G refund flow together using Razorpay test credentials. Confirm secrets stay out of Electron and browser code.
- [ ] Validate webhook signatures against the raw request body and use `x-razorpay-event-id` for delivery tracking. Independently deduplicate the purchase grant. Handle `payment.captured` and `order.paid` in either order.
- [ ] Verify the stored order, provider payment ID, captured status, amount, currency, environment and owner before crediting. Reconcile missing webhooks through authenticated provider status checks. An authorized but uncaptured payment earns no credits.
- [ ] Exercise rejection, delayed success, checkout dismissal, invalid signature, mismatched values, repeated delivery, failed processing followed by retry, refunds and receipt generation.

**Done when** the full desktop-to-gateway suite passes in staging with no real money or production credit changes. A gateway switch requires no desktop rebuild.

**Provider references.** Use the official [Checkout integration guide](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps/), [webhook validation guide](https://razorpay.com/docs/webhooks/validate-test/) and [test and live key setup](https://razorpay.com/docs/payments/dashboard/account-settings/api-keys/).

### Sprint 3J

**Goal — release paid access gradually while protecting existing customers.**

- [ ] Re-run [A1–A8](PHASE2.md#sprint-a-manual-product-matrix) against the release candidate. Attach results for both account types and the actual packaged builds. Recheck production isolation, artifact exclusions, disabled test checkout and the 3I payment evidence before opening checkout. Publish the matching website offer and verify the desktop billing path.
- [ ] Review legacy subscribers, complimentary accounts, in-flight orders and old desktop clients. Back up the database and verify restoration. Keep separate controls for opening checkout and enforcing paid sessions.
- [ ] Deploy additive migrations and a compatible API first. Keep test checkout unavailable in production. Release the compatible desktop app as a soft update and pilot with restricted, metered accounts.
- [ ] Verify Windows, Linux and both Mac architectures, including an actual upgrade and full session. Confirm support and refund procedures. Configure live keys, webhook and monitoring only after launch approval.
- [ ] Confirm a separately authorized live purchase, credit grant and receipt before widening availability. Monitor failed orders, missing grants, provider costs and disconnects.
- [ ] If older clients cannot safely enforce paid sessions, follow the [release guide](DEPLOY.md). Use `[hard-update]` on the tagged release commit only for a deliberate mandatory rollout. Verify all downloads first. If `RAILWAY_TOKEN` is absent, follow the workflow summary and manually raise `MIN_CLIENT_VERSION` after verification.
- [ ] Verify supported clients can use the paid flow and unsupported clients receive the intended update notice. Check that app updates, account access and recharge remain reachable.

**Rollback.** Disable new purchases first. Continue receiving and reconciling payments already in flight. Stop billing affected sessions, release unused reservations and preserve order, grant and audit history. Restore the last compatible access policy and API before lowering any minimum version. Never switch production to test mode or discard financial records to recover.

**Done when** production orders, grants, session consumption and refunds reconcile, customers can view their history, and the team has rehearsed rollback.

## Working agreement for every sprint

- [ ] Record the chosen policies, dependencies and deferred decisions. Keep changes within the current sprint.
- [ ] Add acceptance tests and repeat relevant regression checks. Run `npm --prefix server test` with Docker running for disposable PostgreSQL. The standalone migration command targets the configured database and is unnecessary for these tests.
- [ ] Run `npm test` for desktop changes and `npm run test:hard-update` for changes to access, speech or update behaviour. Record which checks used simulations and which used real devices.
- [ ] Update this plan, the relevant configuration examples and [deployment notes](DEPLOY.md). Record a commit or pull request, test evidence, known limitations and the next step.

### Sprint completion record

| Sprint | Status | Evidence and remaining work |
|---|---|---|
| 3A | Verified on Neon Dev | [Migration 004](server/migrations/004_credit_wallets.sql), [wallet service](server/src/credits/service.js), [read routes](server/src/routes/credits.js) and [integration tests](server/test/credits.test.js). Fresh install, upgrade, repeat migration, concurrency, expiry, reconciliation, rollback and tenant isolation passed. 35 server tests, 88 desktop tests and 21 update checks passed locally. Verified [startup migrations](DEPLOY.md#database-changes-from-dev-to-production) and a second startup on Dev. Three empty wallets, no grants. Production migration pending the tested main deployment. |
| 3B | Verified on Neon Dev | [Commit 2c216e4](https://github.com/siddhantraj756-ui/interview-helper/commit/2c216e4ef85cd2141863ff694728c36254c143d8) · [Checkout and webhook results](#sprint-3b-verification). Three purchases, 540 minutes, one grant per order. Trials disabled. All 40 server tests passed. Repeat on deployed staging in 3I. |
| 3C | Prototype verified locally and on Neon Dev | [Verification results](#sprint-3c-verification) · 46 server tests, 91 desktop tests and 21 update checks passed. Both temporary schemas were removed. The original wallet retained 540 minutes with zero held. Physical sleep and two computers remain in [3I](#sprint-3i). |
| 3D | Verified locally | [Managed routing and enforcement](#sprint-3d-verification) · provider responses simulated. Staging checks remain in 3I. |
| 3E | In progress locally | Desktop experience |
| 3F | Dev checks passed, configuration pending | Migration 008 and existing Razorpay test purchases verified. 100 desktop, 21 update and 57 server tests plus the Electron preview passed before commit. Test receipts retained by decision. Confirm the public support inbox and approve the invoice policy. Provider refunds remain in 3G. |
| 3G | Dev checks passed, policy pending | Migration 009 and real Razorpay test refunds verified on Neon Dev, including second-approver review. 100 desktop, 21 update and 59 server tests plus the Electron preview passed. Approve the refund and dispute policy, grant production roles with `admin-role.js`, and check webhook-delivered refunds and disputes once a public test URL exists. |
| 3H | In progress | Neon Dev verified through 012. The local API uses the restricted Dev login. Dev checkout simulation, session settlement and shared request limits passed. Dev checks included live Gemini and Azure measurements, free-tier pricing and test analytics. Paid invoice comparison, alert destination, endurance and failure tests, deployed isolation, macOS artifact checks, hosted privacy review, packaged purchase verification and live terms remain. Local pricing and the simulated desktop purchase journey passed. |
| 3I | In progress | Staging purchase, Managed chat and speech, manual and scheduled recovery, and partial and full test refunds passed. Packaged, multi-device and remaining edge cases pending. |
| 3J | Waiting for launch approval and 3I | Live rollout |
