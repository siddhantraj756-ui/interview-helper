# Dev / Prod deploy guide

Same codebase on every branch. **Do not commit real secrets.**  
Dev vs prod differs by **where the app runs** and **which env values** that environment has.

## Branches

| Branch | Purpose |
|--------|---------|
| `dev` | Day-to-day development and PRs |
| `main` | Stable releases; deploy backend and build installers from here |

Workflow:

1. Work on `dev` against a local API (`http://127.0.0.1:8787`).
2. Merge `dev` → `main` when ready to release.
3. Deploy the API from `main` to your host (set env in the host UI).
4. Build the Electron installer with the **hosted** API URL baked in.

```text
dev  --merge PR-->  main  --deploy-->  Hosted API
                     \--build:*:prod-->  Desktop installer
```

## Backend (API)

### Database changes from dev to production

| Run | API | Database |
|---|---|---|
| Automated tests | `npm --prefix server test` | Disposable local PostgreSQL containers. Start Docker Desktop first. |
| Git `dev` | Local server on port 8787 | Neon `close-cluely1` → `Dev` via ignored `server/.env` |
| Git `main` | Railway production, service root `server` | Neon `close-cluely1` → `production` via Railway's own `DATABASE_URL` |

1. Add a new numbered SQL file in `server/migrations` on `dev`. Never rewrite applied files. Use transactional, backward-compatible changes. Keep test fixtures out of shared migrations.
2. Run the disposable tests, then `npm --prefix server run dev`. The API checks the actual Neon branch ID and applies pending files before accepting requests. A local Git switch alone never changes your database URL. Restart the API after switching branches.
3. In a second terminal run `npm run dev` from the repo root with `OPENCLUELY_API_URL=http://127.0.0.1:8787` in the root `.env`. Keep `PUBLIC_API_URL` in `server/.env` on that same address. Installed builds use the hosted API.
4. In the Neon SQL editor select **Dev** and verify the migration history. For Sprint 3A, compare user and wallet counts. Test purchases and spending only in the isolated tests until test checkout is available.

   ```sql
   SELECT current_setting('neon.branch_id'), current_database();
   SELECT id, applied_at FROM schema_migrations ORDER BY id;
   SELECT (SELECT count(*) FROM users) AS users, count(*) AS wallets,
          sum(available_seconds) AS available_seconds FROM credit_wallets;
   ```

5. After testing, review the migration and merge the code from `dev` to `main`. In automatic mode the Railway API startup runs the same files against production's own migration history. Check deployment logs for `[migrate] verified production`, successful completion and a healthy `/health`. No desktop tag is needed for a backend migration. Never replace production with a Dev snapshot.
6. A mismatched branch, missing Railway deployment metadata or SQL error stops startup. Check [target checks](server/scripts/migrate.js), connection and deployment source before retrying. A failed batch rolls back. Rolling back app code after a successful migration does not undo the schema. Use a reviewed corrective migration.

The runner accepts a loopback PostgreSQL database for local testing. For Neon it recognizes only the verified branch IDs and production Railway environment. Review those IDs if a branch is recreated or a hosted development environment is added. Keep credentials out of Git.

### Restricted API rollout

The existing default is `DATABASE_ACCESS_MODE=automatic`. It applies pending migrations on startup. In `restricted` mode the API verifies its login, migration history and table privileges before listening. Migration 012 is required for login, speech and managed request limits. Keep the migration and API secrets in separate processes.

1. Rehearse with `npm --prefix server test` on disposable PostgreSQL, then use Neon Dev on Git dev. Production needs a separate job in the existing Railway production environment on main. Check the actual branch before provisioning. The migration command rejects other Railway environments, including staging, until their identifiers are explicitly reviewed.
2. In the target database, have the owner provision a dedicated SQL login named `opencluely_api` with no role memberships, object ownership, database creation, schema creation or elevated attributes. Set a unique generated password through secure credential management. Keep it out of shell history and source files. Review inherited PUBLIC grants before rollout.
3. In the migration job only, supply the existing migration owner's `DATABASE_URL` and run `npm --prefix server run migrate -- --grant-api` from the repository root, or `npm run migrate -- --grant-api` from server. The grant step requires the dedicated login to exist. Schema and grant changes commit in separate transactions. If grants fail, correct the login or permissions and rerun the command before deploying the API.
4. In the API service set `DATABASE_URL` to the restricted login for that same branch and `DATABASE_ACCESS_MODE=restricted`. Do not copy the owner URL into any API variable. Keep role administration in a separately authorized operator process. Run the migration and grant job before each rollout, updating the explicit table list in `server/src/runtime-role.js` for new schema objects.
5. Confirm startup, an undegraded `/health`, login, wallet, test payments, session settlement and admin audit writes. If checks fail, stop rollout and keep the prior healthy revision serving traffic. Review the migration job, effective grants and target before retrying. Never reset the production branch to a Dev snapshot.

### Shared request limits and cleanup

Migration 012 stores short-lived hashed bucket identifiers, start times and expiring request slots. The rolling 60-second limits are 30 managed starts and three simultaneous managed requests per user, 12 speech session creations per user, 90 polls per state and 15 renewals per refresh token. Per socket peer the limits are 1,200 polls, 180 renewals and 20 each for handoff and exchange. Sign-out remains available. A reverse proxy can make unrelated clients share a peer budget. Verify ingress behavior in staging before cutover. Speech sockets still require routing to the instance that created the session.

A consumed login handoff clears its token immediately. A cleanup task runs on startup and every five minutes for expired desktop logins, handoffs expired for five minutes and stale request buckets. Check service logs for cleanup failures. Failed budget checks return 503 and exhausted budgets return 429.

### Local restricted Dev

On the configured Windows development machine, the ignored server/.env contains the pooled Dev API login and DATABASE_ACCESS_MODE=restricted. The direct owner profile is outside the repository under the current Windows account. Keep this profile out of the API, desktop, CI artifacts and Git. Restricted startup checks the schema and never applies pending SQL.

For ordinary use, start the API with `npm --prefix server run dev`. For new migrations, first run the disposable tests. Then, from the repository root on Git dev, in a fresh PowerShell session without inherited database or Railway variables, run the separate job. Review the explicit grant list for new tables first.

```powershell
node --env-file="$env:LOCALAPPDATA\OpenCluely-DevTools\neon-dev\migration.env" server/scripts/migrate.js --grant-api
```

Confirm the output says Neon Dev and restart the API. Omit --grant-api when only applying pending SQL without refreshing grants. The privileged profile is for authorized operations only. The normal API login cannot grant administrator roles.

### Local (dev)

```bash
cd server
cp .env.example .env   # if needed
# Edit server/.env — keep PUBLIC_API_URL=http://127.0.0.1:8787
npm run dev
```

Templates: [server/.env.example](server/.env.example)

### Hosted (prod)

Set these in the **hosting dashboard** (Railway, Render, Fly, VPS, etc.). Never commit them.

| Variable | Notes |
|----------|--------|
| `PORT` | Often set by the host |
| `PUBLIC_API_URL` | `https://your-api.example.com` (no trailing slash) |
| `DATABASE_URL` | Neon pooled connection string (prefer a prod DB) |
| `CLERK_PUBLISHABLE_KEY` | Clerk Dashboard → API Keys |
| `CLERK_SECRET_KEY` | Clerk Dashboard → API Keys |
| `AUTH_CALLBACK_SCHEME` | `opencluely` |
| `FREE_ACCESS_EMAILS` | Comma-separated allowlist (no payment needed) |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | Managed LLM |
| `OPENAI_API_KEY` / `OPENAI_MODEL` | Optional managed LLM |
| `AZURE_SPEECH_KEY` / `AZURE_SPEECH_REGION` | Managed speech |
| `MANAGED_MONTHLY_REQUEST_LIMIT` | Soft usage cap |
| `RAZORPAY_*` | Fill later when payments resume; no code change required |

Health check: `GET https://your-api.example.com/health`

### Clerk redirects (required for desktop login)

In [Clerk Dashboard](https://dashboard.clerk.com) → your application → **Paths / Redirect URLs**, allow:

- `http://127.0.0.1:8787/auth/desktop` (local)
- `http://127.0.0.1:8787/auth/desktop/start/*` (local handoff; if wildcards are unsupported, use the paths your app opens)
- `https://your-api.example.com/auth/desktop` (prod)
- `https://your-api.example.com/auth/desktop/start/*` (prod)

Also ensure the hosted origin is allowed for the Clerk Frontend API / allowed origins list if your Clerk version requires it.

## Desktop app (Electron)

### Local (dev)

Default API is localhost. Optional project `.env` (gitignored):

```bash
cp .env.example .env
# OPENCLUELY_API_URL=http://127.0.0.1:8787
npm start
```

LLM / Whisper keys still use [env.example](env.example) → userData `.env` via first-run.

### Release build (prod API URL)

Packaged installers **exclude** `.env*` files. Bake the hosted URL into `config/opencluely-api-url.json` at build time:

**PowerShell (Windows):**

```powershell
$env:OPENCLUELY_API_URL = "https://your-api.example.com"
npm run build:win:prod
```

**macOS / Linux:**

```bash
OPENCLUELY_API_URL=https://your-api.example.com npm run build:mac:prod
# or
OPENCLUELY_API_URL=https://your-api.example.com npm run build:linux:prod
```

Or pass the URL directly:

```bash
node scripts/write-api-url.js https://your-api.example.com
npm run build:win
```

After a prod bake, reset the baked file for local work if needed:

```bash
node scripts/write-api-url.js http://127.0.0.1:8787
```

## Razorpay test checkout

Sprint 3B supports one-time prepaid purchases in Test Mode. Follow the [Dev setup](server/README.md#razorpay-billing) for test credentials and webhook delivery. Keep test keys and temporary tunnel URLs out of production. Live checkout remains disabled pending staging verification and launch approval.

New wallets start at zero. Keep automatic trials disabled and preserve `FREE_ACCESS_EMAILS` across deployments. Complimentary access does not require a wallet grant.

### Customer billing history

Apply `008_session_pauses.sql` through the normal migration process before deploying the history API, then update the desktop app. The trigger records pauses on session transitions. Earlier sessions retain their charged totals and show incomplete pause details. Keep the migration during an application rollback.

Set `BILLING_SUPPORT_EMAIL` on the server to a public support inbox. Verify Settings → Account → Balance, payments & support with a test purchase, pause, resume and end. Compare the credit changes with available plus reserved seconds. Check that the exported text says TEST RECEIPT and that a second account sees its own history. These controls use the existing prepaid test gate. Live receipts, invoices and email delivery remain disabled.

### Provider costs and finance reports

Apply migration `011_provider_usage.sql` before deploying the updated API. Configure the server's `PROVIDER_RATES_INR` using the JSON structure in [server/.env.example](server/.env.example). Use numeric INR rates per million input and output tokens for each configured model and per audio hour for Azure. Confirm rates against your own provider agreements. Keep unconfirmed values null. Zero explicitly means free. Restart the API after changes. Completed attempts retain their original estimate.

Open **/admin → Reports & audit** as a finance operator. The default period is 30 days. Use **Since tracking began** if this includes days before migration 011. Reports group attempts by start time and include managed usage without a paid session. Session details show the latest 50 sessions with calls. Azure duration comes from PCM bytes written to the recognizer, with 30-second checkpoints and a final update at close. Counts exclude personal keys. Model pricing uses blended rates including image tokens, without separate caching or volume discounts.

Test and live sales are filtered by payment mode. Production uses the live report. Keep separate deployment databases for sessions and wallet balances. Compare net sales less measured provider costs with vendor invoices before deciding prices. This estimate excludes taxes, gateway fees, database and hosting costs. Missing token totals, missing prices and open attempts block a complete estimate. Check logs for `[meter]` after database outages. A lost write can leave incomplete usage, and estimates are not used to charge wallets.

### Operations and reconciliation

Migrations `009_admin_refunds.sql` and `010_reconciliation.sql` add operator roles, the append-only audit log, refunds and reconciliation alerts. Nobody has a role after deployment. Grant each operator from a trusted shell with `node scripts/admin-role.js grant <email> <support|credits|finance|plans> "<reason>"`; the change is audited. Operators use `/admin` on the API host.

While billing is configured, the API re-checks pending orders and unsettled refunds with Razorpay every five minutes and records open issues. Each new issue is logged once as an `[alert]` line. Set `OPS_ALERT_WEBHOOK_URL` to an endpoint that accepts `{"text": ...}`, such as a Slack incoming webhook, to receive the same lines. Alerts carry IDs only, never emails or tokens.

## Checklist before first prod release

- [ ] `dev` merged into `main`
- [ ] API deployed; `/health` returns OK
- [ ] Host env vars set (`PUBLIC_API_URL` = hosted URL)
- [ ] Clerk redirect URLs include hosted `/auth/desktop`
- [ ] Electron built with `OPENCLUELY_API_URL` = same hosted URL
- [ ] Login from Settings works against the hosted API
- [ ] Allowlisted emails see managed AI without Subscribe

## macOS builds (no Mac required)

GitHub Actions builds macOS on `macos-latest` when you push a `v*` tag
(see `.github/workflows/release.yml`). You do **not** need a Mac locally.

1. Commit `config/opencluely-api-url.json` with your Railway URL (or set
   repo secret `OPENCLUELY_API_URL`).
2. Push tag `v1.0.15` (or next version) from `main`.
3. Download `OpenCluely-*.dmg` from the GitHub Release.

Unsigned DMGs need Right-click → Open the first time (Gatekeeper).
Apple Developer signing + notarization removes that warning later.

## Desktop updates (soft vs hard)

Installations through `1.0.26` need one manual upgrade from GitHub Releases.
They have no updater or version header. Newer clients check
`GET /v1/app/version?current=<installed-version>` at startup, every six hours
and from Settings.

| Situation | What you do | What testers see |
|-----------|-------------|------------------|
| UI / Electron-only release | Bump `package.json` version, ship GitHub Release. Leave `MIN_CLIENT_VERSION` unchanged. | Soft banner: **Update available** (app still works) |
| Compatible API change | Deploy the API from `main`. Leave the minimum unchanged. | No forced update |
| API breaking change + new client | Deploy a compatible transition API first. Mark the tagged release commit with `[hard-update]` to raise the Railway minimum after verification. | **Update required** blocks chat, speech and screenshots on updater-enabled clients. |

Optional soft hint from the API (in addition to GitHub `latest.yml`):

```bash
APP_LATEST_VERSION=1.0.27
APP_RELEASE_URL=https://github.com/siddhantraj756-ui/interview-helper/releases/latest
```

Leave `MIN_CLIENT_VERSION` unset until the first deliberate cutover. When the
minimum is positive, managed AI and speech return HTTP 426 for older or
unversioned clients. Legacy installations cannot display the new banner or
block offline BYOK use. Packaged clients remember a required upgrade across
restarts. To roll back, restore a compatible API and the previous minimum,
redeploy, then run **Check for updates** to refresh the saved policy.

Before a hard cutover, verify that the published GitHub Release includes
`OpenCluely-Setup-<version>.exe` and `latest.yml`. The Windows build checks
the feed version, installer name and SHA-512 before upload. Test the download,
restart and installed version from a previous updater-enabled Windows build.
Linux uses `latest-linux.yml`. The optional macOS job combines both architectures
in `latest-mac.yml`.

### Mac installation and signing

Existing 1.0.31 installations still open GitHub. Install the first corrected
release manually. From that build onward, **Update** on an unsigned Mac app
downloads the matching Intel or Apple Silicon DMG, checks its size and SHA-512
against the release feed, then opens it. Quit OpenCluely, drag the app into
Applications, replace the old copy and reopen it. **Open releases** remains
available in Settings for manual recovery.

For [native Mac updates](https://www.electronjs.org/docs/latest/api/auto-updater),
configure the following GitHub Actions secrets for trusted releases

- `MAC_CSC_LINK` containing the base64 Developer ID Application P12 certificate
  with private key, and `MAC_CSC_KEY_PASSWORD` containing the export password
- `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` for notarization

Then set the Actions variable `MAC_SIGNING_ENABLED=true`. Both Mac workflows
require signing in this mode. Keep the same signing identity for future builds.
Install the first signed build in Applications manually. Test **Update** and
**Restart & install** between two signed releases on both Mac architectures
before requiring one in production.

### Automatic minimum version for tagged releases

Optional one-time setup for automatic Railway changes

1. Create the GitHub environment `railway-hard-update` under Settings → Environments.
   Restrict deployments to selected branches and tags with only a **Tag** rule
   matching `v*.*.*`. Limit release tag creation to trusted maintainers.
2. In Railway project **attractive-encouragement** → Settings → Tokens, create
   a **production** project token. Store it in that GitHub environment as
   `RAILWAY_TOKEN`. Keep it out of commits and logs. The token grants access
   to production beyond this variable. Rotate it if exposed.

For each release

1. Decide whether the old app can still safely use the API. Default to soft.
   Test a real upgrade before committing to a mandatory rollout. The workflow
   checks downloads and simulated upgrades, and cannot test a real installed app.
2. Bump the app and lockfile together. For example, starting from 1.0.31

   ```bash
   npm version 1.0.32 --no-git-tag-version
   git add package.json package-lock.json
   git commit -m "[hard-update] Release 1.0.32"
   git tag -a v1.0.32 -m "Release 1.0.32"
   git push origin main
   git push origin v1.0.32
   ```

   For soft updates, omit `[hard-update]`. Only the first line of the tagged
   commit counts. Use the exact marker separated by spaces. Earlier commits,
   tag annotations, branch pushes and manual workflow runs cannot raise the minimum.
3. Watch **Build & Release**. Hard releases require a commit on main, a successful
   macOS attachment, passing update tests and the latest stable GitHub release
   matching package.json. The verifier downloads installers, checks updater feeds
   and hashes, then passes the verified asset list fingerprint to the protected job.
   Run `node scripts/verify-hard-release.js` locally for a read-only download check.
4. Without `RAILWAY_TOKEN`, the workflow skips the production step and prints
   the exact minimum in the GitHub Actions run summary. After successful
   verification, open Railway → production → interview-helper → Variables,
   raise `MIN_CLIENT_VERSION` to that version without the leading `v`, and deploy.
   Confirm the old version reports `hard` and the new one reports `none`.
   Soft releases need no Railway change.
5. With the token, **Raise Railway minimum and check live policy** updates only `MIN_CLIENT_VERSION`
   on the production interview-helper service and requests redeployment.
   It checks that the previous version is blocked and the new one is accepted.
   If verification fails before the write, the release can still be available as
   a soft update. Fix the cause and rerun failed jobs on the original tag workflow.
   If deployment confirmation fails, check Railway and `/v1/app/version?current=1.0.31`
   first. The write may have succeeded. Retries never intentionally lower the minimum.

### Test the 1.0.31 hard update locally

Run these from the repository root with the root and server dependencies
installed (`npm ci` and `npm ci --prefix server` on a fresh checkout).

```bash
npm run test:hard-update
npm run preview:hard-update
```

The tests start a loopback API and connect over WebSocket with test accounts
and a simulated recognizer. They check compatibility, HTTP 426, the upgrade
and rollback. The preview runs the hub's update controls in an isolated Electron
profile. It starts at 1.0.30 with a local minimum of 1.0.31. **Update required**
has no **Later** button. Click **Update**, then **Restart & install** to simulate
the new version and see **up to date**. On macOS the preview simulates the
signed update flow. No real installer runs and no hosted settings change.

For an automated UI check on a desktop, run
`npm run preview:hard-update -- --verify`. It also checks blocked chat, speech
and area capture, and saves `dist/hard-update-preview/required.png`.

### Manual rollout used for the 1.0.31 speech update

1. Deploy the compatible API first with the existing minimum. It accepts
   legacy speech connections and the new WebSocket authorization header.
   Ensure the proxy forwards `Authorization` and `X-OpenCluely-Version` on
   upgrades to `/v1/speech/ws`.
2. Publish 1.0.31. Verify the release files for each supported platform, the
   upgrade from 1.0.30, and a managed speech session with the new desktop.
3. To require the release for **all users**, set `MIN_CLIENT_VERSION=1.0.31`
   and redeploy the API. If using `APP_LATEST_VERSION`, keep it at or above
   that version. This stops accepting legacy speech tokens in URLs and
   blocks older clients across the app, including users who only use BYOK.
   Pre-updater builds still need a manual installation as described above.
4. To roll back, leave the compatible API in place and restore the previous
   minimum. Redeploy and use **Check for updates** to clear the cached block.

## Marketing webapp (Cloudflare Workers)

Static site lives in [`webapp/`](webapp/). Cloudflare connects this repo as a
**Workers Builds** project named `interview-helper` (not Pages). There is
**no Electron build** for the site.

Local check:

```bash
node scripts/validate-webapp.js
```

Config: root [`wrangler.toml`](wrangler.toml) — assets-only Worker serving `./webapp`,
plus an empty `[previews]` block so PR checks can run `npx wrangler preview`.

GitHub Action [`.github/workflows/deploy-webapp.yml`](.github/workflows/deploy-webapp.yml)
validates the site on pushes that touch `webapp/`. The Cloudflare GitHub App
runs the real deploy (`Workers Builds: interview-helper`).

### Required Cloudflare dashboard settings

Workers → **interview-helper** → Settings → Builds:

| Setting | Value |
|--------|--------|
| Root directory | leave empty **or** `webapp` (both have a `wrangler.toml`) |
| Build command | **empty**, or `node scripts/validate-webapp.js` / `npm run build` inside `webapp` |
| Deploy command | `npx wrangler deploy` (default) |
| Preview command | `npx wrangler preview` (default) |

If Build command is still `npm run build`, that is OK now: under `WORKERS_CI=1`
it only validates the webapp (see `scripts/cf-webapp-build.js`). Local Electron
installers use `npm run build:electron`.

### Why the PR check failed in ~6–8s

Repo-side causes we already fixed:

1. Wrong Pages key (`pages_build_output_dir`) on a **Workers** project.
2. Missing empty `[previews]` — Workers Builds runs `wrangler preview` on
   non-`main` branches and exits immediately without that block.
3. Missing `main` / ASSETS binding for older Wrangler entry-point checks.

If the GitHub check still fails in ~7 seconds after those fixes, open the
build log from the check (“View more details on Cloudflare”). Common
**dashboard-only** causes (cannot be fixed from git):

| Log text | Fix in Cloudflare → Worker → Settings → Build |
|----------|-----------------------------------------------|
| build token … deleted or rolled | Create a new API token and select it |
| Missing entry-point | Set Root directory so a `wrangler.toml` is visible (`/` or `webapp`) |
| name … must match | Worker name must be `interview-helper` |
| `npm ci` out of sync | Clear Build command, or use `node scripts/validate-webapp.js` |

Paste the first red `✘ [ERROR]` line from that log if it still fails.
