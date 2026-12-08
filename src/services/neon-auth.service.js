function collectCookies(headers) {
  const setCookies = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : [headers.get('set-cookie') || ''];
  return setCookies.flatMap(value => value.split(/,(?=\s*[^;,]+=)/))
    .map(value => value.split(';', 1)[0].trim())
    .filter(Boolean)
    .join('; ');
}

function extractPayloadToken(payload) {
  const session = payload?.session || payload?.data?.session;
  return session?.token || session?.access_token || null;
}

function decodeExpiry(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return Number(payload.exp) * 1000;
  } catch {
    return 0;
  }
}

class NeonAuthService {
  constructor({ authBaseUrl, credentialStore, fetchImpl = global.fetch } = {}) {
    this.authBaseUrl = String(authBaseUrl || process.env.OPENCLUELY_NEON_AUTH_BASE_URL || '').replace(/\/+$/, '');
    this.credentials = credentialStore;
    this.fetch = fetchImpl;
    this.accessToken = null;
    this.user = null;
  }

  async signIn(email, password) {
    return this._authenticate('/sign-in/email', { email, password, rememberMe: true });
  }

  async signUp(name, email, password) {
    return this._authenticate('/sign-up/email', { name, email, password });
  }

  async _authenticate(path, body) {
    if (!this.authBaseUrl) throw new Error('Neon Auth URL is not configured. Set OPENCLUELY_NEON_AUTH_BASE_URL.');
    const response = await this.fetch(`${this.authBaseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000)
    });
    const payload = await this._readResponse(response);
    if (!response.ok) throw new Error(payload.message || payload.error || 'Neon Auth rejected the request.');

    const token = response.headers.get('set-auth-jwt') || extractPayloadToken(payload);
    const cookie = collectCookies(response.headers);
    if (!token || !cookie) throw new Error('Neon Auth did not return a session. Check the Neon Auth configuration and email verification settings.');
    this.credentials.save({ neonAuthCookie: cookie });
    this.accessToken = token;
    this.user = payload.user || payload.data?.user || null;
    return { authenticated: true, user: this.user };
  }

  async getAccessToken() {
    if (this.accessToken && decodeExpiry(this.accessToken) > Date.now() + 60000) return this.accessToken;
    if (!this.authBaseUrl) return null;
    const cookie = this.credentials?.get('neonAuthCookie');
    if (!cookie) return null;

    const response = await this.fetch(`${this.authBaseUrl}/get-session`, {
      headers: { Cookie: cookie, accept: 'application/json' },
      signal: AbortSignal.timeout(10000)
    });
    if (response.status === 401 || response.status === 403) {
      this._clearLocalSession();
      return null;
    }
    const payload = await this._readResponse(response);
    if (!response.ok) throw new Error(payload.message || 'Could not refresh the Neon Auth session.');

    const token = response.headers.get('set-auth-jwt') || extractPayloadToken(payload);
    if (!token) {
      this._clearLocalSession();
      return null;
    }
    const updatedCookie = collectCookies(response.headers);
    if (updatedCookie) this.credentials.save({ neonAuthCookie: updatedCookie });
    this.accessToken = token;
    this.user = payload.user || payload.data?.user || this.user;
    return token;
  }

  async getSessionStatus() {
    const token = await this.getAccessToken();
    return { authenticated: !!token, user: token ? this.user : null };
  }

  async signOut() {
    const cookie = this.credentials?.get('neonAuthCookie');
    try {
      if (cookie && this.authBaseUrl) {
        const response = await this.fetch(`${this.authBaseUrl}/sign-out`, {
          method: 'POST',
          headers: { Cookie: cookie, 'Content-Type': 'application/json' },
          body: '{}',
          signal: AbortSignal.timeout(10000)
        });
        if (!response.ok) throw new Error(`Neon Auth sign-out failed (${response.status}).`);
      }
    } finally {
      this._clearLocalSession();
    }
    return { authenticated: false };
  }

  _clearLocalSession() {
    this.accessToken = null;
    this.user = null;
    this.credentials?.save({ neonAuthCookie: null });
  }

  async _readResponse(response) {
    try {
      const payload = await response.json();
      return payload && typeof payload === 'object' ? payload : {};
    } catch {
      if (response.ok) throw new Error('Neon Auth returned an invalid response.');
      return {};
    }
  }
}

module.exports = { NeonAuthService, collectCookies, decodeExpiry };
