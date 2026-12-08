# AI Provider Setup

## Server-managed AI

Cloud requests go through the authenticated OpenCluely API. The server tries its configured OpenAI provider first, then Gemini. Configure `OPENAI_API_KEY` and `GEMINI_API_KEY` as Neon function secrets. For local API development, put them in the ignored `server/.env` copied from `server/.env.example`. Never put provider secrets in the desktop `.env`, package, or source control.

The desktop `.env` contains only public service URLs:

- `OPENCLUELY_API_BASE_URL`
- `OPENCLUELY_NEON_AUTH_BASE_URL`

Set `NEON_AUTH_BASE_URL` and `NEON_AUTH_JWKS_URL` on the API server. Users sign in from **Settings → Cloud Backend**. An active or trialing subscription is required for cloud AI and server-managed Azure Speech. Checkout and payment webhooks are not implemented; subscriptions must currently be provisioned by an administrator.

## Optional local BYOK fallback

Users may optionally save local OpenAI and paid/free Gemini fallback keys in **Settings → AI Providers**. Keys are encrypted with Electron `safeStorage`. Enable **Allow local BYOK fallback** to use them only when the server is temporarily unavailable. The fallback is off by default and does not bypass authentication or subscription errors. Gemini keys do not indicate whether a project is paid or free; the labels describe the projects the user chooses. Configure a system secret store on Linux before saving local keys; the app refuses Electron's weak `basic_text` backend.

Local fallback tries OpenAI, then paid Gemini, then free Gemini. Invalid local credentials and configuration errors are surfaced rather than silently switching providers. If a server request times out after the provider may have accepted it, local fallback could create a second billable request.

Candidate context and job descriptions are sent with the request to whichever cloud or local provider answers it. Do not include information you do not want processed by that provider.

Each answer reports the provider and model used, end-to-end LLM response time, and time to first token when streaming exposes it. Speech timing covers local Whisper's segment-processing interval. Azure's continuous recognition API does not expose exact backend compute time, so its displayed interval is measured from first interim text to the finalized transcript. Microphone wait/capture time is excluded.

Run the automated suite with `npm test`. Create production packages with `npm run build`. Cross-platform packaging should be built and checked on each target OS; a Windows build does not verify macOS or Linux packaging/keychain behavior.
