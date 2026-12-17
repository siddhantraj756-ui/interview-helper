const test = require('node:test');
const assert = require('node:assert/strict');
const AuthService = require('../src/services/auth.service');

function memoryCredentials(initial = {}) {
  const store = { ...initial };
  return {
    get(key) {
      return store[key] || '';
    },
    save(updates) {
      Object.assign(store, updates);
    },
  };
}

test('getManagedAccess drops entitlement on confirmed 401 (needs reauth)', async () => {
  const auth = new AuthService({
    credentialStore: memoryCredentials({ clerkAccessToken: 'stale-token' }),
    getApiBaseUrl: () => 'http://127.0.0.1:9',
  });
  auth._entitlementCache = {
    at: Date.now(),
    value: { entitled: true, mode: 'managed', user: { id: 'u1', email: 'a@b.c' } },
  };
  auth.fetchMe = async () => ({
    ok: false,
    status: 401,
    error: 'AUTH_REQUIRED',
    needsReauth: true,
    message: 'Session expired. Please log in again.',
  });

  const access = await auth.getManagedAccess({ force: true });
  assert.equal(access.entitled, false);
  assert.equal(access.mode, 'byok');
  assert.equal(access.needsReauth, true);
  assert.match(String(access.error || ''), /session expired|log in again/i);
  assert.equal(auth.isLoggedIn(), true, 'status poll must not wipe the stored token');
});

test('getManagedAccess keeps stale entitlement on API unreachable', async () => {
  const auth = new AuthService({
    credentialStore: memoryCredentials({ clerkAccessToken: 'tok' }),
    getApiBaseUrl: () => 'http://127.0.0.1:9',
  });
  auth._entitlementCache = {
    at: Date.now(),
    value: { entitled: true, mode: 'managed', user: { id: 'u1' } },
  };
  auth.fetchMe = async () => ({
    ok: false,
    status: 0,
    error: 'API_UNREACHABLE',
    apiReachable: false,
    message: 'Cannot reach API',
  });

  const access = await auth.getManagedAccess({ force: true });
  assert.equal(access.entitled, true);
  assert.equal(access.stale, true);
  assert.equal(access.apiReachable, false);
  assert.equal(access.needsReauth, undefined);
});

test('getManagedAccess returns byok when logged out', async () => {
  const auth = new AuthService({
    credentialStore: memoryCredentials(),
    getApiBaseUrl: () => 'http://127.0.0.1:9',
  });
  const access = await auth.getManagedAccess({ force: true });
  assert.equal(access.entitled, false);
  assert.equal(access.mode, 'byok');
});
