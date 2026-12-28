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

test('mode survives restart and stays separate by account and API', async t => {
  const fs = require('node:fs');
  const dir = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'oc-modes-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const make = () => new AuthService({modeDirectory:dir, credentialStore:memoryCredentials({clerkAccessToken:'fixture'})});
  const first = make();
  first.loadMode('one');
  assert.equal((await first.changeMode('personal')).ok,true);
  const second = make();
  second.loadMode('one');
  assert.equal(second.preference,'personal');
  second.loadMode('two');
  assert.equal(second.preference,null);
  await second.changeMode('managed');
  second.loadMode('one');
  assert.equal(second.preference,'personal');
  second.getApiBaseUrl = ()=>'http://localhost:7777';
  second.loadMode('one');
  assert.equal(second.preference,null);
  second.clearSession();
  assert.equal(second.preference,null);
  assert.equal((await second.changeMode('managed')).error,'AUTH_REQUIRED');
});

test('offline account refresh retains credentials and returns promptly', {timeout:5000}, async () => {
  const auth = new AuthService({credentialStore:memoryCredentials({clerkAccessToken:'fixture'}),
    getApiBaseUrl:()=> 'http://127.0.0.1:9'});
  const status = await auth.getStatus();
  assert.equal(status.apiReachable,false);
  assert.equal(status.loggedIn,true);
  assert.equal(status.needsReauth,false);
  assert.equal(auth.getAccessToken(),'fixture');
});

test('switching to personal after lost Start reconciles and ends the hold in one click', async () => {
  const auth = new AuthService({ credentialStore:memoryCredentials({clerkAccessToken:'fixture'}) });
  auth.loadMode('test');
  const actions = [];
  auth.usage.request = async (method,url) => {
    const action = url.split('/').pop();
    actions.push(action);
    if (action === 'sessions') throw Error('start response lost');
    return {ok:true,body:{serverTime:new Date(),availableSeconds:60,session:{
      id:'session',revision:1,owned:true,status:action==='end'?'ended':'active',
      confirmedAt:new Date(),authorizedUntil:new Date(Date.now()+30000),reservedSeconds:30
    }}};
  };
  await auth.usage.send('start');
  assert.equal((await auth.getManagedAccess()).requiresConsent,true);
  assert.equal((await auth.changeMode('personal')).ok,true);
  assert.deepEqual(actions,['sessions','current','end']);
  assert.equal((await auth.getManagedAccess()).mode,'byok');
});
