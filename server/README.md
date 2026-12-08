# OpenCluely API

The desktop app must call this API over HTTPS. The function owns database access; the Electron renderer and packaged app never receive `DATABASE_URL`, Neon storage credentials, or the AI Gateway token.

## Local development

1. Put `DATABASE_URL` (pooled) and `DATABASE_URL_UNPOOLED` (direct) in the ignored project `.env` file. Neon Functions injects these automatically after deployment; the direct URL is only for migrations.
2. Run `npm run db:migrate` to apply the versioned SQL migration.
3. Link this checkout to the intended Neon project and run `npm run server:dev` (`neon dev`).
4. Configure `OPENAI_API_KEY`, `GEMINI_API_KEY`, `AZURE_SPEECH_KEY`, and `AZURE_SPEECH_REGION` as function secrets in Neon. For local `neon dev`, copy `server/.env.example` to the ignored `server/.env` file and set the values there; the API loads it separately from the desktop app's `.env`. Never put provider keys in the packaged Electron app.

Configure `NEON_AUTH_BASE_URL` and `NEON_AUTH_JWKS_URL` for the API, and set `OPENCLUELY_NEON_AUTH_BASE_URL` plus `OPENCLUELY_API_BASE_URL` in the desktop app's `.env`. These desktop values are public service URLs, not credentials. The account controls are in the desktop Settings window; an active subscription must be provisioned before cloud inference can run.

`GET /health/live` checks the function process. `GET /health/ready` checks its Postgres connection. Every `/v1/*` route requires a Neon Auth bearer token; the function verifies the JWT and maps the subject to an internal OpenCluely user.

## Current authenticated API

| Method and path | Purpose |
| --- | --- |
| `GET /v1/me` | Read the account and profile, creating an empty profile on first access. |
| `PATCH /v1/me` | Update `displayName`, `locale`, `timezone`, or merge `preferences`. |
| `GET /v1/me/entitlements` | Read the current active/trial plan and its configured feature entitlements. |
| `GET /v1/me/credits` | Read available/reserved credits and the 50 latest ledger entries. |
| `POST /v1/me/credits/reservations` | Reserve credits using `Idempotency-Key`, UUID `operationId`, and positive integer `credits`. |
| `POST /v1/me/credits/reservations/:id/settle` | Settle actual credits (cannot exceed the reservation); unused credits return to the wallet. |
| `POST /v1/me/credits/reservations/:id/release` | Release a reservation and return all reserved credits. |
| `POST /v1/me/usage` | Record an attempt's token/audio/image usage, outcome, and measured cost/latency. |
| `GET /v1/me/usage?limit=25&offset=0` | Read the signed-in user's usage history (maximum 100 rows per page). |
| `POST /v1/llm/stream` | Stream an OpenAI or Gemini response using server-configured keys; requires an active subscription. |
| `POST /v1/speech/token` | Exchange the server's Azure key for a short-lived speech token; requires an active subscription. |

All account, wallet, reservation, and usage records are scoped to the verified user. Reservation creation and finalization use database transactions and idempotency constraints. A new wallet starts at zero; purchase/webhook processing or a controlled credit grant is not implemented yet. Inference routes require an active or trialing subscription; checkout and payment webhooks are not implemented. The API does not persist prompts, screenshots, or audio.

## Deployment

`neon.ts` declares Managed Auth, AI Gateway, a private upload bucket, the API function, and Realtime. Review `neon status` / `neon config plan`, then `neon deploy` on the intended branch. The AI Gateway requires a supported paid Neon plan and credits. Do not ship a database or gateway credential in the Electron package.
