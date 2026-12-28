'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { query, closeDb } = require('./helpers');
const { createCreditService } = require('../src/credits/service');
const { createUsageService } = require('../src/usage/sessions');
const { upsertUser } = require('../src/users/service');
const { report } = require('../src/admin/service');
const { meter, estimate } = require('../src/usage/meter');
const { generateManagedText } = require('../src/providers/platform');

after(closeDb);

test('stream usage, audio, margin, isolation and missing prices', async t => {
  const rates = {
    'openai/model-a': { input:100, output:400 },
    'gemini/model-b': { input:50, output:200 },
    'azure/speech': { hour:36 },
  };
  Object.assign(process.env, { OPENAI_API_KEY:'fixture', OPENAI_MODEL:'model-a',
    GEMINI_MODEL:'model-b', PROVIDER_RATES_INR:JSON.stringify(rates) });
  const user = await upsertUser({ loginSubject:randomUUID(), email:randomUUID()+'@example.test' });
  const account = { userId:user.id, lease:randomUUID() };
  const wallet = createCreditService();
  await wallet.apply(user.id, { kind:'grant', sourceType:'support', sourceId:randomUUID(), operationId:randomUUID(), seconds:600 });
  const { rows:[{from_date:from}] } = await query('SELECT clock_timestamp() AS from_date');
  await createUsageService().run(user.id,'start',{ deviceId:randomUUID(),id:account.lease });
  const before = await wallet.balance(user.id);
  const { rows:[plan] } = await query(`INSERT INTO plans(code,revision,name,price_paise,seconds)
    VALUES ('meter',1,'Meter',100000,10800) RETURNING id`);
  for (const mode of ['razorpay_test','razorpay_live']) {
    await query(`INSERT INTO payments(user_id,amount_paise,status,provider_mode,plan_id,plan_code,
      plan_name,plan_revision,grant_seconds,idempotency_key,paid_at)
      VALUES ($1,100000,'paid',$2,$3,'meter','Meter',1,10800,$4,now())`,[user.id,mode,plan.id,randomUUID()]);
  }
  let fail = false;
  const stream = (...events) => new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''));
  t.mock.method(global,'fetch',async url => {
    if (url.includes('openai')) return fail ? new Response('{}',{status:503}) : stream(
      {type:'response.output_text.delta',delta:'private answer'},
      {type:'response.completed',response:{usage:{input_tokens:1000,output_tokens:100}}});
    return stream({usageMetadata:{promptTokenCount:50,totalTokenCount:51}},
      {candidates:[{content:{parts:[{text:'fallback'}]}}],usageMetadata:{promptTokenCount:50,totalTokenCount:80}});
  });
  await generateManagedText({ account,text:'private question',imageBase64:'private-image' });
  const audio = meter(account,'azure','speech');
  await audio.start();
  audio.audio(32000);
  audio.audio(16000);
  await audio.finish('completed');
  await audio.finish('failed');
  const range = { from, to:new Date(Date.now()+5000) };
  const r = await report(range);
  assert.equal(r.payingUsers,1);
  assert.equal(r.grossPaise,100000);
  const a = r.analytics;
  assert.equal(a.activeUsers,1);
  assert.ok(a.activeSessions>=1);
  assert.ok(a.outstandingSeconds>=600);
  assert.equal(a.total.inputTokens,1000);
  assert.equal(a.total.outputTokens,100);
  assert.equal(a.total.images,1);
  assert.equal(a.total.speechSeconds,1.5);
  assert.equal(a.sessions[0].sessionId,account.lease);
  assert.equal(a.sessions[0].costInr,0.155);
  assert.equal(a.marginInr,999.845);
  assert.ok(Math.abs(a.marginPercent-99.9845)<1e-8);
  assert.equal((await report()).analytics.marginInr,null);
  fail=true;
  const answer=await generateManagedText({ account,text:'private question' });
  assert.equal(answer.response,'fallback');
  const second=(await report(range)).analytics;
  assert.equal(second.total.attempts,4);
  assert.equal(second.total.failures,1);
  assert.equal(second.total.unpriced,1);
  assert.equal(second.total.costInr,null);
  assert.equal(second.marginInr,null);
  assert.equal(second.total.inputTokens,1050);
  assert.equal(second.total.outputTokens,130);
  assert.equal(second.providers.find(p=>p.provider==='gemini').costInr,0.0085);
  assert.ok(!JSON.stringify(second).includes('private'));
  process.env.PROVIDER_RATES_INR='invalid';
  const missing = meter({userId:user.id},'azure','speech');
  await missing.start();
  await missing.finish('cancelled');
  const last=(await report(range)).analytics;
  assert.equal(last.total.cancelled,1);
  assert.equal(last.total.unpriced,2);
  assert.equal(last.sessions[0].attempts,4);
  const running = meter(account,'openai','unknown');
  await running.start();
  assert.equal((await report(range)).analytics.total.unfinished,1);
  running.usage({input_tokens:25,output_tokens:30});
  await running.finish('completed');
  const final=(await report(range)).analytics.total;
  assert.equal(final.unfinished,0);
  assert.equal(final.unpriced,3);
  assert.equal(final.costInr,null);
  assert.equal(final.inputTokens,1075);
  assert.deepEqual(await wallet.balance(user.id),before);
  assert.equal(estimate({hour:-1},'azure',null,null,32000),null);
  assert.equal(estimate({hour:0},'azure',null,null,32000),0);
  await assert.rejects(report({from:'bad date'}));
});

test('Azure handshake buffering counts only written audio and failures close once', async t => {
  process.env.PROVIDER_RATES_INR = JSON.stringify({'azure/speech': {hour:36}});
  const { id:userId } = await upsertUser({ loginSubject:randomUUID(), email:randomUUID()+'@example.test' });
  let cancel, rejectHandshake = false;
  t.mock.method(require('../src/speech/azure-recognizer'), 'createAzureRecognizer', ({onError}) => {
    cancel = onError;
    return {
      async start() { if (rejectHandshake) throw Error('unavailable'); },
      write() {}, async stop() {},
    };
  });
  const { attachRecognizer } = require('../src/speech/pipeline');
  const session = { userId };
  const pending = attachRecognizer(session);
  session.recognizer.write(Buffer.alloc(150000)); // too large for startup queue
  session.recognizer.write(Buffer.alloc(16000));
  const recognizer = await pending;
  recognizer.write(Buffer.alloc(32000));
  cancel('private error');
  await recognizer.stop();
  await recognizer.stop();
  rejectHandshake = true;
  await assert.rejects(attachRecognizer({userId}), /unavailable/);
  const {rows} = await query(`SELECT outcome,audio_bytes,cost_inr FROM provider_usage
    WHERE user_id=$1 ORDER BY audio_bytes`,[userId]);
  assert.deepEqual(rows.map(r=>[r.outcome,Number(r.audio_bytes),Number(r.cost_inr)]),
    [['failed',0,0],['failed',48000,0.015]]);
});
