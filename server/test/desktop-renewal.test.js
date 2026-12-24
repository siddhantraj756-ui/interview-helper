'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('crypto');
const { once } = require('events');
const WebSocket = require('ws');
require('../src/speech/azure-recognizer').createAzureRecognizer = () => ({
  async start() {}, async stop() {}, write() {}
});
const { startTestServer, request, testToken, closeDb, query } = require('./helpers');
const { attachSpeechWebSocket } = require('../src/speech/ws');
const { verifyDesktopSession } = require('../src/auth/desktop-session');
const AuthService = require('../../src/services/auth.service');
after(closeDb);

test('renew once across account, speech and heartbeat, then revoke', {timeout:30000}, async t => {
  Object.assign(process.env, { PAYMENT_PROVIDER:'razorpay_test', RAZORPAY_KEY_ID:'rzp_test_fixture',
    RAZORPAY_KEY_SECRET:'fixture', RAZORPAY_WEBHOOK_SECRET:'fixture', FREE_ACCESS_EMAILS:'' });
  const ctx = await startTestServer();
  const wss = attachSpeechWebSocket(ctx.server);
  t.after(async () => {
    for (const socket of wss.clients) socket.terminate();
    wss.close();
    await ctx.close();
  });
  const store = {};
  const auth = new AuthService({ getApiBaseUrl:()=>ctx.baseUrl,
    credentialStore:{get:k=>store[k],save:o=>Object.assign(store,o)} });
  const post = (route, body) => request(ctx.port,'POST','/auth/desktop/'+route,{body});
  async function login() {
    const state = randomUUID();
    assert.equal((await post('handoff',{state,token:testToken(randomUUID()+'@opencluely.test')})).status,200);
    return auth.pollLogin(state,{timeoutMs:3000});
  }
  const me = await login();
  const id = verifyDesktopSession(auth.getAccessToken()).loginId;
  assert.ok(id);
  const wallet = require('../src/credits/service').createCreditService();
  await wallet.apply(me.user.id,{kind:'grant',sourceType:'purchase',sourceId:randomUUID(),operationId:randomUUID(),seconds:180});
  assert.equal((await auth.usage.send('start')).managed,true);
  const original = auth.usage.managedHeaders();
  await query("UPDATE desktop_logins SET access_until=now()+interval '5 seconds' WHERE id=$1",[id]);
  const headers = {Authorization:'Bearer '+auth.getAccessToken(),'x-client-version':'1.0.33',...original};
  const created = await request(ctx.port,'POST','/v1/speech/sessions',{headers,body:{}});
  assert.equal(created.status,201);
  const ws = new WebSocket('ws://127.0.0.1:'+ctx.port+'/v1/speech/ws?sessionId='+created.json.sessionId,{headers});
  await once(ws,'open');
  let calls = 0;
  ctx.server.prependListener('request',req=>{ if (req.url==='/auth/desktop/renew') calls++; });
  const old = auth.renewal();
  store.desktopRenewal = JSON.stringify({...old,renewAt:0});
  const [token,beat,user] = await Promise.all([auth.validToken(),auth.usage.send('heartbeat'),auth.fetchMe()]);
  assert.equal(calls,1);
  assert.equal(verifyDesktopSession(token).loginId,id);
  assert.equal(beat.managed,true);
  assert.equal(user.user.id,me.user.id);
  assert.deepEqual(auth.usage.managedHeaders(),original);
  await new Promise(resolve=>setTimeout(resolve,5400));
  assert.equal(ws.readyState,WebSocket.OPEN);
  const pair = {refreshToken:old.refreshToken,nextToken:auth.renewal().refreshToken};
  assert.equal((await post('renew',pair)).status,200);
  assert.equal((await post('renew',{...pair,nextToken:randomBytes(32).toString('base64url')})).status,401);
  await auth.usage.stop();
  const {rows} = await query('SELECT * FROM usage_sessions WHERE user_id=$1',[me.user.id]);
  assert.equal(rows.length,1);
  assert.equal(rows[0].status,'ended');
  const balance = await wallet.balance(me.user.id);
  assert.equal(balance.availableSeconds,180-rows[0].consumed_seconds);
  assert.equal(balance.reservedSeconds,0);
  await auth.logout();
  assert.equal((await post('renew',pair)).status,401);
  assert.equal((await query('SELECT id FROM desktop_logins WHERE id=$1',[id])).rowCount,0);
  await login();
  const second = verifyDesktopSession(auth.getAccessToken()).loginId;
  await query("UPDATE desktop_logins SET expires_at=now()-interval '1 second' WHERE id=$1",[second]);
  store.desktopRenewal = JSON.stringify({...auth.renewal(),renewAt:0});
  assert.ok(!await auth.validToken());
  assert.ok(!auth.isLoggedIn());
  const suspended = await login();
  await query("UPDATE users SET status='suspended' WHERE id=$1",[suspended.user.id]);
  store.desktopRenewal = JSON.stringify({...auth.renewal(),renewAt:0});
  assert.ok(!await auth.validToken());
  assert.ok(!auth.isLoggedIn());
});
