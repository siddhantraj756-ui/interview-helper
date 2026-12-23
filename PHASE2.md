# OpenCluely Phase 2 — Implementation record

**Baseline** · v1.0.33 on main at `ce2a3d7` · [Phase 3 sprint backlog](PHASE3.md#sprint-backlog)

**Core desktop and managed services are implemented. Paid access is not signed off.** A complimentary tester can use managed AI without completing a purchase, so tester success cannot establish that checkout works. The last production check reported a healthy API and database, configured authentication, AI and Azure speech, and Razorpay disabled.

This file records what Phase 2 delivered and the evidence behind it. [PHASE3.md](PHASE3.md) owns the remaining tasks, acceptance tests and release decisions. Update the sprint checklists there. The [original plan at the audit baseline](https://github.com/siddhantraj756-ui/interview-helper/blob/ce2a3d7773b3fc0de39f618d468cca35aa009605/PHASE2.md) preserves the original diagrams and requirements.

## Original build steps

| Step | Status | Evidence and scope |
|---|---|---|
| 1. Mode selection and paywall | Partial | [Onboarding](onboarding.html) offers sign-in or personal keys. [Settings](src/ui/settings-window.js) shows account and plan status and a Subscribe button for signed-in users without access. A persistent choice when both modes are available moves to [3E](PHASE3.md#sprint-3e). |
| 2. API and PostgreSQL | Implemented | [Express API](server/src/app.js), [health checks](server/src/routes/health.js) and [migrations](server/migrations) cover users, auth handoffs, subscriptions, payments, webhook events and monthly usage. Deployment isolation needs separate evidence. |
| 3. Desktop login | Implemented with expiry checks outstanding | [Clerk handoff](server/src/routes/auth.js), callback or polling, [desktop credentials](src/services/credential-store.js), [account refresh and logout](src/services/auth.service.js) and [profile APIs](server/src/routes/me.js) exist. See A7 below. |
| 4. Payment and subscription | Partial | [Checkout](server/src/routes/billing.js), [Razorpay client](server/src/billing/razorpay.js), [signed webhook handling](server/src/routes/webhooks.js) and [subscription activation](server/src/billing/service.js) exist. Payment validation, recovery and expiry still need work. |
| 5. Managed streaming | Implemented | [Managed AI](server/src/routes/ai.js) streams text and image responses. [Cloud speech](server/src/speech/pipeline.js) connects Azure recognition to automatic answers. |
| 6. Desktop routing | Implemented with automatic selection | [ProviderManager](src/services/provider-manager.js) prefers eligible managed access and can fall back to personal keys on authentication or entitlement errors. [Speech routing](src/main/application-controller.js) supports cloud and local paths. |
| 7. Monthly request limit | Implemented | [Usage service](server/src/usage/service.js) counts managed answers per user and UTC month. The default is 500 requests. Over-limit AI requests return HTTP 429 with `CREDITS_INSUFFICIENT`. This counter does not track purchased seconds. |
| 8. Staging payment dry-run | Pending | No verified Razorpay payment-to-access result. [3I](PHASE3.md#sprint-3i) will exercise the prepaid flow with test keys and check legacy compatibility where applicable. |

## What runs where

| Path | Current behaviour |
|---|---|
| Personal keys (BYOK) | Login is optional. The desktop uses personal OpenAI or Gemini credentials directly. Local Whisper runs on device. Personal Azure speech uses the user's provider account. |
| Managed chat and images | The API authenticates the user and checks access before calling the platform provider. Managed image analysis sends the selected image to the API. |
| Managed speech | The desktop captures audio and sends it over an authenticated WebSocket to the API for Azure recognition and optional AI answers. Cloud speech is implemented. Billing by elapsed time belongs to Phase 3. |
| Purchase | The server supplies one configured plan. The audit observed ₹499 for 30 days. Desktop checkout opens in a browser and asks the user to refresh. The intended activation signal is a verified payment event. |
| Data and credentials | The API owns PostgreSQL access. Electron uses OS-backed credential storage. Desktop routing and installer exclusions are code evidence only. See [3H](PHASE3.md#sprint-3h) for package, log and infrastructure verification. |

### Existing API contracts

| Purpose | Routes |
|---|---|
| Liveness and database readiness | `GET /healthz` and `GET /health`. Check the degraded flag as well as HTTP status. |
| Identity and access | `GET /v1/me` and `GET /v1/me/entitlements` |
| Legacy plan and subscription | `GET /v1/billing/plan` and `GET /v1/billing/subscription` |
| Checkout and confirmation | `POST /v1/billing/checkout`, `GET /billing/pay/:paymentId` and `POST /v1/webhooks/razorpay` |
| Managed chat and screenshots | `GET /v1/ai/status` and `POST /v1/ai/responses` |
| Managed speech | `GET /v1/speech/status`, `POST /v1/speech/sessions` and WebSocket `/v1/speech/ws` |

## Verification record

### Sprint A manual product matrix

A1–A6 were marked passed in the original test record. Those results are historical. They have not been repeated for every subsequent release. A7 and A8 remain open until their linked acceptance checks pass.

| ID | Scenario | Recorded result |
|---|---|---|
| A1 | Signed-out personal keys, local speech and typed chat | Passed |
| A2 | API unavailable during login or refresh, clear error without hanging | Passed |
| A3 | Complimentary tester login and managed account status | Passed |
| A4 | Managed text answer streams and displays the correct mode | Passed |
| A5 | Cloud transcription and automatic managed answer | Passed |
| A6 | Sign out to personal keys, sign in again to managed access | Passed |
| A7 | Expired desktop authentication during chat or speech | Pending · [3D access handling](PHASE3.md#sprint-3d) and [3E desktop verification](PHASE3.md#sprint-3e) |
| A8 | Signed-in regular account with no plan or trial | Pending · [3D access handling](PHASE3.md#sprint-3d) and [3E desktop verification](PHASE3.md#sprint-3e) |

### Sprint B — Automated coverage

All five planned test files exist. This inventory records coverage, not a fresh test run. The server tests can write to the database. Follow the [isolated test setup](PHASE3.md#sprint-3a) before running them.

| Test | Covers |
|---|---|
| [Access](server/test/access.test.js) | Complimentary access and managed flags |
| [AI entitlement](server/test/ai-entitlement.test.js) | Denial for a user without access |
| [Usage](server/test/usage.test.js) | Monthly cap and error response |
| [Handoff](server/test/handoff.test.js) | Login handoff creation, polling and consumption |
| [Webhooks](server/test/webhook.test.js) | Signature checks and duplicate events. The duplicate HTTP test uses a non-activating event. It does not prove payment activation or recovery. |

## Outstanding requirements and their owners

| Finding | Phase 3 owner and disposition |
|---|---|
| [Subscription lookup](server/src/users/service.js) checks status without enforcing `period_end`. | [3A](PHASE3.md#sprint-3a) inventories legacy data and tests boundaries. [3D](PHASE3.md#sprint-3d) enforces eligibility wherever legacy access remains. |
| The desktop defaults to a [30-day session](server/src/auth/desktop-session.js). Account refresh can retain a rejected token. | [3D](PHASE3.md#sprint-3d) resolves session lifetime and invalidation. [3E](PHASE3.md#sprint-3e) completes A7. |
| Automatic provider selection, basic purchase prompts and manual refresh leave gaps for regular accounts. | [3D](PHASE3.md#sprint-3d) protects both paths. [3E](PHASE3.md#sprint-3e) owns explicit choice, sign-in, pack purchase, refresh and A8. [3F](PHASE3.md#sprint-3f) owns history and receipts. |
| Payment and order matching, retries after failure, concurrent confirmations and delayed delivery need stronger checks. | [3B](PHASE3.md#sprint-3b) owns shared confirmation rules. [3H](PHASE3.md#sprint-3h) owns reconciliation. [3I](PHASE3.md#sprint-3i) proves the real test integration. |
| Separate environments, database restrictions, installer contents and log privacy require evidence. | [3A](PHASE3.md#sprint-3a) isolates tests. [3H](PHASE3.md#sprint-3h) audits infrastructure and artifacts. [3J](PHASE3.md#sprint-3j) checks the production release. |
| [Website](webapp/index.html) advertises the legacy plan and links to download. | [3H](PHASE3.md#sprint-3h) aligns pricing and the route to desktop billing. The original requirement allowed a link or a page. A second customer portal is unnecessary for the desktop flow. |

### Scope decisions

- Keep past purchases and outstanding orders on their promised terms. New prepaid purchases grant seconds. Do not build a separate recurring subscription or renewal flow for the old offer.
- Keep personal keys on the device and preserve account-free use. Sending personal keys through the platform API has no requirement in the prepaid design.
- Keep one API and PostgreSQL. Revisit queues, Redis, multi-region hosting or dedicated workers if measured reliability or load requires them.
- The original plan listed managed speech both inside and outside scope. The shipped implementation and A5 settle that question. Reuse the existing speech path and meter the shared session in [3C](PHASE3.md#sprint-3c) and [3D](PHASE3.md#sprint-3d).
