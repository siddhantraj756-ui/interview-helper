'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startTestServer, request, testToken, closeDb, query, signWebhook } = require('./helpers');
const { upsertUser } = require('../src/users/service');
const { changeRole } = require('../scripts/admin-role');
const { createCreditService } = require('../src/credits/service');
const gateway = require('../src/billing/razorpay');

test('refund holds, review, provider retries, external refunds and disputes settle exactly once', async t => {
  Object.assign(process.env, { PAYMENT_PROVIDER: 'razorpay_test', RAZORPAY_KEY_ID: 'rzp_test_fixture',
    RAZORPAY_KEY_SECRET: 'fixture', RAZORPAY_WEBHOOK_SECRET: 'hook' });
  const ctx = await startTestServer();
  t.after(async () => { await ctx.close(); await closeDb(); });
  const tag = randomUUID().slice(0, 8);
  const wallet = createCreditService();
  const finance = [`fin1-${tag}@opencluely.test`, `fin2-${tag}@opencluely.test`];
  for (const email of finance) {
    await upsertUser({ loginSubject: 'test-subject:' + email, email });
    await changeRole('grant', email, 'finance', 'Finance test fixture');
  }
  const { rows: [plan] } = await query(`INSERT INTO plans(code,revision,name,price_paise,seconds,validity_days,enabled)
    VALUES ('refund-${tag}',1,'Refund pack',100000,10800,60,true) RETURNING *`);
  let n = 0;
  async function buyer(name) {
    const email = `${name}-${tag}@example.test`;
    const user = await upsertUser({ loginSubject: 'test-subject:' + email, email });
    const ref = name + tag + (++n);
    const { rows: [payment] } = await query(`INSERT INTO payments(user_id,amount_paise,status,provider_mode,plan_id,
      plan_code,plan_name,plan_revision,grant_seconds,validity_days,idempotency_key,razorpay_order_id,razorpay_payment_id,paid_at)
      VALUES ($1,100000,'paid','razorpay_test',$2,$3,'Refund pack',1,10800,60,$4,$5,$6,now()) RETURNING *`,
    [user.id, plan.id, plan.code, randomUUID(), 'order_' + ref, 'pay_' + ref]);
    await wallet.apply(user.id, { kind: 'grant', operationId: 'order:' + payment.id, sourceType: 'purchase',
      sourceId: payment.id, planId: plan.id, seconds: 10800 });
    return { email, user, payment };
  }

  // Stateful Razorpay test double. A lost response still creates the refund remotely.
  const remote = new Map(), disputes = new Map();
  let creates = 0, nextStatus = 'pending', loseResponse = false;
  t.mock.method(gateway, 'getRazorpayClient', () => ({
    payments: {
      fetchMultipleRefund: async id => ({ items: [...remote.values()].filter(r => r.payment_id === id) }),
      refund: async (id, body) => {
        const refund = { id: 'rfnd_' + tag + (++creates), payment_id: id, amount: body.amount,
          receipt: body.receipt, notes: body.notes, status: nextStatus };
        remote.set(refund.id, refund);
        if (loseResponse) { loseResponse = false; throw Object.assign(Error('socket hang up'), { code: 'ECONNRESET' }); }
        return { ...refund };
      },
      fetch: async id => payments.get(id),
    },
    refunds: { fetch: async id => ({ ...remote.get(id) }) },
    disputes: { fetch: async id => ({ ...disputes.get(id) }) },
    orders: { fetch: async id => orders.get(id), fetchPayments: async id => ({ items: [...payments.values()].filter(p => p.order_id === id) }) },
  }));
  const payments = new Map(), orders = new Map();
  const admin = (who, method, path, body) => request(ctx.port, method, '/v1/admin' + path,
    { headers: { Authorization: 'Bearer ' + testToken(who) }, body });
  const ask = (who, paymentId, amountPaise) => admin(who, 'POST', `/payments/${paymentId}/refunds`,
    { amountPaise, reason: 'Customer requested refund', requestKey: randomUUID() });
  const decide = (who, id, verb) => admin(who, 'POST', `/refunds/${id}/${verb}`, { reason: 'Reviewed spent time', requestKey: randomUUID() });
  const hook = (event, payload, id = randomUUID()) => {
    const body = Buffer.from(JSON.stringify({ event, payload }));
    return request(ctx.port, 'POST', '/v1/webhooks/razorpay', { headers: { 'Content-Type': 'application/json',
      'x-razorpay-event-id': 'evt_' + id.replace(/-/g, ''), 'x-razorpay-signature': signWebhook(body) }, body });
  };
  const refundRow = async id => (await query('SELECT * FROM refunds WHERE id=$1', [id])).rows[0];
  const reverses = async userId => (await query(`SELECT COALESCE(SUM(available_delta),0)::int AS s FROM credit_ledger
    WHERE user_id=$1 AND kind='reverse'`, [userId])).rows[0].s;

  const a = await buyer('alice');
  assert.equal((await ask(a.email, a.payment.id, 50000)).status, 403);

  // Partial refund: the unspent share is held while the provider response is lost.
  loseResponse = true;
  const lost = await ask(finance[0], a.payment.id, 50000);
  assert.equal(lost.json.error, 'REFUND_SUBMIT_FAILED');
  const [{ id: firstId }] = (await query('SELECT id FROM refunds WHERE payment_id=$1', [a.payment.id])).rows;
  assert.equal((await refundRow(firstId)).status, 'pending');
  assert.equal((await refundRow(firstId)).held_seconds, 5400);
  assert.deepEqual(await wallet.balance(a.user.id).then(b => [b.availableSeconds, b.reservedSeconds]), [5400, 5400]);
  await assert.rejects(wallet.apply(a.user.id, { kind: 'reserve', operationId: randomUUID(), seconds: 5401 }), /CREDITS_INSUFFICIENT/);
  assert.equal((await ask(finance[1], a.payment.id, 100)).json.error, 'REFUND_ALREADY_OPEN');

  // Status check finds the provider refund by receipt instead of creating a second one.
  const synced = await admin(finance[0], 'POST', `/refunds/${firstId}/sync`);
  assert.equal(synced.json.status, 'processing');
  assert.equal(creates, 1);
  const first = remote.get(synced.json.provider_ref);
  first.status = 'processed';
  const event = { refund: { entity: first } };
  const results = await Promise.all([hook('refund.processed', event), hook('refund.processed', event),
    admin(finance[1], 'POST', `/refunds/${firstId}/sync`)]);
  assert.deepEqual(results.map(r => r.status), [200, 200, 200]);
  assert.equal((await hook('refund.processed', event)).status, 200);
  assert.equal(await reverses(a.user.id), -5400);
  assert.equal((await refundRow(firstId)).reversed_seconds, 5400);
  let paid = (await query('SELECT status,refunded_paise FROM payments WHERE id=$1', [a.payment.id])).rows[0];
  assert.deepEqual(paid, { status: 'paid', refunded_paise: '50000' });

  // Spent time cannot be clawed back. The remainder needs a second finance operator.
  const use = randomUUID();
  await wallet.apply(a.user.id, { kind: 'reserve', operationId: use, seconds: 2000 });
  await wallet.apply(a.user.id, { kind: 'consume', operationId: use + ':c', reservationId: use, seconds: 2000 });
  const review = await ask(finance[0], a.payment.id, 50000);
  assert.deepEqual([review.json.status, review.json.seconds, review.json.held_seconds], ['review', 5400, 3400]);
  assert.equal((await decide(finance[0], review.json.id, 'approve')).json.error, 'SECOND_APPROVER_REQUIRED');
  assert.equal((await decide(finance[1], review.json.id, 'reject')).json.status, 'rejected');
  assert.deepEqual(await wallet.balance(a.user.id).then(b => [b.availableSeconds, b.reservedSeconds]), [3400, 0]);
  assert.equal(creates, 1);

  // A provider failure releases the hold. A later approval reverses only unspent time.
  nextStatus = 'failed';
  const retry = await ask(finance[0], a.payment.id, 50000);
  assert.equal((await decide(finance[1], retry.json.id, 'approve')).json.status, 'failed');
  assert.equal((await wallet.balance(a.user.id)).availableSeconds, 3400);
  nextStatus = 'processed';
  const final = await ask(finance[0], a.payment.id, 50000);
  const done = await decide(finance[1], final.json.id, 'approve');
  assert.deepEqual([done.json.status, done.json.reversed_seconds], ['processed', 3400]);
  assert.equal((await hook('refund.processed', { refund: { entity: remote.get(done.json.provider_ref) } })).status, 200);
  assert.equal(await reverses(a.user.id), -8800);
  paid = (await query('SELECT status,refunded_paise FROM payments WHERE id=$1', [a.payment.id])).rows[0];
  assert.deepEqual(paid, { status: 'refunded', refunded_paise: '100000' });
  assert.deepEqual(await wallet.balance(a.user.id).then(b => [b.availableSeconds, b.reservedSeconds]), [0, 0]);
  assert.equal((await ask(finance[0], a.payment.id, 100)).json.error, 'PAYMENT_NOT_REFUNDABLE');

  // A late capture event for the refunded order does not grant time again.
  const order = { id: a.payment.razorpay_order_id, receipt: a.payment.id, amount: 100000, currency: 'INR', status: 'paid',
    amount_paid: 100000, notes: { user_id: a.user.id, payment_id: a.payment.id, mode: 'razorpay_test' } };
  const captured = { id: a.payment.razorpay_payment_id, order_id: order.id, amount: 100000, currency: 'INR',
    status: 'refunded', captured: true, amount_refunded: 100000 };
  orders.set(order.id, order); payments.set(captured.id, captured);
  assert.equal((await hook('payment.captured', { payment: { entity: captured } })).status, 200);
  const { rows: grants } = await query(`SELECT count(*)::int AS n FROM credit_ledger WHERE user_id=$1 AND kind='grant'`, [a.user.id]);
  assert.equal(grants[0].n, 1);

  // A refund created in the provider dashboard is recorded and reverses unspent time once.
  const b = await buyer('bob');
  const external = { id: 'rfnd_ext' + tag, payment_id: b.payment.razorpay_payment_id, amount: 100000, status: 'processed', notes: {} };
  remote.set(external.id, external);
  assert.equal((await hook('refund.processed', { refund: { entity: external } })).status, 200);
  assert.equal((await hook('refund.processed', { refund: { entity: external } })).status, 200);
  assert.equal(await reverses(b.user.id), -10800);
  const { rows: bobRefunds } = await query('SELECT status,requested_by FROM refunds WHERE user_id=$1', [b.user.id]);
  assert.deepEqual(bobRefunds, [{ status: 'processed', requested_by: null }]);

  // Disputes hold time while open, release it when won and reverse it when lost.
  const c = await buyer('carol');
  disputes.set('disp_won' + tag, { id: 'disp_won' + tag, payment_id: c.payment.razorpay_payment_id, amount: 100000, status: 'open' });
  const opened = { dispute: { entity: { id: 'disp_won' + tag } } };
  await hook('payment.dispute.created', opened);
  await hook('payment.dispute.created', opened);
  assert.deepEqual(await wallet.balance(c.user.id).then(x => [x.availableSeconds, x.reservedSeconds]), [0, 10800]);
  disputes.get('disp_won' + tag).status = 'won';
  assert.equal((await hook('payment.dispute.won', opened)).status, 200);
  assert.deepEqual(await wallet.balance(c.user.id).then(x => [x.availableSeconds, x.reservedSeconds]), [10800, 0]);
  disputes.set('disp_lost' + tag, { id: 'disp_lost' + tag, payment_id: c.payment.razorpay_payment_id, amount: 100000, status: 'lost' });
  const lostDispute = { dispute: { entity: { id: 'disp_lost' + tag } } };
  assert.equal((await hook('payment.dispute.lost', lostDispute)).status, 200);
  assert.equal((await hook('payment.dispute.lost', lostDispute)).status, 200);
  assert.equal(await reverses(c.user.id), -10800);

  // Every step is attributed. Provider outcomes are recorded as razorpay.
  const { rows: log } = await query(`SELECT actor_label,action FROM admin_audit_logs WHERE target_user_id=$1 ORDER BY id`, [a.user.id]);
  assert.deepEqual(log.map(x => x.action), ['refund.request', 'refund.processed', 'refund.request', 'refund.reject',
    'refund.request', 'refund.approve', 'refund.failed', 'refund.request', 'refund.approve', 'refund.processed']);
  assert.ok(log.filter(x => x.action.endsWith('processed') || x.action.endsWith('failed')).every(x => x.actor_label === 'razorpay'));
  const report = (await admin(finance[0], 'GET', '/reports/summary')).json;
  assert.ok(report.refundedPaise >= 300000);
  assert.ok(report.refunds.some(r => r.kind === 'dispute'));
});
