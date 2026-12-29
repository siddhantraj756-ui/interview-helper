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

1. In the Razorpay Dashboard select Test Mode and generate the test API key pair.
2. Edit the existing lines in the ignored `server/.env` on Dev only. Choose an independent signing secret for your test webhook. Keep both secrets out of the desktop app and Git.

```env
PAYMENT_PROVIDER=razorpay_test
RAZORPAY_KEY_ID=rzp_test_...
RAZORPAY_KEY_SECRET=...
RAZORPAY_WEBHOOK_SECRET=...
```

3. From the repo root on `dev`, run `npm --prefix server run dev`. Startup applies pending migrations. For a local browser keep `PUBLIC_API_URL=http://127.0.0.1:8787`. A public test webhook needs a separate HTTPS endpoint pointing to this same test API and database. Configure `https://YOUR_TEST_HOST/v1/webhooks/razorpay` in Test Mode with the same webhook secret and select `payment.captured`, `order.paid`, `payment.failed` and `payment.authorized`. Never use the production service.
4. For this sprint enable one paid test pack. Run this once in the Neon **Dev** SQL editor after migration. This example does not set production pricing.

```sql
INSERT INTO plans(code, revision, name, price_paise, seconds, validity_days, enabled)
SELECT 'professional', 1, 'Professional', 100000, 10800, 60, true
WHERE current_setting('neon.branch_id', true) = 'br-rapid-band-awy6rxkp'
  AND NOT EXISTS (SELECT 1 FROM plans WHERE enabled AND price_paise > 0)
ON CONFLICT (code, revision) DO NOTHING;
SELECT code, price_paise, seconds FROM plans WHERE enabled AND price_paise > 0;
```

5. In another PowerShell window at the repo root run `$env:OPENCLUELY_API_URL='http://127.0.0.1:8787'` then `npm start`. Sign in with a regular account outside `FREE_ACCESS_EMAILS` and check the starting balance under Settings. Select **Test checkout**. Verify ₹1,000 and 180 minutes before using Razorpay test payment details. Click **Refresh**. Expect 180 more minutes. This sprint only credits the wallet. Paid managed access comes later.
6. Verify successful webhook delivery in Test Mode. Retry delivery and restart the desktop app. Refresh and confirm the balance stays unchanged. Cancel a new checkout or simulate a failure and confirm no additional minutes. A local browser confirmation alone does not verify webhook delivery.

### Dev webhook through zrok

1. Use Git `dev` and start the local API once to migrate Neon Dev. Keep `PUBLIC_API_URL` local. This setup uses a separate listener which can receive webhooks even if the desktop app or the main API stops.
2. Install [zrok 2](https://zrok.io/) and enable your computer once. Keep the account token outside the repository.
3. Run `npm --prefix server run dev:webhook`. The listener checks the actual Neon branch and test credentials before it starts.
4. In another terminal run `zrok2 share public http://127.0.0.1:8788 --headless` using the installed executable path. Keep both processes running. Never share the desktop API port 8787.
5. Append `/v1/webhooks/razorpay` to the assigned HTTPS origin. Verify an unsigned JSON POST returns 400 with `INVALID_SIGNATURE` and `/v1/me` returns 404 before registering this URL in Razorpay Test Mode. Use the events and webhook secret described above.
6. Verify the payment, event and grant records before refreshing the desktop. Disable the test webhook before retiring the temporary URL. A new share can have a different URL.

On the Windows development PC, run these PowerShell commands in the second terminal to start the share and, in a third terminal, to find its assigned address again.

```powershell
& "$env:LOCALAPPDATA\OpenCluely-DevTools\zrok-2.0.12\zrok2.exe" share public http://127.0.0.1:8788 --headless --force-local
& "$env:LOCALAPPDATA\OpenCluely-DevTools\zrok-2.0.12\zrok2.exe" list shares --target 127.0.0.1:8788
```

For a recovery check, open a pending checkout in Razorpay Test Mode and wait for the demo bank. Quit Electron and stop only the desktop API on port 8787. Keep the listener and zrok running. Choose Success once in the demo bank. The browser may continue waiting for confirmation while the API is down. Verify a signed capture and one grant in Dev before restarting the API. Reopen Electron and check that the balance increased by the purchased duration once.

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

By default, API startup runs [pending migrations](../DEPLOY.md#database-changes-from-dev-to-production)
before listening. In [restricted mode](../DEPLOY.md#restricted-api-rollout), the API verifies migrations and grants before listening. A separate migration job applies SQL. [Migration 004](migrations/004_credit_wallets.sql) creates empty wallets for existing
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
| `npm run migrate` | Apply migrations with a migration login. For restricted Dev see [the separate migration command](../DEPLOY.md#local-restricted-dev). |
| `npm run db:ping` | Test database connection |
| `npm run dev` | Start API with file watch |
| `npm start` | Start API |
| `npm test` | API and wallet tests in disposable PostgreSQL (requires Docker) |
| `npm run smoke` | Unauthenticated contract smoke check |

## Notes

- Electron and the marketing site never connect to Postgres.
- Razorpay and managed AI come after login works end to end.
