const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { URL } = require('url');

const { clientVersionHeaders } = require('../core/client-version');
const { UsageSession } = require('./usage-session');

const TOKEN_KEY = 'clerkAccessToken';
const RENEWAL_KEY = 'desktopRenewal';

function requestJson(method, urlString, { headers = {}, bodyObj, timeoutMs = 15000 } = {}) {
  const body = bodyObj === undefined ? null : JSON.stringify(bodyObj);
  const url = new URL(urlString);
  const lib = url.protocol === 'https:' ? https : http;
  const timeout = Number.isFinite(Number(timeoutMs))
    ? Math.min(Math.max(3000, Number(timeoutMs)), 60000)
    : 15000;

  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method,
        headers: {
          Accept: 'application/json',
          ...clientVersionHeaders(),
          ...(body
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(body),
              }
            : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = {};
          try {
            json = raw ? JSON.parse(raw) : {};
          } catch (_) {
            json = { raw };
          }
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode,
            body: json,
          });
        });
      }
    );

    req.setTimeout(timeout, () => {
      req.destroy(new Error('API request timed out'));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class AuthService {
  constructor({ credentialStore, getApiBaseUrl, modeDirectory, onExpired } = {}) {
    this.onExpired = onExpired;
    this.generation = 1;
    this.credentials = credentialStore;
    this.modeDirectory = modeDirectory;
    this.modeKey = null;
    this.preference = null;
    this.getApiBaseUrl = getApiBaseUrl || (() => process.env.OPENCLUELY_API_URL || 'http://127.0.0.1:8787');
    this._loginAbort = null;
    this.usage = new UsageSession({ request: async (method,url,opts) => {
      const token = await this.validToken();
      if (!token) return {ok:false,status:401,body:{error:'AUTH_REQUIRED'}};
      return requestJson(method,url,{...opts,headers:{...opts.headers,Authorization:'Bearer '+token}});
    }, token: () => this.isLoggedIn() ? this.generation : null,
      base: () => this.getApiBaseUrlValue() });
  }

  renewal() {
    try {
      const data = JSON.parse(this.credentials?.get(RENEWAL_KEY) || 'null');
      return data?.base === this.getApiBaseUrlValue() && data.refreshToken ? data : null;
    } catch { return null; }
  }

  scheduleRenewal(data, retry = false) {
    clearTimeout(this.renewTimer);
    if (!data) return;
    const delay = retry ? 10000 : Math.max(0, data.renewAt - Date.now());
    this.renewTimer = setTimeout(() => { void this.validToken().catch(() => {}); }, delay);
    this.renewTimer.unref?.();
  }

  async validToken() {
    const token = this.getAccessToken();
    const data = this.renewal();
    if (!token || !data) return token;
    if (this.refreshing) return this.refreshing;
    if (Date.now() < data.renewAt) {
      this.scheduleRenewal(data);
      return token;
    }
    const generation = this.generation;
    const current = () => generation === this.generation && data.base === this.getApiBaseUrlValue();
    const task = this.rotate(data,current).catch(err => {
      if (!current()) throw err;
      this.scheduleRenewal(data,true);
      if (Date.now() < data.expiresAt - 2000) return token;
      throw err;
    }).finally(() => { if (this.refreshing === task) this.refreshing = null; });
    this.refreshing = task;
    return task;
  }

  async rotate(data,current) {
    if (!data.nextToken) {
      data.nextToken = crypto.randomBytes(32).toString('base64url');
      this.credentials.save({[RENEWAL_KEY]:JSON.stringify(data)});
    }
    const response = await requestJson('POST',data.base+'/auth/desktop/renew',{
      bodyObj:{refreshToken:data.refreshToken,nextToken:data.nextToken},timeoutMs:8000
    });
    if (!current()) throw Error('Account changed during renewal');
    if (response.status === 401 && response.body.error === 'AUTH_REQUIRED') {
      this.clearSession();
      this.onExpired?.('Sign-in expired. Log in again in Settings → Account.');
      return '';
    }
    if (!response.ok || !response.body.token || !Number.isFinite(response.body.expiresAt))
      throw Error('Automatic sign-in temporarily unavailable');
    this.storeLogin(response.body.token,{...response.body,refreshToken:data.nextToken});
    return response.body.token;
  }

  storeLogin(token,details) {
    const remaining = details?.expiresAt - Date.now();
    const data = details?.refreshToken && remaining > 0 ? {
      base:this.getApiBaseUrlValue(),refreshToken:details.refreshToken,expiresAt:details.expiresAt,
      renewAt: details.expiresAt - Math.min(300000,Math.floor(remaining/3))
    } : null;
    this.credentials.save({[TOKEN_KEY]:token.trim(),[RENEWAL_KEY]:data ? JSON.stringify(data) : null});
    this.scheduleRenewal(data);
  }

  async logout() {
    const data = this.renewal();
    this.clearSession();
    if (data) await requestJson('POST',data.base+'/auth/desktop/logout',{
      bodyObj:{refreshToken:data.refreshToken},timeoutMs:4000
    }).catch(() => null);
  }

  loadMode(userId) {
    const key = crypto.createHash('sha256').update(JSON.stringify([this.getApiBaseUrlValue(), userId])).digest('hex');
    if (this.modeKey === key) return;
    this.modeKey = key;
    this.preference = null;
    if (!this.modeDirectory) return;
    const file = require('path').join(this.modeDirectory, key);
    try {
      const mode = require('fs').readFileSync(file, 'utf8');
      if (['managed','personal'].includes(mode)) this.preference = mode;
    } catch (err) { if (err.code !== 'ENOENT') this.preference = 'managed'; }
  }

  saveMode(mode) {
    if (this.modeDirectory && this.modeKey) {
      const fs = require('fs');
      fs.mkdirSync(this.modeDirectory, { recursive: true });
      fs.writeFileSync(require('path').join(this.modeDirectory, this.modeKey), mode);
    }
    this.preference = mode;
  }

  async changeMode(mode) {
    const generation = this.generation;
    if (!['personal', 'managed'].includes(mode)) return { error: 'INVALID_MODE' };
    const token = this.getAccessToken();
    if (!token && mode === 'managed') return { error: 'AUTH_REQUIRED' };
    if (!token) this.loadMode(null);
    if (token && !this.modeKey && !(await this.fetchMe()).ok) return { error: 'ACCOUNT_UNAVAILABLE' };
    if (this.usage.starting) await this.usage.queue;
    let state = this.usage.snapshot();
    // A lost Start response can leave a hold on the server. Reconcile and
    // settle it in this same click before allowing personal billing.
    if (mode === 'personal' && token && state.error && state.requireChoice && !state.owned) {
      state = await this.usage.send('current');
      if (state.error) return {error:'STOP_UNCONFIRMED'};
    }
    if (mode === 'personal' && state.owned && ['active','paused'].includes(state.status)) {
      const ended = await this.usage.send('end');
      if (ended.error || !['ended','timed_out','exhausted'].includes(ended.status)) return { error:'STOP_UNCONFIRMED' };
    }
    if (generation !== this.generation) return {error:'ACCOUNT_CHANGED'};
    if (token && mode === 'personal' && (state.requireChoice || state.owned)) {
      const result = await this.usage.send('personal');
      if (result.error || result.managed || result.requireChoice) return {error:'STOP_UNCONFIRMED'};
    }
    this.saveMode(mode);
    return { ok:true };
  }

  getApiBaseUrlValue() {
    return String(this.getApiBaseUrl() || 'http://127.0.0.1:8787')
      .replace(/\/$/, '')
      .replace('://localhost', '://127.0.0.1');
  }

  getAccessToken() {
    return this.credentials?.get(TOKEN_KEY) || '';
  }

  isLoggedIn() {
    return !!this.getAccessToken();
  }

  saveAccessToken(token,details) {
    if (!token || typeof token !== 'string') {
      throw new Error('Missing access token');
    }
    this.generation++;
    this.refreshing = null;
    this.usage.reset();
    this.modeKey = this.preference = null;
    this.clearEntitlementCache();
    this._checkout = null;
    this.storeLogin(token,details);
  }

  clearSession() {
    this.generation++;
    this.refreshing = null;
    clearTimeout(this.renewTimer);
    this.usage.reset();
    this.modeKey = this.preference = null;
    this.clearEntitlementCache();
    this._checkout = null;
    this.credentials.save({ [TOKEN_KEY]: null, [RENEWAL_KEY]:null });
  }

  getLoginUrl(state) {
    const base = `${this.getApiBaseUrlValue()}/auth/desktop`;
    // Unique path per attempt so the browser cannot reuse an old tab/session page.
    if (state) {
      return `${base}/start/${encodeURIComponent(state)}?t=${Date.now()}`;
    }
    return base;
  }

  createLoginState() {
    return crypto.randomUUID();
  }

  extractCallbackParams(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return { code: '', token: '' };
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'opencluely:') return { code: '', token: '' };
      return {
        code: parsed.searchParams.get('code') || '',
        token: parsed.searchParams.get('token') || '',
      };
    } catch (_) {
      const codeMatch = String(rawUrl).match(/[?&#]code=([^&#]+)/);
      const tokenMatch = String(rawUrl).match(/[?&#]token=([^&#]+)/);
      return {
        code: codeMatch ? decodeURIComponent(codeMatch[1]) : '',
        token: tokenMatch ? decodeURIComponent(tokenMatch[1]) : '',
      };
    }
  }

  async pingApi({ retries = 4, timeoutMs = 20000 } = {}) {
    // Prefer /healthz (no DB) so Neon/Railway cold starts do not look like downtime.
    // Fall back to /health for older server deploys that lack /healthz.
    const base = this.getApiBaseUrlValue();
    const paths = ['/healthz', '/health'];
    let last = { ok: false, url: `${base}/healthz`, error: 'unreachable' };

    for (let attempt = 1; attempt <= retries; attempt++) {
      for (const path of paths) {
        const url = `${base}${path}`;
        try {
          const response = await requestJson('GET', url, { timeoutMs });
          if (response.ok) {
            return {
              ok: true,
              url,
              status: response.status,
              body: response.body,
              attempts: attempt,
            };
          }
          last = {
            ok: false,
            url,
            status: response.status,
            error: response.body?.error || `HTTP ${response.status}`,
            body: response.body,
          };
        } catch (err) {
          last = {
            ok: false,
            url,
            error: err.code || err.message,
          };
        }
      }
      // Railway / edge cold start — wait and retry before failing login.
      if (attempt < retries) {
        await sleep(Math.min(2000 * attempt, 6000));
      }
    }

    return { ...last, attempts: retries };
  }

  async exchangeHandoffCode(code) {
    const url = `${this.getApiBaseUrlValue()}/auth/desktop/exchange`;
    let response;
    try {
      response = await requestJson('POST', url, { headers:{'x-desktop-renewal':'1'}, bodyObj: { code } });
    } catch (err) {
      throw new Error(
        `Cannot reach API at ${url} (${err.code || err.message}). Is the server running?`
      );
    }
    if (!response.ok || !response.body.token) {
      throw new Error(response.body.message || 'Could not exchange login code');
    }
    return response.body;
  }

  async pollLogin(state, { timeoutMs = 180000, intervalMs = 1500, signal } = {}) {
    const generation = this.generation;
    const started = Date.now();
    const urlBase = `${this.getApiBaseUrlValue()}/auth/desktop/poll/${encodeURIComponent(state)}`;
    let lastNetworkError = null;

    while (Date.now() - started < timeoutMs) {
      if (signal?.aborted) {
        throw new Error('Login cancelled');
      }

      let response;
      try {
        response = await requestJson('GET', urlBase, {headers:{'x-desktop-renewal':'1'}});
        lastNetworkError = null;
      } catch (err) {
        // API restarts (nodemon) briefly drop the connection; keep polling.
        lastNetworkError = err;
        await sleep(intervalMs);
        continue;
      }

      if (response.ok && response.body.status === 'ready' && response.body.token) {
        if (generation !== this.generation) throw Error('Login cancelled');
        this.saveAccessToken(response.body.token,response.body);
        return this.fetchMe();
      }

      if (response.body.status === 'expired') {
        throw new Error('Login timed out in browser. Click Log in again.');
      }

      await sleep(intervalMs);
    }

    if (lastNetworkError) {
      throw new Error(
        `Cannot reach API at ${urlBase} (${lastNetworkError.code || lastNetworkError.message}). Is the server running on 127.0.0.1:8787?`
      );
    }

    throw new Error('Timed out waiting for browser sign-in. Keep the browser tab open and try again.');
  }

  async completeCallback(rawUrl) {
    const { code, token: directToken } = this.extractCallbackParams(rawUrl);
    const details = code ? await this.exchangeHandoffCode(code) : null;
    const token = details?.token || directToken;
    if (!token) {
      return { ok: false, error: 'AUTH_REQUIRED', message: 'Missing login code in callback' };
    }

    this.saveAccessToken(token,details);
    return this.fetchMe();
  }

  async fetchMe({ clearOnUnauthorized = false } = {}) {
    let token;
    try { token = await this.validToken(); }
    catch { return {ok:false,error:'API_UNREACHABLE',apiReachable:false}; }
    if (!token) {
      return { ok: false, error: 'AUTH_REQUIRED', message: 'Not logged in' };
    }

    const url = `${this.getApiBaseUrlValue()}/v1/me`;
    let response;
    try {
      response = await requestJson('GET', url, {
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch (err) {
      return {
        ok: false,
        status: 0,
        error: 'API_UNREACHABLE',
        apiReachable: false,
        message: `Cannot reach API at ${url} (${err.code || err.message})`,
      };
    }

    if (!response.ok) {
      // Never wipe the stored session from a status poll. Only AI/speech
      // callers pass clearOnUnauthorized=true for a confirmed auth failure.
      if (response.status === 401 && token === this.getAccessToken()) {
        clearTimeout(this.usage.timer);
        this.usage.stopIntent = 'end';
        this.usage.error = 'AUTH_REQUIRED';
        this.clearEntitlementCache();
      }
      if (response.status === 401 && clearOnUnauthorized && token === this.getAccessToken()) {
        this.clearSession();
        this.clearEntitlementCache();
      }
      const isAuth = response.status === 401;
      return {
        ok: false,
        status: response.status,
        error: response.body.error || (isAuth ? 'AUTH_REQUIRED' : 'ME_FAILED'),
        message: isAuth
          ? (response.body.message || 'Session expired. Please log in again.')
          : (response.body.message || 'Could not load account'),
        needsReauth: isAuth,
      };
    }

    if (token !== this.getAccessToken()) return {ok:false,error:'ACCOUNT_CHANGED'};
    this.loadMode(response.body.id);
    return { ok: true, user: response.body };
  }

  getStatus() {
    const token = this.getAccessToken();
    const base = this.getApiBaseUrlValue();
    if (this.pendingStatus?.token === token && this.pendingStatus.base === base)
      return this.pendingStatus.promise;
    const promise = this.readStatus().finally(() => {
      if (this.pendingStatus?.promise === promise) this.pendingStatus = null;
    });
    this.pendingStatus = {token,base,promise};
    return promise;
  }

  async readStatus() {
    const ping = await this.pingApi({ retries: 1, timeoutMs: 3500 });
    const hasToken = this.isLoggedIn();
    if (!hasToken) {
      this.loadMode(null);
      this.clearEntitlementCache();
      return {
        preference: this.preference,
        loggedIn: false,
        sessionPresent: false,
        apiBaseUrl: this.getApiBaseUrlValue(),
        loginUrl: this.getLoginUrl(),
        apiReachable: ping.ok,
        user: null,
        error: ping.ok ? null : `API unreachable (${ping.error || ping.status})`,
      };
    }

    // Do not clear the stored session just because /v1/me failed (wrong API URL,
    // server restart, expired short Clerk JWT, etc.). Opening Settings must not
    // log the user out.
    const originalToken = this.getAccessToken();
    const me = ping.ok ? await this.fetchMe({ clearOnUnauthorized: false })
      : { ok:false, error:'API_UNREACHABLE', message:'Offline. Your account is still signed in.' };
    if (me.ok && me.user) {
      // Keep entitlement cache in sync so mic/badge can use it without another /me.
      const entitled = !!me.user?.entitlements?.managedAi;
      this._entitlementCache = {
        at: Date.now(),
        value: {
          entitled,
          mode: entitled ? 'managed' : 'byok',
          user: me.user,
        },
      };
    }
    let confirmedPayment, availableSeconds, testPlan, testPlans, overview, refreshFailed = false;
    const testCheckout = ping.body?.testCheckout === true;
    if (me.ok && testCheckout && !me.user?.entitlements?.managedAi) {
      const headers = { Authorization: 'Bearer ' + this.getAccessToken() };
      const base = this.getApiBaseUrlValue();
      const pending = this._checkout;
      if (pending?.paymentId && pending.base === base && pending.generation === this.generation) {
        const result = await requestJson('POST', base + '/v1/billing/payments/' + pending.paymentId + '/refresh',
          { headers, timeoutMs: 5000 }).catch(() => null);
        if (result?.ok && result.body?.status === 'paid' && this._checkout === pending) {
          confirmedPayment = result.body;
          this._checkout = null;
        }
        if (!result?.ok) refreshFailed = true;
      }
      const [usage, history, plans] = await Promise.all([
        this.usage.send('current'),
        requestJson('GET', base + '/v1/billing/overview', { headers, timeoutMs: 5000 }).catch(() => null),
        requestJson('GET', base + '/v1/billing/plans', { timeoutMs: 5000 }).catch(() => null),
      ]);
      availableSeconds = usage.remainingSeconds;
      if (usage.error || !plans?.ok) refreshFailed = true;
      if (history?.ok) overview = history.body;
      else refreshFailed = true;
      testPlans = plans?.ok ? plans.body.plans : [];
      testPlan = this._checkout?.paymentId ? this._checkout.plan : testPlans[0];
    }
    if (originalToken !== this.getAccessToken()) return this.readStatus();
    const needsReauth = !!(me.needsReauth || me.status === 401);
    return {
      availableSeconds, refreshFailed, usageState: this.usage.snapshot(),
      testPlan, testPlans, overview, preference: this.preference,
      confirmedPayment, pendingPaymentId: this._checkout?.paymentId,
      checkoutPending: !!this._checkout?.paymentId,
      monthlyLimit: ping.body?.monthlyLimit,
      testCheckout,
      loggedIn: !!me.ok || hasToken,
      sessionPresent: hasToken,
      apiBaseUrl: this.getApiBaseUrlValue(),
      loginUrl: this.getLoginUrl(),
      apiReachable: ping.ok && me.error !== 'API_UNREACHABLE',
      user: me.ok ? me.user : null,
      needsReauth: needsReauth && !me.ok,
      error: me.ok
        ? null
        : (needsReauth
          ? (me.message || 'Session expired. Please log in again.')
          : (me.message || 'Signed in locally, but account details could not be refreshed')),
    };
  }

  async getManagedAccess(options = {}) {
    if (this.usage.starting) await this.usage.queue;
    const state = this.usage.snapshot();
    // A paid session takes precedence over a stale saved BYOK preference.
    if (state.managed || state.requireChoice || state.starting) {
      if (state.managed && this.isLoggedIn()) return {entitled:true, mode:'managed', prepaid:true};
      return {entitled:false, mode:'blocked', requiresConsent:true, needsReauth:state.error === 'AUTH_REQUIRED'};
    }
    if (this.preference === 'personal') return {entitled:false,mode:'byok'};
    const access = await this.resolveAccess(options);
    if (this.usage.snapshot().requireChoice) return this.getManagedAccess(options);
    if (this.preference === 'personal') return {entitled:false,mode:'byok'};
    if (this.preference === 'managed' && !access.entitled) {
      return {...access, mode:'blocked', requiresConsent:true};
    }
    return access;
  }

  async resolveAccess({ force = false } = {}) {
    const usage = this.usage.snapshot();
    if (usage.error === 'AUTH_REQUIRED') return { entitled: false, mode: 'blocked', requiresConsent: true, needsReauth: true };
    if (this.isLoggedIn() && usage.managed) return { entitled: true, mode: 'managed', prepaid: true };
    if (usage.requireChoice) return { entitled: false, mode: 'blocked', requiresConsent: true };
    if (!this.isLoggedIn()) {
      return { entitled: false, mode: 'byok', user: null };
    }

    const now = Date.now();
    if (!force && this._entitlementCache && now - this._entitlementCache.at < 60_000) {
      return this._entitlementCache.value;
    }

    // Status/entitlement refresh must not wipe the session on 401 — that was
    // logging users out every ~60s when a short Clerk JWT expired mid-session.
    const me = await this.fetchMe({ clearOnUnauthorized: false });
    if (!me.ok) {
      const isAuthFailure = !!(
        me.needsReauth
        || me.status === 401
        || me.error === 'AUTH_REQUIRED'
      );
      const isApiUnreachable = me.error === 'API_UNREACHABLE' || me.apiReachable === false;

      // Keep prior entitlement only for transient API/network failures.
      // Confirmed auth failures must not keep advertising managed Cloud mode.
      if (!isAuthFailure && this._entitlementCache?.value?.entitled) {
        return {
          ...this._entitlementCache.value,
          stale: true,
          apiReachable: !isApiUnreachable,
          error: me.message,
        };
      }

      const value = {
        entitled: false,
        mode: 'byok',
        user: isAuthFailure ? (this._entitlementCache?.value?.user || null) : null,
        error: isAuthFailure
          ? (me.message || 'Session expired. Please log in again.')
          : me.message,
        sessionPresent: this.isLoggedIn(),
        needsReauth: isAuthFailure,
        apiReachable: !isApiUnreachable,
      };
      this._entitlementCache = { at: now, value };
      return value;
    }

    const entitled = !!me.user?.entitlements?.managedAi;
    const value = {
      entitled,
      mode: entitled ? 'managed' : 'byok',
      user: me.user,
    };
    this._entitlementCache = { at: now, value };
    return value;
  }

  clearEntitlementCache() {
    this._entitlementCache = null;
  }

  async billingRecord(path) {
    const generation = this.generation;
    const base = this.getApiBaseUrlValue();
    const current = () => generation === this.generation && base === this.getApiBaseUrlValue();
    const token = await this.validToken();
    if (!token || !current()) return null;
    const response = await requestJson('GET', base + '/v1/billing/' + path, {
      headers: { Authorization: 'Bearer ' + token }, timeoutMs: 7000,
    });
    return current() && response.ok ? response.body : null;
  }

  async startCheckout(selectedId) {
    const token = await this.validToken();
    if (!token) {
      return { ok: false, error: 'AUTH_REQUIRED', message: 'Log in first' };
    }

    const url = `${this.getApiBaseUrlValue()}/v1/billing/checkout`;
    let response;
    try {
      const base = this.getApiBaseUrlValue();
      const existing = this._checkout;
      const retry = existing?.paymentId && existing.generation === this.generation && existing.base === base;
      if (retry && selectedId && existing.planId !== selectedId) return { ok:false, message:'Refresh to check your pending order first.' };
      if (!retry) {
        const catalogue = await requestJson('GET', base + '/v1/billing/plans');
        const plans = catalogue.body?.plans;
        if (!catalogue.ok || !plans?.length) return { ok:false, message:'No test packs available. Refresh and try again.' };
        const plan = selectedId ? plans.find(p => p.id === selectedId) : plans[0];
        if (!plan) return { ok:false, message:'Pack changed. Refresh and try again.' };
        if (token !== this.getAccessToken()) return { ok:false, message:'Account changed. Refresh before checkout.' };
        if (existing?.generation !== this.generation || existing.base !== base || existing.planId !== plan.id) {
          this._checkout = { generation:this.generation, base, planId:plan.id, plan, key:crypto.randomUUID() };
        }
      }
      const pending = this._checkout;
      const planId = pending.planId;
      response = await requestJson('POST', url, {
        headers: { Authorization: `Bearer ${token}` },
        bodyObj: { planId, idempotencyKey: pending.key },
      });
      if (this._checkout !== pending) return { ok:false, message:'Account changed. Refresh before checkout.' };
      if (response.ok) pending.paymentId = response.body.paymentId;
      if (response.body?.status === 'paid' && this._checkout === pending) this._checkout = null;
    } catch (err) {
      return {
        ok: false,
        error: 'API_UNREACHABLE',
        message: `Cannot reach API at ${url} (${err.code || err.message})`,
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        error: response.body.error || 'CHECKOUT_FAILED',
        message: response.body.message || 'Checkout failed',
      };
    }

    return { ok: true, ...response.body };
  }
}

module.exports = AuthService;
