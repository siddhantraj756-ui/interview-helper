'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('crypto');
const { once } = require('events');
const WebSocket = require('ws');
let finalTranscript;
let stops = 0, writes = 0, calls = 0;
require('../src/speech/azure-recognizer').createAzureRecognizer = ({onFinal}) => ({
  async start() { finalTranscript = onFinal; }, async stop() { stops++; }, write() { writes++; }
});
require('../src/providers/platform').generateManagedText = async (payload, delta) => {
  calls++;
  delta('answer');
  return { response: 'answer' };
};
const { startTestServer, request, testToken, closeDb, query } = require('./helpers');
const { attachSpeechWebSocket } = require('../src/speech/ws');
const { createCreditService } = require('../src/credits/service');
after(closeDb);
test('A8 and prepaid ownership, concurrent chat/image, speech reconnect and pause', {timeout: 60000}, async t => {
  Object.assign(process.env, { PAYMENT_PROVIDER: 'razorpay_test', RAZORPAY_KEY_ID: 'rzp_test_fixture',
    RAZORPAY_KEY_SECRET: 'fixture', RAZORPAY_WEBHOOK_SECRET: 'hook', FREE_ACCESS_EMAILS: '' });
  const ctx = await startTestServer();
  const wss = attachSpeechWebSocket(ctx.server);
  t.after(async () => { for (const ws of wss.clients) ws.terminate(); wss.close(); await ctx.close(); });
  const id = randomUUID();
  const headers = { Authorization: 'Bearer ' + testToken(randomUUID()+'@opencluely.test'),
    'x-session-device': randomUUID(), 'x-usage-session': id, 'x-client-version': '1.0.33' };
  const get = path => request(ctx.port, 'GET', '/v1/'+path, { headers });
  const post = (path,body,extra) => request(ctx.port,'POST','/v1/'+path,{headers:{...headers,...extra},body});
  const user = (await get('me')).json;
  assert.ok(user.id);
  const usage = 'usage/sessions', ai = 'ai/responses', speech = 'speech/sessions';
  for (const [path,body] of [[ai,{text:'chat'}],[ai,{imageBase64:'AAAA'}],[speech,{}]]) {
    assert.equal((await post(path,body)).status,403);
  }
  assert.equal((await post(usage,{id})).json.error,'CREDITS_INSUFFICIENT');
  assert.equal((await get('billing/plans')).status,200);
  await createCreditService().apply(user.id,{kind:'grant',sourceType:'purchase',sourceId:randomUUID(),operationId:randomUUID(),seconds:3600});
  assert.equal((await post(usage,{id})).status,200);
  assert.equal((await post(ai,{text:'wrong'},{'x-session-device':randomUUID()})).status,403);
  assert.equal((await post(speech,{}, {'x-usage-session':randomUUID()})).status,403);
  async function connect(){
    const created = await post(speech,{});
    assert.equal(created.status,201);
    const ws = new WebSocket('ws://127.0.0.1:'+ctx.port+'/v1/speech/ws?sessionId='+created.json.sessionId,{headers});
    await once(ws,'open');
    ws.send(Buffer.alloc(1600));
    return ws;
  }
  const first = await connect();
  const answers = await Promise.all([post(ai,{text:'chat'}),post(ai,{imageBase64:'AAAA'})]);
  for(const r of answers) assert.match(r.raw,/answer/);
  assert.equal(calls,2);
  assert.ok(writes);
  // Keep SQL wall time real for stream checks. Advance each billing interval
  // by moving the fixture's last confirmation back 15 seconds.
  let revision = 1;
  const { createUsageService } = require('../src/usage/sessions');
  async function advanceQuarterHour() {
    for (let i=0; i<60; i++) {
      const { rows: [row] } = await query("UPDATE usage_sessions SET confirmed_at=NOW()-interval '15 seconds', authorized_until=NOW()+interval '15 seconds' WHERE id=$1 RETURNING confirmed_at", [id]);
      const api = createUsageService({clock: () => new Date(+row.confirmed_at+15000)});
      const state = await api.run(user.id,'heartbeat',{id, deviceId:headers['x-session-device'],revision:revision++});
      assert.equal(state.session.consumedSeconds, (revision-1)*15);
    }
  }
  await advanceQuarterHour();
  const disconnected = once(first,'close');
  const second = await connect();
  await disconnected;
  await Promise.all([post(ai,{text:'chat'}),post(ai,{imageBase64:'AAAA'})]);
  assert.equal(calls,4);
  const answered = new Promise(resolve => second.on('message', data => {
    if (JSON.parse(data).type === 'llm_done') resolve();
  }));
  finalTranscript('Can you explain how database transactions work?');
  await answered;
  assert.equal(calls,5);
  await advanceQuarterHour();
  const wallet = await createCreditService().balance(user.id);
  assert.equal(wallet.availableSeconds + wallet.reservedSeconds, 1800);
  const closed = once(second,'close');
  assert.equal((await post(usage+'/'+id+'/pause',{revision:revision++})).status,200);
  await closed;
  assert.equal(stops,2);
  assert.equal((await post(speech,{})).status,403);
  assert.equal((await post(ai,{text:'paused'})).status,403);
  assert.equal((await post(usage+'/'+id+'/resume',{revision:revision++})).status,200);
  assert.equal((await get('ai/status')).json.entitlements.managedAi,true);
  const third = await connect();
  const suspended = once(third,'close');
  await query("UPDATE users SET status='suspended' WHERE id=$1",[user.id]);
  await suspended;
  assert.equal(stops,3);
  await query("UPDATE users SET status='active' WHERE id=$1",[user.id]);
  await post(usage+'/'+id+'/end',{revision:revision++});
  assert.equal((await get('speech/status')).json.entitlements.managedSpeech,false);
  await query("INSERT INTO subscriptions(user_id,plan_code,status,period_start,period_end) VALUES ($1,'legacy','active',NOW()-interval '2 days',NOW()-interval '1 day')",[user.id]);
  for(const path of ['me' ,'billing/subscription','ai/status','speech/status']){
    assert.equal((await get(path)).json.entitlements.managedAi,false);
  }
});

test('interactive renewal, expiry and legacy 30-day override', t => {
  const { signDesktopSession, verifyDesktopSession } = require('../src/auth/desktop-session');
  const original = Date.now();
  let now = original;
  t.mock.method(Date,'now',()=>now);
  process.env.DESKTOP_SESSION_TTL_SECONDS = '2592000';
  const sign = () => signDesktopSession({subject:'desktop-test'});
  const token = sign();
  now += 3599000;
  assert.equal(verifyDesktopSession(token).subject,'desktop-test');
  now += 1000;
  assert.throws(()=>verifyDesktopSession(token),{status:401});
  assert.equal(verifyDesktopSession(sign()).subject,'desktop-test');
});

test('managed rate and concurrency limits release independently of billing', () => {
  const {acquire} = require('../src/usage/limits');
  const uid = randomUUID();
  const active = [acquire(uid,0),acquire(uid,0),acquire(uid,0)];
  assert.throws(()=>acquire(uid,0),{status:429});
  active.forEach(release=>release());
  for(let n=3;n<30;n++) acquire(uid,0)();
  assert.throws(()=>acquire(uid,59999),{status:429});
  acquire(uid,60000)();
});

test('open speech closes at a legacy term deadline without a second request', {timeout:15000}, async t => {
  const ctx = await startTestServer();
  const wss = attachSpeechWebSocket(ctx.server);
  t.after(async () => { for (const ws of wss.clients) ws.terminate(); wss.close(); await ctx.close(); });
  const headers = {Authorization:'Bearer '+testToken(randomUUID()+'@opencluely.test'),'x-client-version':'1.0.33'};
  const user = (await request(ctx.port,'GET','/v1/me',{headers})).json;
  await query("INSERT INTO subscriptions(user_id,plan_code,status,period_start,period_end) VALUES ($1,'legacy','active',NOW()-interval '1 day',NOW()+interval '2 seconds')",[user.id]);
  const created = await request(ctx.port,'POST','/v1/speech/sessions',{headers,body:{}});
  assert.equal(created.status,201);
  const ws = new WebSocket('ws://127.0.0.1:'+ctx.port+'/v1/speech/ws?sessionId='+created.json.sessionId,{headers});
  await once(ws,'open');
  await once(ws,'close');
  assert.equal((await request(ctx.port,'GET','/v1/me',{headers})).json.entitlements.managedAi,false);
});

for (const limit of ['login','balance']) test('open prepaid socket stops at '+limit+' expiry', {timeout:15000}, async t => {
  const ctx = await startTestServer();
  const wss = attachSpeechWebSocket(ctx.server);
  t.after(async () => { for (const ws of wss.clients) ws.terminate(); wss.close(); await ctx.close(); });
  const { signDesktopSession } = require('../src/auth/desktop-session');
  const email = randomUUID()+'@opencluely.test';
  const identity = {subject:randomUUID(),email};
  const id = randomUUID();
  const headers = {Authorization:'Bearer '+signDesktopSession(identity),'x-client-version':'1.0.33',
    'x-session-device':randomUUID(),'x-usage-session':id};
  const post = (path,body) => request(ctx.port,'POST','/v1/'+path,{headers,body});
  const user = (await request(ctx.port,'GET','/v1/me',{headers})).json;
  const amount = limit === 'login' ? 90 : 2;
  await createCreditService().apply(user.id,{kind:'grant',sourceType:'purchase',sourceId:randomUUID(),operationId:randomUUID(),seconds:amount});
  if (limit === 'login') {
    const past = Date.now()-3596000;
    const mock = t.mock.method(Date,'now',()=>past);
    headers.Authorization='Bearer '+signDesktopSession(identity);
    mock.mock.restore();
  }
  assert.equal((await post('usage/sessions',{id})).status,200);
  const created = await post('speech/sessions',{});
  assert.equal(created.status,201);
  const ws = new WebSocket('ws://127.0.0.1:'+ctx.port+'/v1/speech/ws?sessionId='+created.json.sessionId,{headers});
  await once(ws,'open');
  await once(ws,'close');
  if (limit === 'login') {
    assert.equal((await post('usage/sessions/'+id+'/heartbeat',{revision:1})).status,401);
    assert.equal((await post('ai/responses',{text:'expired'})).status,401);
    headers.Authorization='Bearer '+signDesktopSession(identity);
    assert.equal((await request(ctx.port,'GET','/v1/me',{headers})).status,200);
  } else {
    assert.equal((await post('ai/responses',{text:'expired'})).status,403);
    assert.equal((await post('usage/sessions/'+id+'/heartbeat',{revision:1})).json.session.status,'exhausted');
  }
});
