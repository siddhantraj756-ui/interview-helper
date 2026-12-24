'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startTestServer, request, testToken, closeDb, query } = require('./helpers');
const { upsertUser } = require('../src/users/service');
const { createUsageService } = require('../src/usage/sessions');
const { createCreditService } = require('../src/credits/service');

after(closeDb);

async function example(seconds, lifetime) {
  const email = randomUUID() + '@opencluely.test';
  const user = await upsertUser({ loginSubject: 'test-subject:' + email, email });
  let time = Date.now();
  const clock = () => new Date(time);
  const wallet = createCreditService({ clock });
  const api = createUsageService({ clock });
  const deviceId = randomUUID();
  const id = randomUUID();
  const grant = (amount, ttl) => wallet.apply(user.id, { kind: 'grant', operationId: randomUUID(),
    sourceType: 'purchase', sourceId: randomUUID(), seconds: amount,
    expiresAt: ttl ? new Date(time + ttl * 1000) : null });
  await grant(seconds, lifetime);
  const call = (action, revision, overrides) => api.run(user.id, action, { deviceId, id, revision, ...overrides });
  return { call, user, grant, clock, email, id, deviceId, tick: s => { time += s * 1000; },
    balance: () => wallet.balance(user.id) };
}

test('20 active + 10 paused + 25 active charges 2700 seconds, including duplicate requests', async () => {
  const x = await example(10800);
  let state = await x.call('start');
  assert.equal(state.session.reservedSeconds, 30);
  assert.equal((await x.call('start')).session.revision, 1);
  async function step(action, seconds) {
    const rev = state.session.revision;
    x.tick(seconds);
    state = await x.call(action, rev);
    if (action !== 'heartbeat' || rev === 1) {
      assert.deepEqual(await x.call(action, rev), state);
    }
  }
  for (let i = 1; i < 80; i++) await step('heartbeat', 15);
  await step('pause', 15);
  assert.equal(state.availableSeconds, 9600);
  await step('resume', 600);
  for (let i = 1; i < 100; i++) await step('heartbeat', 15);
  await step('end', 15);
  assert.equal(state.session.consumedSeconds, 2700);
  assert.equal(state.availableSeconds, 8100);
  assert.equal((await x.call('heartbeat', 1)).session.status, 'ended');
  const { rows: [sum] } = await query(`SELECT SUM(available_delta)::int available,
    SUM(reserved_delta)::int held FROM credit_ledger WHERE user_id=$1`, [x.user.id]);
  assert.deepEqual(sum, { available: 8100, held: 0 });
});

test('concurrent devices serialize, explicit resume transfers a pause, foreign users are denied', async () => {
  const x = await example(100);
  const other = createUsageService({ clock: x.clock });
  const another = { deviceId: randomUUID(), id: randomUUID() };
  const results = await Promise.allSettled([x.call('start'), other.run(x.user.id, 'start', another)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.reason).reason.code, 'SESSION_ALREADY_OPEN');
  const [winner, loser] = results[0].value ? [x, another] : [another, x];
  const act = (action, revision, deviceId) => x.call(action, revision, { id: winner.id, deviceId });
  await assert.rejects(act('end', 1, loser.deviceId), { code: 'OTHER_DEVICE' });
  await act('pause', 1, winner.deviceId);
  await act('resume', 2, loser.deviceId);
  await assert.rejects(act('heartbeat', 3, winner.deviceId), { code: 'OTHER_DEVICE' });
  const stranger = await example(20);
  await assert.rejects(stranger.call('end', 3, { id: winner.id }), { code: 'SESSION_NOT_FOUND' });
  assert.equal((await act('end', 3, loser.deviceId)).availableSeconds, 100);
});

test('12-second cap, active top-up, exhaustion, explicit restart and fractional carry', async () => {
  const x = await example(12);
  const first = await x.call('start');
  assert.equal(first.session.authorizedUntil - first.serverTime, 12000);
  x.tick(6.4);
  await x.grant(10);
  await x.call('heartbeat', 1);
  x.tick(5.6);
  const updated = await x.call('heartbeat', 2);
  assert.equal(updated.session.consumedSeconds, 12);
  assert.equal(updated.session.reservedSeconds, 10);
  x.tick(10);
  const done = await x.call('heartbeat', 3);
  assert.equal(done.session.status, 'exhausted');
  await x.grant(30);
  assert.equal((await x.call('heartbeat', 3)).session.status, 'exhausted');
  assert.equal((await x.call('current')).session, null);
  assert.equal((await x.call('start', null, { id: randomUUID() })).session.status, 'active');
});

test('missed heartbeat, server restart, reconnect and clock rollback release unconfirmed time', async () => {
  const x = await example(90);
  await x.call('start');
  x.tick(15);
  await x.call('heartbeat', 1);
  x.tick(3600);
  const restarted = createUsageService({ clock: x.clock });
  await restarted.cleanup();
  assert.equal((await x.balance()).availableSeconds, 75);
  assert.equal((await x.balance()).reservedSeconds, 0);
  assert.equal((await x.call('heartbeat', 2)).session.status, 'timed_out');
  await x.call('start', null, { id: randomUUID() });
  x.tick(-120);
  assert.equal((await x.call('current')).session.status, 'timed_out');
  assert.equal((await x.balance()).availableSeconds, 75);
  x.tick(200);
  await x.call('start', null, { id: randomUUID() });
  x.tick(31);
  assert.equal((await x.call('current')).session.status, 'timed_out');
  assert.equal((await x.balance()).reservedSeconds, 0);
});

test('expiry never resurrects a grant or spends a newer top-up', async () => {
  const x = await example(60, 9);
  await x.grant(75);
  const r = await x.call('start');
  assert.equal(r.session.authorizedUntil - r.serverTime, 9000);
  x.tick(9);
  const next = await x.call('heartbeat', 1);
  assert.equal(next.session.consumedSeconds, 9);
  assert.equal(next.availableSeconds + next.session.reservedSeconds, 75);
  assert.equal(next.session.status, 'active');
  x.tick(4);
  assert.equal((await x.call('end', 2)).availableSeconds, 71);
});

test('HTTP clock and owner are authoritative, complimentary and zero-balance starts blocked', async t => {
  Object.assign(process.env, { PAYMENT_PROVIDER: 'razorpay_test', RAZORPAY_KEY_ID: 'rzp_test_fixture',
    RAZORPAY_KEY_SECRET: 'fixture', RAZORPAY_WEBHOOK_SECRET: 'hook' });
  const ctx = await startTestServer();
  t.after(() => ctx.close());
  const x = await example(60);
  const path = '/v1/usage/sessions';
  const headers = { Authorization: 'Bearer ' + testToken(x.email), 'x-session-device': x.deviceId };
  const body = { id: x.id, userId: randomUUID(), seconds: 99999, elapsed: 99999 };
  const post = () => request(ctx.port, 'POST', path, { headers, body });
  assert.equal((await request(ctx.port, 'GET', path + '/current')).status, 401);
  process.env.FREE_ACCESS_EMAILS = x.email;
  assert.equal((await post()).status, 403);
  delete process.env.FREE_ACCESS_EMAILS;
  const start = await post();
  assert.equal(start.status, 200);
  assert.equal(start.json.session.reservedSeconds, 30);
  assert.equal(start.json.session.consumedSeconds, 0);
  headers.Authorization = 'Bearer ' + testToken('empty@opencluely.test');
  body.id = randomUUID();
  assert.equal((await post()).json.error, 'CREDITS_INSUFFICIENT');
});
