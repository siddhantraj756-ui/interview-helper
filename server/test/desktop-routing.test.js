'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('crypto');
const { startTestServer, closeDb, query, testToken } = require('./helpers');
const AuthService = require('../../src/services/auth.service');
const ProviderManager = require('../../src/services/provider-manager');
const ManagedAiClient = require('../../src/services/managed-ai.client');

test('chat during Start, heartbeat response loss, pause and personal mode reconcile to one wallet', async t => {
  Object.assign(process.env, { PAYMENT_PROVIDER:'razorpay_test', RAZORPAY_KEY_ID:'rzp_test_fixture',
    RAZORPAY_KEY_SECRET:'fixture', RAZORPAY_WEBHOOK_SECRET:'fixture', FREE_ACCESS_EMAILS:'' });
  const ctx = await startTestServer();
  t.after(async () => { await ctx.close(); await closeDb(); });
  const token = testToken(randomUUID()+'@opencluely.test');
  t.mock.method(globalThis, 'fetch', async () => new Response(
    'data: {"candidates":[{"content":{"parts":[{"text":"managed answer"}]}}]}\n\n'));
  const getApiBaseUrl = () => ctx.baseUrl;
  const auth = new AuthService({getApiBaseUrl,credentialStore:{get:()=>token}});
  const me = await auth.fetchMe();
  const wallet = require('../src/credits/service').createCreditService();
  await wallet.apply(me.user.id,{kind:'grant',sourceType:'purchase',sourceId:randomUUID(),operationId:randomUUID(),seconds:180});
  auth.saveMode('personal');
  let personal = 0;
  const manager = new ProviderManager({
    getManagedAccess:()=>auth.getManagedAccess(),
    managedAiClient:new ManagedAiClient({getApiBaseUrl,getAccessToken:()=>token,getSessionHeaders:()=>auth.usage.managedHeaders()}),
    geminiService:{buildGeminiRequest:()=>({contents:[]})},
    credentialStore:{get:key=>key==='openai'?'fixture':''},
    openaiProvider:{generate:async()=>{personal++;return {response:'personal answer'};}}
  });
  const chat = () => manager.processTextWithSkillStream('hi','interview');
  const [start,answer] = await Promise.all([auth.usage.send('start'),chat()]);
  assert.equal(start.managed,true);
  assert.equal(answer.metadata.mode,'managed');
  const original = auth.usage.request;
  let lose = true;
  auth.usage.request = async (...args) => {
    const result = await original(...args);
    if (lose && args[1].endsWith('/heartbeat')) { lose=false; throw Error('lost response'); }
    return result;
  };
  await new Promise(resolve=>setTimeout(resolve,1100));
  assert.equal((await auth.usage.send('heartbeat')).managed,true);
  assert.equal(auth.usage.state.session.revision,2);
  assert.equal((await chat()).metadata.mode,'managed');
  await auth.usage.send('pause');
  await assert.rejects(chat(),/Use my keys/);
  assert.equal(personal,0);
  assert.equal((await auth.changeMode('personal')).ok,true);
  assert.equal((await chat()).metadata.mode,'byok');
  assert.equal(personal,1);
  const {rows:[s]} = await query('SELECT * FROM usage_sessions WHERE user_id=$1',[me.user.id]);
  assert.equal(s.status,'ended');
  const balance = await wallet.balance(me.user.id);
  assert.equal(balance.availableSeconds,180-s.consumed_seconds);
  assert.equal(balance.reservedSeconds,0);
  assert.equal(Number((await query('SELECT request_count FROM usage_counters WHERE user_id=$1',[me.user.id])).rows[0].request_count),2);
});
