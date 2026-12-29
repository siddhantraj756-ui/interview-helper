const express = require('express');
const { isClerkConfigured } = require('../auth/clerk');
const { createHandoff, consumeHandoff, pollHandoff } = require('../auth/handoff');

const router = express.Router();
const renewal = require('../auth/renewal');
const { throttle } = require('../usage/shared-limits');
// Never trust a client-supplied forwarding header. Isolate polling and renewal from login bursts.
const peer = req => req.socket.remoteAddress || 'unknown';
router.use('/desktop', (_req,res,next) => { res.set('Cache-Control','no-store'); next(); });
router.post('/desktop/renew', throttle('renew', req => req.body?.refreshToken || peer(req)), async (req,res) => {
  try { res.json(await renewal.renew(req.body?.refreshToken,req.body?.nextToken)); }
  catch (err) {
    if (err.code === 'AUTH_REQUIRED') return res.status(401).json({error:'AUTH_REQUIRED'});
    res.status(503).json({error:'RENEWAL_UNAVAILABLE'});
  }
});
router.post('/desktop/logout', async (req,res) => {
  try { await renewal.revoke(req.body?.refreshToken); res.sendStatus(204); }
  catch { res.status(503).json({error:'LOGOUT_UNAVAILABLE'}); }
});

// Browser posts Clerk JWT (+ optional desktop state) → handoff row.
router.post('/desktop/handoff', throttle('handoff', peer), async (req, res) => {
  try {
    const handoff = await createHandoff(req.body?.token, req.body?.state);
    res.json({
      code: handoff.code,
      expiresAt: handoff.expiresAt,
      deepLink: `${process.env.AUTH_CALLBACK_SCHEME || 'opencluely'}://auth/callback?code=${handoff.code}`,
    });
  } catch (err) {
    res.status(err.status || 500).json({
      error: err.code || 'HANDOFF_FAILED',
      message: err.expose ? err.message : 'Could not create handoff',
    });
  }
});

// Electron polls this after opening the browser (reliable on Windows).
router.get('/desktop/poll/:state', throttle('poll', req => req.params.state), async (req, res) => {
  try {
    const result = await pollHandoff(req.params.state);
    if (result.token && req.get('x-desktop-renewal') === '1') Object.assign(result, await renewal.enroll(result.token));
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({
      error: err.code || 'POLL_FAILED',
      message: err.expose ? err.message : 'Could not poll handoff',
    });
  }
});

// Legacy deep-link exchange.
router.post('/desktop/exchange', throttle('exchange', peer), async (req, res) => {
  try {
    const accessToken = await consumeHandoff(req.body?.code);
    res.json(req.get('x-desktop-renewal') === '1' ? await renewal.enroll(accessToken) : { token: accessToken });
  } catch (err) {
    res.status(err.status || 500).json({
      error: err.code || 'EXCHANGE_FAILED',
      message: err.expose ? err.message : 'Could not exchange handoff code',
    });
  }
});

function renderDesktopLoginPage(res, { state = '' } = {}) {
  if (!isClerkConfigured()) {
    return res.status(503).send(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>OpenCluely Login</title></head>
<body style="font-family: system-ui; max-width: 40rem; margin: 3rem auto; padding: 0 1rem;">
  <h1>Login not configured</h1>
  <p>Add <code>CLERK_PUBLISHABLE_KEY</code> and <code>CLERK_SECRET_KEY</code> to <code>server/.env</code>, then restart the API.</p>
</body></html>`);
  }

  const publishableKey = process.env.CLERK_PUBLISHABLE_KEY;
  const publicApiUrl = process.env.PUBLIC_API_URL || `http://127.0.0.1:${process.env.PORT || 8787}`;
  const desktopAuthUrl = `${String(publicApiUrl).replace(/\/$/, '').replace('://localhost', '://127.0.0.1')}/auth/desktop`;

  res.type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Sign in to OpenCluely</title>
  <style>
    :root { color-scheme: light dark; }
    body {
      margin: 0; min-height: 100vh; display: grid; place-items: center;
      font-family: "Segoe UI", system-ui, sans-serif; background: #0b0f14; color: #e8eef7;
    }
    .card {
      width: min(420px, calc(100vw - 2rem)); padding: 1.5rem; border-radius: 16px;
      background: #121821; border: 1px solid rgba(255,255,255,0.08);
      box-shadow: 0 20px 50px rgba(0,0,0,0.35);
    }
    h1 { font-size: 1.25rem; margin: 0 0 0.35rem; }
    p { margin: 0 0 1rem; color: #9db0c7; line-height: 1.45; }
    #clerk { min-height: 280px; }
    .status { margin-top: 1rem; font-size: 0.95rem; color: #8dffa8; }
    .error { color: #ff8d8d; }
    .actions { display: none; gap: 8px; margin-top: 1rem; flex-wrap: wrap; }
    .actions.show { display: flex; }
    button {
      appearance: none; border: 0; border-radius: 10px; padding: 0.7rem 1rem;
      font: inherit; cursor: pointer; background: #3b82f6; color: white;
    }
    button.secondary { background: #243041; }
  </style>
</head>
<body>
  <main class="card">
    <h1>OpenCluely</h1>
    <p id="intro">Sign in to unlock subscription mode. Keep this tab open until the desktop app shows your account.</p>
    <div id="clerk"></div>
    <div id="status" class="status" hidden></div>
    <div id="actions" class="actions">
      <button type="button" class="secondary" id="retryBtn">Retry send to app</button>
      <button type="button" class="secondary" id="signOutWebBtn">Sign out in browser</button>
    </div>
  </main>
  <script>
    const PUBLISHABLE_KEY = ${JSON.stringify(publishableKey)};
    const DESKTOP_AUTH_URL = ${JSON.stringify(desktopAuthUrl)};
    const statusEl = document.getElementById('status');
    const actionsEl = document.getElementById('actions');
    const introEl = document.getElementById('intro');
    const clerkEl = document.getElementById('clerk');
    const params = new URLSearchParams(window.location.search);
    const pathParts = window.location.pathname.split('/').filter(Boolean);
    const pathState = pathParts[0] === 'auth' && pathParts[1] === 'desktop' && pathParts[2] === 'start'
      ? (pathParts[3] || '')
      : '';
    const STATE_STORAGE_KEY = 'opencluely_desktop_login_state';
    // Clerk OAuth often returns to /auth/desktop (no /start/:state). Persist the
    // Electron poll id so the handoff still matches after Google/redirect.
    let DESKTOP_STATE = ${JSON.stringify(state)} || params.get('state') || pathState || '';
    try {
      if (DESKTOP_STATE) {
        sessionStorage.setItem(STATE_STORAGE_KEY, DESKTOP_STATE);
      } else {
        DESKTOP_STATE = sessionStorage.getItem(STATE_STORAGE_KEY) || '';
      }
    } catch (_) {}
    let handoffStarted = false;

    function showStatus(message, isError) {
      statusEl.hidden = false;
      statusEl.textContent = message;
      statusEl.classList.toggle('error', !!isError);
    }

    function showDoneUi(email) {
      clerkEl.style.display = 'none';
      introEl.textContent = email
        ? ('Signed in as ' + email + '. Return to OpenCluely Settings — it should show Sign out.')
        : 'Signed in. Return to OpenCluely Settings — it should show Sign out.';
      actionsEl.classList.add('show');
    }

    function clerkFrontendApiHost(publishableKey) {
      const encoded = publishableKey.split('_').slice(2).join('_');
      return atob(encoded).replace(/\\$$/, '');
    }

    function loadScript(src, attrs = {}) {
      return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = src;
        script.async = true;
        script.crossOrigin = 'anonymous';
        Object.entries(attrs).forEach(([key, value]) => script.setAttribute(key, value));
        script.onload = () => resolve();
        script.onerror = () => reject(new Error('Failed to load ' + src));
        document.head.appendChild(script);
      });
    }

    async function handTokenToApp(token) {
      if (!token) throw new Error('No session token from Clerk');
      showStatus(DESKTOP_STATE
        ? 'Sending session to the OpenCluely desktop app…'
        : 'Signed in, but open Login from the OpenCluely app so it can receive your session.');

      const response = await fetch('/auth/desktop/handoff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ token, state: DESKTOP_STATE || undefined }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.code) {
        throw new Error(body.message || 'Could not create desktop handoff');
      }

      const email = window.Clerk?.user?.primaryEmailAddress?.emailAddress
        || window.Clerk?.user?.emailAddresses?.[0]?.emailAddress
        || '';
      showDoneUi(email);
      if (DESKTOP_STATE) {
        try { sessionStorage.removeItem(STATE_STORAGE_KEY); } catch (_) {}
        showStatus('Session sent. Check OpenCluely Settings for your email and Sign out.');
      } else {
        showStatus('Open Settings → Account → Log in from the app next time (needed for desktop handoff).');
      }
    }

    async function finishIfSignedIn(clerk) {
      if (!clerk.session || handoffStarted) return false;
      handoffStarted = true;
      try {
        const token = await clerk.session.getToken({ skipCache: true });
        await handTokenToApp(token);
        return true;
      } catch (err) {
        handoffStarted = false;
        showStatus(err.message || 'Could not finish login', true);
        actionsEl.classList.add('show');
        return true;
      }
    }

    async function boot() {
      try {
        if (!PUBLISHABLE_KEY) throw new Error('Missing Clerk publishable key');
        if (!DESKTOP_STATE) {
          showStatus('Tip: click Log in from the OpenCluely app (not only this URL), so the app can receive your session.', true);
        }
        const host = clerkFrontendApiHost(PUBLISHABLE_KEY);
        await loadScript('https://' + host + '/npm/@clerk/ui@1/dist/ui.browser.js');
        await loadScript('https://' + host + '/npm/@clerk/clerk-js@6/dist/clerk.browser.js', {
          'data-clerk-publishable-key': PUBLISHABLE_KEY,
        });

        const ClerkCtor = window.Clerk;
        const clerk = typeof ClerkCtor === 'function' ? new ClerkCtor(PUBLISHABLE_KEY) : ClerkCtor;
        if (!clerk || typeof clerk.load !== 'function') throw new Error('Clerk v6 failed to initialize');

        await clerk.load({ ui: { ClerkUI: window.__internal_ClerkUICtor } });
        window.Clerk = clerk;

        if (await finishIfSignedIn(clerk)) return;

        const returnUrl = DESKTOP_STATE
          ? (DESKTOP_AUTH_URL + '/start/' + encodeURIComponent(DESKTOP_STATE))
          : DESKTOP_AUTH_URL;
        clerk.mountSignIn(document.getElementById('clerk'), {
          routing: 'hash',
          forceRedirectUrl: returnUrl,
          fallbackRedirectUrl: returnUrl,
          signInForceRedirectUrl: returnUrl,
          signInFallbackRedirectUrl: returnUrl,
        });
        clerk.addListener(async ({ session }) => {
          if (!session) return;
          try { await finishIfSignedIn(clerk); }
          catch (err) {
            handoffStarted = false;
            showStatus(err.message || 'Could not finish login', true);
          }
        });
      } catch (err) {
        showStatus(err.message || 'Failed to load Clerk', true);
      }
    }

    document.getElementById('retryBtn').addEventListener('click', () => {
      handoffStarted = false;
      if (window.Clerk?.session) {
        window.Clerk.session.getToken({ skipCache: true }).then(handTokenToApp).catch((err) => {
          showStatus(err.message || 'Retry failed', true);
        });
      } else {
        window.location.reload();
      }
    });
    document.getElementById('signOutWebBtn').addEventListener('click', async () => {
      try {
        if (window.Clerk) await window.Clerk.signOut();
        const url = DESKTOP_STATE
          ? (DESKTOP_AUTH_URL + '/start/' + encodeURIComponent(DESKTOP_STATE))
          : DESKTOP_AUTH_URL;
        window.location.href = url;
      } catch (err) {
        showStatus(err.message || 'Browser sign-out failed', true);
      }
    });

    boot();
  </script>
</body>
</html>`);
}

router.get('/desktop/start/:state', (req, res) => {
  renderDesktopLoginPage(res, { state: req.params.state || '' });
});

router.get('/desktop', (req, res) => {
  renderDesktopLoginPage(res, { state: req.query.state || '' });
});

module.exports = router;
