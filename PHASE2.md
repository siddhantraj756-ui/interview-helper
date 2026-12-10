# OpenCluely — Phase 2 Plan

**SaaS accounts, subscriptions, and managed AI — without overcomplicating things**

Date: 8 December 2026  
Status: Planning document (not yet built)

---

## 1. What Phase 2 is about (in plain words)

Today OpenCluely is a desktop app. You put your own AI keys in Settings, and the app talks straight to OpenAI or Gemini. There is no login, no payment, and no OpenCluely server.

In Phase 2 we add a simple choice for every user:

| Mode | What the user does | Who pays for AI |
|------|--------------------|-----------------|
| **Use my keys (BYOK)** | Paste their own OpenAI / Gemini key | The user (same as today) |
| **Subscribe** | Log in and buy a plan | OpenCluely (we call AI on their behalf) |

Core product stays the same: microphone, screen capture, stealth overlay, local Whisper, and streamed answers — all still run in the Electron desktop app.

Phase 2 is **not** a full credits bank or big microservices setup. Those wait for Phase 3. Managed Azure speech→LLM for subscribers is included.

---

## 2. What we are covering in Phase 2

### Included

- Login (email / Google via a managed identity provider)
- Subscription checkout with Razorpay (India-first)
- Backend API that knows who is subscribed
- Database (PostgreSQL) for users, plans, payments
- Managed AI path: subscribed users get answers through our API (our keys stay on the server)
- Keep BYOK path working as it does today (keys stay on the device)
- Simple paywall in the app when someone chooses Subscribe but has no active plan
- Soft usage limit (optional): e.g. monthly request count for managed users

### Not in Phase 2 (save for Phase 3)

- Credit wallets, reservations, and ledgers
- Sending the user’s own keys through our servers
- Cloud Azure Speech proxy / billed cloud STT
- Admin dashboard, promotions, refunds UI
- Heavy AWS setup (private VPC workers, Redis, SQS, WAF)
- Multi-region hosting and advanced cost metering

---

## 3. How it feels for the user

```
User opens OpenCluely
        │
        ▼
  Pick how to use AI
   ┌────┴────┐
   │         │
   ▼         ▼
Use my keys   Subscribe
   │         │
   │         ├── Not logged in? → Login
   │         ├── No plan? → Buy plan (Razorpay)
   │         └── Active plan? → Use managed AI
   │
   └── App works like today
       (local keys → OpenAI / Gemini)
```

**Important rules**

1. **BYOK users never need an account** to listen to audio and get LLM answers with their own keys.
2. **Subscribe users must log in** and have an active plan before managed AI works.
3. Mic, Whisper, overlay, and screenshots stay on the computer. Only the AI text/image request for managed mode goes to our API.

---

## 4. Big picture architecture

```
┌─────────────────────────────────────────────────────────────┐
│                     USER’S COMPUTER                         │
│  Electron app                                               │
│  • Overlay, mic, screen capture                             │
│  • Local Whisper (speech → text)                            │
│  • Chat / answer windows                                    │
│                                                             │
│  Mode A: BYOK ──► OpenAI / Gemini (direct)                  │
│  Mode B: Managed ──► HTTPS + login token ──┐                │
└────────────────────────────────────────────┼────────────────┘
                                             │
                                             ▼
┌─────────────────────────────────────────────────────────────┐
│                     OPENCLUELY CLOUD                        │
│                                                             │
│   API (one Node.js service)                                 │
│   • Who is this user?                                       │
│   • Do they have an active subscription?                    │
│   • Call OpenAI / Gemini with our keys                      │
│   • Stream the answer back                                  │
│                                                             │
│        │                    │                    │          │
│        ▼                    ▼                    ▼          │
│   PostgreSQL          Secrets store         Razorpay        │
│   (users, plans,      (platform AI keys)    (payments +     │
│    payments)                                 webhooks)      │
└─────────────────────────────────────────────────────────────┘
```

**Simple security rule:** the desktop app and website never talk to the database. Only the API does. Platform AI keys never ship inside the Electron installer.

---

## 5. Mode A vs Mode B (easy comparison)

```
┌──────────────────────────────┐  ┌──────────────────────────────┐
│  MODE A — Use my keys        │  │  MODE B — Subscribe          │
├──────────────────────────────┤  ├──────────────────────────────┤
│ Login?          No           │  │ Login?          Yes          │
│ Payment?        No           │  │ Payment?        Yes (plan)   │
│ AI keys live    On device    │  │ AI keys live    On our server│
│ AI call goes    Direct to    │  │ AI call goes    App → our API│
│                 provider     │  │                 → provider   │
│ Speech          Local Whisper│  │ Speech          Local Whisper│
│                 (or user’s   │  │                 (same)       │
│                  Azure key)  │  │                              │
│ Entitlement    “Has a key”  │  │ Entitlement    Active plan  │
└──────────────────────────────┘  └──────────────────────────────┘
```

---

## 6. Login flow

We will use a managed login service (for example Cognito, Auth0, Clerk, or Supabase Auth). We do **not** build our own password system.

```
1. User clicks “Log in” in the app
2. System browser opens the login page
3. User signs in (email or Google)
4. Browser returns to the app (deep link)
5. App gets a short-lived access token
6. App asks API: “Who am I? Am I subscribed?”
7. App shows account / plan status
```

```
Electron ──► System browser ──► Login provider
                 │
                 │ success + deep link
                 ▼
             Electron stores token safely
                 │
                 ▼
             API verifies token → returns profile + plan
```

Logout simply forgets the token on the device (and can revoke the session on the server later if we add that).

---

## 7. Payment and subscription flow

Money truth comes from **Razorpay webhooks**, not from the browser redirect after checkout.

```
User picks a plan in the app
        │
        ▼
App asks API: “Start checkout for plan X”
        │
        ▼
API creates a Razorpay order / subscription
        │
        ▼
User pays on Razorpay’s hosted page
        │
        ├── Browser returns to app  →  app refreshes status
        │                              (this alone does NOT unlock)
        │
        └── Razorpay sends signed webhook to our API
                    │
                    ▼
              API checks signature
              API saves payment (once only)
              API marks subscription active
                    │
                    ▼
              Next time app asks “am I subscribed?” → Yes
```

```
Client ──plan code only──► API ──► pending order ──► Razorpay checkout
                                                      │
                              signed webhook          │
                              ◄───────────────────────┘
                                    │
                                    ▼
                         API updates DB (payment + subscription)
                                    │
                                    ▼
                         Client refreshes /v1/me → sees active plan
```

If payment fails or is still pending, the user gets **no** managed AI access.

---

## 8. Managed AI request flow

When the user is on Subscribe mode and has an active plan:

```
User speaks or sends a chat / screenshot
        │
        ▼
Local Whisper (or existing speech path) turns audio into text
        │
        ▼
App checks: logged in + active subscription?
        │
        ├── No  → show “Please subscribe”
        └── Yes → send request to API with access token
                        │
                        ▼
                   API checks token + plan again
                        │
                        ▼
                   API calls OpenAI / Gemini with our key
                        │
                        ▼
                   Answer streams back to the overlay / chat
```

BYOK mode skips the API for AI and keeps using `ProviderManager` the same way as today.

---

## 9. Backend pieces (one service, few jobs)

One Node.js API is enough for Phase 2.

| Piece | Job |
|-------|-----|
| Auth | Verify login token, map to our user id |
| Subscriptions | Know plan status and period end |
| Billing | Start checkout; handle Razorpay webhooks |
| AI proxy | Stream managed LLM answers |
| Usage (optional) | Count managed requests per month |

### Suggested API routes

| Route | Purpose |
|-------|---------|
| `GET /v1/me` | Profile + subscription status |
| `POST /v1/billing/checkout` | Start Razorpay checkout for a plan |
| `GET /v1/billing/subscription` | Current plan details |
| `POST /v1/webhooks/razorpay` | Payment events (signature checked) |
| `POST /v1/ai/responses` | Managed streamed AI answer |

That is the whole public surface for Phase 2.

---

## 10. Database (keep it small)

PostgreSQL with a few tables only:

```
users
  id, login_subject, email, status, created_at

subscriptions
  id, user_id, plan_code, status, period_start, period_end,
  razorpay_subscription_id, updated_at

payments
  id, user_id, amount_paise, currency, status,
  razorpay_payment_id, created_at

webhook_events
  id, razorpay_event_id (unique), event_type, processed_at

usage_counters   (optional)
  user_id, period (YYYY-MM), request_count
```

```
users 1───────* subscriptions
users 1───────* payments
users 1───────1 usage_counters (per month row)
```

No credit ledger. No promotions table. No encrypted BYOK keys on the server.

Money is stored in **paise** (integer), never floating point.

---

## 11. What changes in the existing app

Most of the app stays as-is. We only add a thin “account + mode” layer.

| Existing area | Phase 2 change |
|---------------|----------------|
| Overlay, windows, capture | No major change |
| Local Whisper | Keep as BYOK / offline fallback; entitled users use server Azure STT |
| `credential-store.js` | Still used for BYOK keys |
| `provider-manager.js` | Add branch: managed → call API; else existing key path |
| `main.js` / onboarding / settings | Add login, plan status, mode switch, paywall |
| `webapp/` | Link or small account/billing page |
| New folder `server/` | New API, DB migrations, Razorpay webhook |

```
Today
  Electron ──► OpenAI / Gemini

Phase 2
  Electron ──► OpenAI / Gemini                 (BYOK)
  Electron ──► OpenCluely API ──► AI           (Subscribe text)
  Electron PCM ──► API WSS ──► Azure STT ──► AI (Subscribe speech)
```

---

## 12. Hosting (simple first)

We need:

- One HTTPS API
- One PostgreSQL database
- Secure storage for platform AI keys and Razorpay secrets
- Staging + production (separate keys and databases)

Start simple (one managed host such as App Runner, Railway, Render, or Fly). We can move to a fuller AWS Mumbai (ECS + private RDS) layout later when traffic and compliance need it.

```
Internet
   │
   ▼
HTTPS API  ──►  PostgreSQL
   │
   ├──► OpenAI / Gemini
   └──► Razorpay
```

---

## 13. Build order (do these in sequence)

| Step | Deliverable | Done when… |
|------|-------------|------------|
| 1 | Mode switch + paywall UI in Electron (can use fake status) | User can pick BYOK vs Subscribe |
| 2 | API + Postgres + migrations | `/health` + schema on Neon |
| 3 | Login from Electron (Clerk browser + deep link) | Token stored; `GET /v1/me` returns user |
| 4 | Razorpay checkout + webhook | Paid webhook activates subscription |
| 5 | Managed AI stream endpoint | Subscribed user gets streamed answer |
| 6 | Wire `ProviderManager` managed branch | Real app uses both modes |
| 7 | Optional monthly request counter | Soft limit returns a clear error |
| 8 | Staging dry-run with real test payment | End-to-end works before production |

**Progress:** Step 2 is in place (`server/`). Step 3 is scaffolded (Clerk + Settings Log in + `opencluely://` callback). Add Clerk API keys to finish login end to end.

---

## 14. Security and privacy (Phase 2 basics)

- Server decides if a managed request is allowed (client cannot fake “I’m subscribed”).
- Platform AI keys live only in server secrets — never in the installer.
- BYOK keys stay on the device in Phase 2; we do not upload them.
- Do not log resumes, prompts, transcripts, audio, or screenshots by default.
- Razorpay webhooks must verify signature; each event id processed once.
- Access tokens are short-lived; store refresh tokens in OS secure storage, not plain files.

---

## 15. Phase 2 vs Phase 3 (quick map)

```
PHASE 2 (now)                         PHASE 3 (later)
─────────────────────────────         ─────────────────────────────
Login + subscription                  Credits, packs, ledger
Managed AI proxy                      Cost-based metering
BYOK stays local                      Optional BYOK-through-API
Managed Azure STT + LLM (subscribers) Speech usage metering / packs
Local Whisper / BYOK Azure fallback   Admin, refunds, promotions
Small Postgres schema                 Workers, queues, Redis, WAF
One API service                       Hardened AWS private network
Simple host
```

---

## 16. Sprint A — Manual product matrix (do this next)

Run with API up (`cd server && npm run dev`) and Electron (`npm run dev`). Tick as you go.

| # | Scenario | Expect | Pass? |
|---|----------|--------|-------|
| A1 | **BYOK only** — Sign out; local Whisper/keys configured; mic + typed chat | Audio + LLM work **without** login; Settings shows Not signed in | [x] |
| A2 | **API down** — Stop server; open Settings → Refresh / try Log in | Clear “API offline / not reachable” message; no hang | [x] |
| A3 | **Login** — Start server; Log in as tester `siddhant.raj756@gmail.com` | Settings: Signed in + `AI + Speech: Managed · Plan: tester` | [x] |
| A4 | **Managed text** — Typed chat while signed in | Answer streams; chat system line includes `Mode: Managed` | [x] |
| A5 | **Managed speech** — Mic while signed in | Electron log `mode: "cloud"`; transcript + auto answer; `Mode: Managed` + `Speech: Cloud` | [x] |
| A6 | **Sign out → in** — Log out, confirm BYOK path, log in again | Status flips correctly each time; managed returns after login | [x] |
| A7 | **Expired JWT** — Leave app ~1h (or wait for Clerk expiry), then mic/chat | Session cleared; Settings asks to log in again (no silent hang) | [ ] |
| A8 | **Non-tester logged in, no plan** *(if you have a second account)* | Managed blocked; Subscribe visible; BYOK still works | [ ] |

**Already verified in logs (2026-12-09):** A5 cloud speech + managed LLM path worked (`mode: cloud`, streamed response). Re-tick after UI label changes.

---

## 16b. Sprint B — Automated server tests

```bash
cd server
npm test
```

Coverage:

| Test | File |
|------|------|
| Free-access entitlement + managed flags | `test/access.test.js` |
| Non-entitled → `ENTITLEMENT_REQUIRED` | `test/ai-entitlement.test.js` |
| Usage limit → `CREDITS_INSUFFICIENT` / 429 | `test/usage.test.js` |
| Handoff poll create → ready → consumed | `test/handoff.test.js` |
| Webhook signature + duplicate event | `test/webhook.test.js` |

Uses `NODE_ENV=test` auth bypass: `Authorization: Bearer test:email@example.com` (not available outside test).

---

## 17. Success checklist

Phase 2 is successful when all of these are true:

- [ ] A user with their own keys can use audio + LLM **without** logging in
- [ ] A user who chooses Subscribe is asked to log in
- [ ] Without a paid plan, managed AI is blocked with a clear checkout path
- [ ] After a successful Razorpay payment (webhook), managed AI works
- [ ] Entitled users get managed Azure STT → LLM through the API
- [ ] Platform keys never appear in the desktop app package
- [ ] Database is only reachable from the API
- [ ] Staging and production use different secrets and databases

---

## 18. One-page summary

**Phase 2 = two doors into the same desktop app.**

1. **Bring your own keys** — free of OpenCluely billing; works like today.  
2. **Subscribe** — log in, pay with Razorpay, use our AI through a small backend.

We add one API, one database, login, payments, managed AI, and managed Azure speech→LLM.  
Mic capture and overlay stay local; STT + LLM for subscribers run on the server.  
We leave credits metering and heavy infrastructure for Phase 3.
