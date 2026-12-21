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

## Razorpay later

When you have keys:

1. Set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` on the **prod** host.
2. Point the Razorpay webhook to `https://your-api.example.com/v1/webhooks/razorpay`.
3. Restart the API.

No entitlement rewrite required. `FREE_ACCESS_EMAILS` keep complimentary access; everyone else can subscribe.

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
| API breaking change + new client | Publish and verify the desktop release first. Deploy the API, set Railway `MIN_CLIENT_VERSION` to that release version, then redeploy. | **Update required** blocks chat, speech and screenshots on updater-enabled clients. |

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
in `latest-mac.yml`. Unsigned macOS builds open the releases page to install.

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
manual install directly. No real installer runs and no hosted settings change.

For an automated UI check on a desktop, run
`npm run preview:hard-update -- --verify`. It also checks blocked chat, speech
and area capture, and saves `dist/hard-update-preview/required.png`.

### Roll out the speech update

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
