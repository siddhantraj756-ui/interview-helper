'use strict';

// Launched only by test-postgres.js with a clean environment and disposable DB.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const db = require('../src/db');
assert.equal(process.env.NODE_ENV, 'test');
db.assertTestDatabase(process.env.DATABASE_URL);
assert.equal(process.env.DATABASE_URL, process.env.TEST_DATABASE_URL);
const mode = process.argv[2].slice(2);
assert.ok(['accelerated','realtime','smoke'].includes(mode));
const seconds = mode === 'smoke' ? 45 : 10800;
const started = Date.now();
const dir = path.resolve('dist/endurance', mode + '-' + started);
fs.mkdirSync(dir,{recursive:true});
console.log('Run directory',dir);
const email = 'endurance-' + randomUUID() + '@opencluely.test';
const warnings = new Set();
function log(event, details={}) {
  const {user,system} = process.cpuUsage();
  const line = JSON.stringify({ at:new Date(), mode, event, wallSeconds:(Date.now()-started)/1000,
    rssMB:Math.round(process.memoryUsage().rss/1048576), cpuSeconds:(user+system)/1e6, ...details });
  fs.appendFileSync(path.join(dir,'events.jsonl'),line+'\n');
  console.log(line);
}
function thresholds(left) {
  for (const m of [30,15,5,1]) if (seconds>=m*60 && left<=m*60 && !warnings.has(m)) {
    warnings.add(m);
    log('warning-threshold',{minutes:m,left});
  }
}
async function grant(userId) {
  const wallet = require('../src/credits/service').createCreditService();
  assert.equal((await wallet.balance(userId)).availableSeconds,0);
  await wallet.apply(userId,{kind:'grant',sourceType:'support',sourceId:randomUUID(),operationId:randomUUID(),seconds});
}
async function check(userId,sessionId,terminal=false) {
  const {rows:[r]} = await db.query(`SELECT s.status,s.revision,s.consumed_seconds used,w.available_seconds available,
    w.reserved_seconds held,s.held_seconds,
    (SELECT sum(available_delta+reserved_delta)::int FROM credit_ledger WHERE user_id=$1) ledger,
    (SELECT sum(available_seconds+reserved_seconds)::int FROM credit_grants WHERE user_id=$1) grants
    FROM usage_sessions s JOIN credit_wallets w ON w.user_id=s.user_id WHERE s.user_id=$1 AND s.id=$2`,[userId,sessionId]);
  assert.equal(r.used+r.available+r.held,seconds);
  assert.equal(r.ledger,r.available+r.held);
  assert.equal(r.ledger,r.grants);
  assert.equal(r.held,r.held_seconds);
  assert.equal(r.status,terminal?'exhausted':'active');
  if (terminal) {
    assert.equal(r.used,seconds);
    assert.equal(r.held,0);
    if (seconds===10800) assert.deepEqual([...warnings],[30,15,5,1]);
  }
  log('wallet',r);
}
async function accelerated() {
  const {id:userId}=await require('../src/users/service').upsertUser({loginSubject:randomUUID(),email});
  await grant(userId);
  let time=Date.now();
  const api=require('../src/usage/sessions').createUsageService({clock:()=>new Date(time)});
  const id=randomUUID(),deviceId=randomUUID();
  const call=(action,revision)=>api.run(userId,action,{id,deviceId,revision});
  let state=await call('start');
  for(let used=15;used<=seconds;used+=15) {
    time+=15000;
    const rev=state.session.revision;
    state=await call('heartbeat',rev);
    assert.equal(state.session.consumedSeconds,used);
    const left=state.availableSeconds+state.session.reservedSeconds;
    assert.equal(left,seconds-used);
    thresholds(left);
    if(used%900===0) {
      assert.deepEqual(await call('heartbeat',rev),state);
      await check(userId,id,used===seconds);
    }
  }
  await assert.rejects(api.run(userId,'start',{id:randomUUID(),deviceId}),{code:'CREDITS_INSUFFICIENT'});
  return {heartbeats:seconds/15,duplicateReplays:seconds/900,charged:seconds};
}
async function run() {
  log('starting',{email,seconds});
  const result = mode==='accelerated' ? await accelerated() : await require('./endurance-realtime')({
    email,seconds,grant,check,log,thresholds
  });
  log('passed',result);
}
run().then(()=>db.close()).then(()=>process.exit(0)).catch(err=>{
  const diagnostics = err.code === 'ERR_ASSERTION' ? {
    operator:err.operator,
    actual:typeof err.actual === 'number' ? err.actual : undefined,
    expected:typeof err.expected === 'number' ? err.expected : undefined,
  } : {};
  log('failed',{code:err.code || err.name,...diagnostics,location:err.stack?.split('\n').filter(s=>s.includes('endurance')).slice(0,2)});
  process.exit(1);
});
