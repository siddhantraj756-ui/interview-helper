# OpenCluely Phase 2 API

Minimal Node.js backend for accounts, subscriptions, and (later) managed AI.

## Setup

```bash
cd server
cp .env.example .env
# Use the Neon Dev DATABASE_URL and development Clerk keys on Git dev
npm install
npm run dev
```

API: `http://localhost:8787`  
Health: `http://localhost:8787/health`  
Desktop login page: `http://localhost:8787/auth/desktop`

## Clerk login

1. Create an application at [dashboard.clerk.com](https://dashboard.clerk.com).
2. Copy **Publishable key** and **Secret key** into `server/.env`.
3. Restart the API, open Settings in Electron → **Log in**.
4. Finish Google sign-in in the browser tab opened by the app.

## Free tester access

```env
FREE_ACCESS_EMAILS=siddhant.raj756@gmail.com
```

That email gets managed-AI entitlement without Razorpay.

## Razorpay billing

1. Create keys in Razorpay Dashboard (test mode is fine).
2. Add to `server/.env`:

```env
RAZORPAY_KEY_ID=rzp_test_...
RAZORPAY_KEY_SECRET=...
RAZORPAY_WEBHOOK_SECRET=...
PLAN_PRICE_PAISE=49900
```

3. Webhook URL (for local use ngrok/cloudflared): `https://YOUR_HOST/v1/webhooks/razorpay`
   Subscribe to `payment.captured` (and optionally `order.paid`).
4. In the app: **Subscribe** opens `/billing/pay/:id`. After payment, click **Refresh**.

Electron API base (optional):

```env
OPENCLUELY_API_URL=http://127.0.0.1:8787
```

## Managed AI proxy

For subscribed / tester users, Electron calls:

`POST /v1/ai/responses` (SSE)

Add at least one platform key in `server/.env`:

```env
OPENAI_API_KEY=sk-...
# or
GEMINI_API_KEY=...
MANAGED_MONTHLY_REQUEST_LIMIT=500
```

- Entitled users → managed proxy  
- Everyone else → existing BYOK local keys

## Managed cloud speech (Azure STT → LLM)

Entitled users can stream 16 kHz mono PCM over WebSocket. The server runs Azure Speech, then (by default) managed LLM with the skill system prompt.

```env
AZURE_SPEECH_KEY=...
AZURE_SPEECH_REGION=eastus
```

API:

- `GET /v1/speech/status` — entitlement + Azure configured?
- `POST /v1/speech/sessions` — create session (`prompt`, `history`, `skill`, `autoRespond`)
- `WS /v1/speech/ws?sessionId=...` receives binary PCM and returns JSON events (`interim`, `final`, `llm_delta`, `llm_done`). Desktop 1.0.31 and later send `Authorization: Bearer <token>` and `X-OpenCluely-Version` in the upgrade headers on the same API host.

The preceding session request checks the desktop version. Legacy clients
through 1.0.30 sent the token in the WebSocket query without version headers.
That handshake is accepted only while `MIN_CLIENT_VERSION` is below 1.0.31.
See the [rollout and local tests](../DEPLOY.md#test-the-1031-hard-update-locally)
before changing the minimum.

Electron: logged-in entitled accounts use cloud speech automatically; otherwise local Whisper / BYOK Azure. Set `OPENCLUELY_CLOUD_SPEECH=0` to force local. Set `OPENCLUELY_CLOUD_SPEECH_AUTO_LLM=0` for STT-only (Submit still uses managed AI).

## Phase 3A wallet

API startup runs [pending migrations](../DEPLOY.md#database-changes-from-dev-to-production)
before listening. [Migration 004](migrations/004_credit_wallets.sql) creates empty wallets for existing
and new users. There are no default plans, trials or automatic charges.

Both routes require a bearer token and use the authenticated account only.

| Request | Response |
|---|---|
| `GET /v1/credits` | `availableSeconds`, `reservedSeconds`, `revision` and nullable `nextExpiry` |
| `GET /v1/credits/ledger?limit=25` | Newest entries first. Pass `nextCursor` as `before` for the next page. Limit is 1–100. |

Clients cannot issue credits. The [wallet service](src/credits/service.js)
settles expired grants on access. Internal writers use `apply(userId, operation)`
with a stable operation ID and positive integer seconds. Use a globally unique
source ID per source type for a grant. Consume or release against the original
reservation operation ID. A reversal targets available time on a specific grant.
When passing an open transaction as the third argument, the caller owns commit
and rollback and must roll back on any error.

### Isolated database tests

Run `npm --prefix server test` from the repository root with Docker running.
The runner starts a disposable PostgreSQL 16 container on a random loopback
port, tests a Phase 2 upgrade and a fresh install, and removes the container
afterward. It needs no hosted database or payment credentials. The standalone
migration command uses the configured database and is separate from the tests.

## Scripts

| Command | Purpose |
|---------|---------|
| `npm run migrate` | Apply SQL migrations |
| `npm run db:ping` | Test database connection |
| `npm run dev` | Start API with file watch |
| `npm start` | Start API |
| `npm test` | API and wallet tests in disposable PostgreSQL (requires Docker) |
| `npm run smoke` | Unauthenticated contract smoke check |

## Notes

- Electron and the marketing site never connect to Postgres.
- Razorpay and managed AI come after login works end to end.
