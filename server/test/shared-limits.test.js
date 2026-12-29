'use strict';
const {test, after} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID, createHash} = require('node:crypto');
const {Pool} = require('pg');
const {startTestServer, request, query, closeDb, testToken} = require('./helpers');
const {assertTestDatabase} = require('../src/db');
const {claim, cleanup} = require('../src/usage/shared-limits');
const key = (scope, id) => scope + ':' + createHash('sha256').update(id).digest('hex');
after(closeDb);

test('two independent pools share rolling budgets, release and recover abandoned slots', async t => {
  const connectionString = process.env.TEST_DATABASE_URL;
  assertTestDatabase(connectionString);
  const pools = [new Pool({connectionString}), new Pool({connectionString})];
  t.after(() => Promise.all(pools.map(p => p.end())));
  const id = randomUUID(), bucket = key('managed', id);
  const run = i => claim('managed', id, pools[i % 2]);
  const batch = await Promise.allSettled(Array.from({length:8}, (_,i) => run(i)));
  const passed = batch.filter(x => x.status === 'fulfilled');
  assert.equal(passed.length,3);
  assert.ok(batch.filter(x => x.status === 'rejected').every(x => x.reason.status === 429));
  await passed[0].value();
  await passed[0].value();
  await run(1);
  await assert.rejects(run(0), {status:429});
  await query("UPDATE request_limits SET active=jsonb_build_object('abandoned',0) WHERE bucket=$1", [bucket]);
  for (let i=4;i<30;i++) await (await run(i))();
  await assert.rejects(run(1), {status:429});
  await (await claim('managed', randomUUID()))();
  await query("UPDATE request_limits SET starts=ARRAY[1]::bigint[] WHERE bucket=$1", [bucket]);
  await (await run(0))();
  await query("UPDATE request_limits SET touched_at=now()-interval '1 day' WHERE bucket=$1", [bucket]);
  const expired = randomUUID();
  await query("INSERT INTO auth_handoffs(code,access_token,expires_at) VALUES ($1,'fixture',now()-interval '1 day')",[expired]);
  const login = randomUUID();
  await query("INSERT INTO desktop_logins(id,subject,clerk_session,digest,access_until,expires_at) VALUES ($1::uuid,'fixture','fixture',$1::text,now(),now()-interval '1 hour')",[login]);
  await cleanup();
  assert.equal((await query('SELECT id FROM desktop_logins WHERE id=$1',[login])).rowCount,0);
  assert.equal((await query('SELECT bucket FROM request_limits WHERE bucket=$1',[bucket])).rowCount,0);
  assert.equal((await query('SELECT code FROM auth_handoffs WHERE code=$1',[expired])).rowCount,0);
});

test('HTTP limits isolate login polling, renewal, handoff, exchange and speech', async t => {
  const ctx = await startTestServer();
  t.after(() => ctx.close());
  const email = randomUUID()+'@opencluely.test';
  process.env.FREE_ACCESS_EMAILS=email;
  const headers = {Authorization:'Bearer '+testToken(email)};
  const me = await request(ctx.port,'GET','/v1/me',{headers});
  assert.equal(me.status,200);
  const {rows:[user]}=await query('SELECT id FROM users WHERE email=$1',[email]);
  const state = randomUUID(), token = randomUUID();
  for (const [scope,id,count,path] of [
    ['pollPeer','127.0.0.1',1200,'/auth/desktop/poll/'+state],['renewPeer','127.0.0.1',180,'/auth/desktop/renew'],
    ['poll',state,90,'/auth/desktop/poll/'+state],['renew',token,15,'/auth/desktop/renew'],
    ['exchange','127.0.0.1',20,'/auth/desktop/exchange'],['handoff','127.0.0.1',20,'/auth/desktop/handoff'],
    ['speech',user.id,12,'/v1/speech/sessions']
  ]) {
    const bucket = key(scope,id);
    await query(`INSERT INTO request_limits(bucket, starts)
      VALUES ($1,array_fill((extract(epoch FROM now())*1000)::bigint, ARRAY[$2::int]))
      ON CONFLICT(bucket) DO UPDATE SET starts=excluded.starts`,[bucket,count]);
    const res=await request(ctx.port,scope.startsWith('poll')?'GET':'POST',path,{headers,body:scope.startsWith('poll')?null:{refreshToken:token}});
    assert.equal(res.status,429,scope);
    assert.deepEqual(res.json,{error:'RATE_LIMITED'});
    await query('DELETE FROM request_limits WHERE bucket=$1',[bucket]);
  }
  assert.equal((await request(ctx.port,'GET','/auth/desktop/poll/'+state)).status,200);
});

test('health and rate checks keep database failure details private', async t => {
  const {getPool} = require('../src/db');
  const ctx = await startTestServer();
  t.after(() => ctx.close());
  const health = await request(ctx.port,'GET','/health');
  assert.equal(health.json.database,'connected');
  t.mock.method(getPool(), 'query', async () => { throw Error('private fixture connection detail'); });
  const unavailable = await request(ctx.port,'GET','/health');
  assert.equal(unavailable.json.degraded,true);
  assert.doesNotMatch(unavailable.raw,/private fixture/);
  const blocked = await request(ctx.port,'GET','/auth/desktop/poll/'+randomUUID());
  assert.equal(blocked.status,503);
  assert.deepEqual(blocked.json,{error:'LIMIT_CHECK_UNAVAILABLE'});
});
