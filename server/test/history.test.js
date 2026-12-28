'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startTestServer, request, testToken, closeDb, query } = require('./helpers');
const { upsertUser } = require('../src/users/service');
const { createUsageService } = require('../src/usage/sessions');
const { createCreditService } = require('../src/credits/service');

test('private receipts, pause intervals, pagination and wallet reconciliation', async t => {
  Object.assign(process.env, { PAYMENT_PROVIDER: 'razorpay_test', RAZORPAY_KEY_ID: 'rzp_test_fixture',
    RAZORPAY_KEY_SECRET: 'fixture', BILLING_SUPPORT_EMAIL: 'help@example.test' });
  const ctx = await startTestServer();
  t.after(async () => { await ctx.close(); await closeDb(); });
  const email = randomUUID() + '@example.test';
  const user = await upsertUser({ loginSubject: 'test-subject:' + email, email });
  const get = (path, who = email) => request(ctx.port, 'GET', '/v1/billing/' + path,
    { headers: who ? { Authorization: 'Bearer ' + testToken(who) } : {} });
  const other = randomUUID() + '@example.test';
  const { rows: [payment] } = await query(`WITH plan AS (INSERT INTO plans(code,revision,name,price_paise,seconds)
    VALUES ('history',1,'History',100000,10800) RETURNING id)
    INSERT INTO payments(user_id,amount_paise,status,provider_mode,plan_id,plan_code,plan_name,
      plan_revision,grant_seconds,idempotency_key,razorpay_order_id)
    SELECT $1,100000,'pending','razorpay_test',id,'history','History',1,10800,'private-key','order_history'
    FROM plan RETURNING id`, [user.id]);
  const receipt = 'payments/' + payment.id + '/receipt';
  assert.equal((await get(receipt)).status, 404);
  await query("UPDATE payments SET status='paid',paid_at=now() WHERE id=$1", [payment.id]);
  assert.equal((await get(receipt, null)).status, 401);
  assert.equal((await get(receipt, other)).status, 404);
  assert.match((await get(receipt)).json.text, /TEST RECEIPT[\s\S]+order_history[\s\S]+INR 1000.00/);
  const orders = (await get('history?view=payments')).json;
  assert.equal(orders.support, 'help@example.test');
  assert.equal(orders.entries[0].id, payment.id);
  assert.equal((await get('history?view=toString')).status, 400);
  assert.equal((await get('history?view=ledger&before=9999999999999999999')).status, 400);

  let time = Date.now();
  const clock = () => new Date(time);
  const wallet = createCreditService({ clock });
  const api = createUsageService({ clock });
  const apply = op => wallet.apply(user.id, { operationId: randomUUID(), ...op });
  const { grantIds } = await apply({ kind:'grant', sourceType:'purchase', sourceId:payment.id, seconds:10800 });
  const id = randomUUID(), deviceId = randomUUID();
  let revision;
  async function step(action, seconds) {
    time += seconds * 1000;
    revision = (await api.run(user.id, action, { id, deviceId, revision })).session.revision;
  }
  await step('start', 0);
  await step('pause', 10);
  await step('resume', 60);
  await step('pause', 5);
  await step('end', 12);
  const sessions = (await get('history?view=sessions')).json.entries;
  assert.equal(sessions[0].consumed_seconds, 15);
  assert.deepEqual(sessions[0].pauses.map(p => Date.parse(p.end)-Date.parse(p.start)), [60000,12000]);
  for (const suffix of ['', '&before=' + id]) {
    assert.deepEqual((await get('history?view=sessions' + suffix, other)).json.entries, []);
  }
  await apply({ kind:'grant', sourceType:'trial', sourceId:randomUUID(), seconds:50, expiresAt:new Date(time+1000) });
  time += 2000;
  await apply({ kind:'reverse', grantId:grantIds[0], seconds:10785 });
  await query("UPDATE payments SET status='refunded' WHERE id=$1", [payment.id]);
  assert.match((await get(receipt)).json.text, /Status: refunded/);
  for (let i=0; i<16; i++) await apply({ kind:'grant', sourceType:'support', sourceId:randomUUID(), seconds:1 });
  const first = (await get('history?view=ledger')).json;
  assert.ok(first.next);
  const last = (await get('history?view=ledger&before=' + first.next)).json;
  assert.equal(last.next, null);
  const rows = first.entries.concat(last.entries);
  assert.equal(new Set(rows.map(r => r.id)).size, rows.length);
  assert.equal(rows.find(r => r.kind === 'reverse').payment_status, 'refunded');
  assert.equal(rows.find(r => r.kind === 'reverse').order_ref, 'order_history');
  assert.equal(rows.find(r => r.kind === 'consume').session_id, id);
  assert.equal(rows.find(r => r.kind === 'expire').seconds, -50);
  assert.equal(rows.reduce((n,r) => n+r.seconds,0), 16);
  assert.equal((await wallet.balance(user.id)).availableSeconds, 16);
  const data = JSON.stringify([orders,sessions,rows,(await get(receipt)).json]);
  for (const secret of [email,deviceId,'private-key','fixture','reservation_id','source_id','user_id'])
    assert.ok(!data.includes(secret));
});
