'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { startTestServer, request, testToken, closeDb, query, signWebhook } = require('./helpers');
const { upsertUser } = require('../src/users/service');
const { changeRole } = require('../scripts/admin-role');
const { createCreditService } = require('../src/credits/service');
const gateway = require('../src/billing/razorpay');
const ops = require('../src/ops/reconcile');

test('reconciliation detects, alerts once and recovers billing and wallet issues', async t => {
  Object.assign(process.env, { PAYMENT_PROVIDER: 'razorpay_test', RAZORPAY_KEY_ID: 'rzp_test_fixture',
    RAZORPAY_KEY_SECRET: 'fixture', RAZORPAY_WEBHOOK_SECRET: 'hook' });
  const posts = [];
  const sink = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => { posts.push(JSON.parse(body)); res.end('ok'); });
  });
  await new Promise(r => sink.listen(0, '127.0.0.1', r));
  process.env.OPS_ALERT_WEBHOOK_URL = `http://127.0.0.1:${sink.address().port}/hook`;
  const ctx = await startTestServer();
  t.after(async () => { delete process.env.OPS_ALERT_WEBHOOK_URL; sink.close(); await ctx.close(); await closeDb(); });

  const tag = randomUUID().slice(0, 8);
  const wallet = createCreditService();
  const operator = `ops-${tag}@opencluely.test`, viewer = `view-${tag}@opencluely.test`;
  for (const [email, roles] of [[operator, ['finance', 'credits']], [viewer, ['support']]]) {
    await upsertUser({ loginSubject: 'test-subject:' + email, email });
    for (const role of roles) await changeRole('grant', email, role, 'Reconciliation test fixture');
  }
  const { rows: [plan] } = await query(`INSERT INTO plans(code,revision,name,price_paise,seconds,validity_days,enabled)
    VALUES ('ops-${tag}',1,'Ops pack',100000,10800,60,true) RETURNING *`);
  let n = 0;
  async function order(name, { status = 'paid', paidDaysAgo = 0, createdMinutesAgo = 0 } = {}) {
    const email = `${name}-${tag}@example.test`;
    const user = await upsertUser({ loginSubject: 'test-subject:' + email, email });
    const ref = name + tag + (++n);
    const { rows: [payment] } = await query(`INSERT INTO payments(user_id,amount_paise,status,provider_mode,plan_id,
      plan_code,plan_name,plan_revision,grant_seconds,validity_days,idempotency_key,razorpay_order_id,
      razorpay_payment_id,paid_at,created_at)
      VALUES ($1,100000,$2,'razorpay_test',$3,$4,'Ops pack',1,10800,60,$5,$6,$7,
        CASE WHEN $2='paid' THEN now()-make_interval(days=>$8) END,now()-make_interval(mins=>$9)) RETURNING *`,
    [user.id, status, plan.id, plan.code, randomUUID(), 'order_' + ref, status === 'paid' ? 'pay_' + ref : null,
      paidDaysAgo, createdMinutesAgo]);
    return { email, user, payment };
  }
  const providerOrder = p => ({ id: p.razorpay_order_id, receipt: p.id, amount: 100000, currency: 'INR', status: 'paid',
    amount_paid: 100000, notes: { user_id: p.user_id, payment_id: p.id, mode: 'razorpay_test' } });
  const captured = (id, p) => ({ id, order_id: p.razorpay_order_id, amount: 100000, currency: 'INR', status: 'captured',
    captured: true, amount_refunded: 0 });

  const orders = new Map(), payments = new Map(), refunds = new Map();
  let orderFetches = 0;
  t.mock.method(gateway, 'getRazorpayClient', () => ({
    orders: {
      fetch: async id => { orderFetches++; return orders.get(id); },
      fetchPayments: async id => ({ items: [...payments.values()].filter(p => p.order_id === id) }),
    },
    payments: {
      fetch: async id => ({ ...payments.get(id) }),
      fetchMultipleRefund: async id => ({ items: [...refunds.values()].filter(r => r.payment_id === id) }),
      refund: async (id, body) => {
        const refund = { id: 'rfnd_dup' + tag + refunds.size, payment_id: id, amount: body.amount, notes: body.notes, status: 'processed' };
        refunds.set(refund.id, refund);
        return { ...refund };
      },
    },
    refunds: { fetch: async id => ({ ...refunds.get(id) }) },
  }));
  const admin = (who, method, path, body) => request(ctx.port, method, '/v1/admin' + path,
    { headers: { Authorization: 'Bearer ' + testToken(who) }, body });
  const act = (path, extra = {}, who = operator) => admin(who, 'POST', path,
    { reason: 'Reconciliation recovery check', requestKey: randomUUID(), ...extra });
  const ids = new Set();
  const mine = async () => (await ops.scan()).filter(f => ids.has(f.userId) || ids.has(f.reference));
  const kinds = async () => (await mine()).map(f => f.kind).sort();

  // A paid order whose grant was lost is a critical issue, alerted once.
  const lost = await order('lost');
  ids.add(lost.user.id);
  assert.deepEqual(await kinds(), ['paid_without_grant']);
  const first = await ops.sweep();
  assert.ok(first.opened >= 1 && first.delivered);
  const alert = posts.flatMap(p => p.text.split('\n')).find(l => l.includes(lost.payment.id));
  assert.match(alert, /^CRITICAL paid_without_grant /);
  assert.ok(posts.every(p => !p.text.includes('@')), 'alerts never include emails');
  const sent = posts.length;
  await ops.sweep();
  assert.equal(posts.length, sent, 'an open issue is not re-sent');

  // Operators see the issue; only finance can recover it, and a replay acts once.
  const overview = (await admin(viewer, 'GET', '/ops')).json;
  assert.ok(overview.findings.some(f => f.reference === lost.payment.id && f.openedAt));
  assert.equal((await act(`/ops/payments/${lost.payment.id}/recover`, {}, viewer)).status, 403);
  assert.equal((await request(ctx.port, 'GET', '/v1/admin/ops', { headers: { Authorization: 'Bearer ' + testToken(lost.email) } })).status, 403);
  const key = randomUUID();
  const recovered = await act(`/ops/payments/${lost.payment.id}/recover`, { requestKey: key });
  assert.deepEqual([recovered.status, recovered.json.seconds], [200, 10800]);
  assert.equal((await act(`/ops/payments/${lost.payment.id}/recover`, { requestKey: key })).json.replayed, true);
  assert.equal((await act(`/ops/payments/${lost.payment.id}/recover`)).json.error, 'NOTHING_TO_RECOVER');
  assert.equal((await wallet.balance(lost.user.id)).availableSeconds, 10800);
  const swept = await ops.sweep();
  assert.ok(swept.resolved >= 1);
  const { rows: [closed] } = await query('SELECT resolved_at FROM ops_alerts WHERE key=$1', ['paid_without_grant:' + lost.payment.id]);
  assert.ok(closed.resolved_at);

  // A purchase past its validity is not granted retroactively.
  const old = await order('old', { paidDaysAgo: 61 });
  assert.equal((await act(`/ops/payments/${old.payment.id}/recover`)).json.error, 'PURCHASE_EXPIRED');

  // A pending order is re-checked with the provider and backs off afterwards.
  const pending = await order('pending', { status: 'pending', createdMinutesAgo: 20 });
  ids.add(pending.user.id);
  orders.set(pending.payment.razorpay_order_id, providerOrder(pending.payment));
  payments.set('pay_late' + tag, captured('pay_late' + tag, pending.payment));
  const before = orderFetches;
  await ops.recheck({ limit: 100 });
  assert.equal(orderFetches - before, 1);
  assert.equal((await wallet.balance(pending.user.id)).availableSeconds, 10800);
  await ops.recheck({ limit: 100 });
  assert.equal(orderFetches - before, 1, 'no repeat provider call within the back-off');

  // A second capture is recorded, never grants, and is refunded in full.
  payments.set('pay_twice' + tag, captured('pay_twice' + tag, pending.payment));
  const hook = (event, payload) => {
    const body = Buffer.from(JSON.stringify({ event, payload }));
    return request(ctx.port, 'POST', '/v1/webhooks/razorpay', { headers: { 'Content-Type': 'application/json',
      'x-razorpay-event-id': 'evt_' + randomUUID().replace(/-/g, ''), 'x-razorpay-signature': signWebhook(body) }, body });
  };
  assert.equal((await hook('payment.captured', { payment: { entity: { id: 'pay_twice' + tag, order_id: pending.payment.razorpay_order_id } } })).status, 200);
  assert.equal((await wallet.balance(pending.user.id)).availableSeconds, 10800);
  assert.deepEqual(await kinds(), ['duplicate_capture']);
  const refunded = await act(`/ops/captures/pay_twice${tag}/refund`);
  assert.deepEqual([refunded.status, refunded.json.amountPaise], [200, 100000]);
  assert.equal((await act(`/ops/captures/pay_twice${tag}/refund`)).json.error, 'NOTHING_TO_RECOVER');
  assert.equal((await act(`/ops/captures/pay_late${tag}/refund`)).json.error, 'CAPTURE_NOT_FOUND');
  assert.equal(refunds.size, 1);
  const refundEvent = { refund: { entity: { id: refunded.json.refund } } };
  assert.equal((await hook('refund.processed', refundEvent)).status, 200);
  assert.equal((await wallet.balance(pending.user.id)).availableSeconds, 10800);
  assert.deepEqual(await kinds(), []);
  // A failed provider refund reopens the issue; the retry skips the failed refund.
  refunds.get(refunded.json.refund).status = 'failed';
  assert.equal((await hook('refund.failed', refundEvent)).status, 200);
  assert.equal((await hook('refund.failed', refundEvent)).status, 200);
  assert.deepEqual(await kinds(), ['duplicate_capture']);
  assert.equal((await act(`/ops/captures/pay_twice${tag}/refund`)).status, 200);
  assert.equal(refunds.size, 2);
  assert.equal((await wallet.balance(pending.user.id)).availableSeconds, 10800);
  assert.deepEqual(await kinds(), []);

  // A session past its authorization and an unowned hold are released together.
  const holder = lost.user.id;
  await wallet.apply(holder, { kind: 'reserve', operationId: 'orphan:' + tag, seconds: 600 });
  const session = randomUUID();
  await query(`INSERT INTO usage_sessions(id,user_id,device_id,status,started_at,confirmed_at)
    VALUES ($1,$2,$3,'paused',now()-interval '10 minutes',now()-interval '10 minutes')`, [session, holder, randomUUID()]);
  await wallet.apply(holder, { kind: 'reserve', operationId: 'session:' + session + ':1', seconds: 30 });
  await query(`UPDATE usage_sessions SET status='active',revision=1,reservation_id=$2,held_seconds=30,
    confirmed_at=now()-interval '6 minutes',authorized_until=now()-interval '5 minutes' WHERE id=$1`,
  [session, 'session:' + session + ':1']);
  assert.deepEqual(await kinds(), ['orphan_hold', 'stuck_session']);
  assert.equal((await act(`/ops/accounts/${holder}/release`, {}, viewer)).status, 403);
  const released = await act(`/ops/accounts/${holder}/release`);
  assert.deepEqual([released.status, released.json.seconds, released.json.session.status], [200, 600, 'timed_out']);
  const { rows: [ended] } = await query('SELECT status,consumed_seconds FROM usage_sessions WHERE id=$1', [session]);
  assert.deepEqual(ended, { status: 'timed_out', consumed_seconds: 0 });
  assert.deepEqual(await wallet.balance(holder).then(b => [b.availableSeconds, b.reservedSeconds]), [10800, 0]);
  assert.deepEqual(await kinds(), []);

  // Wallet drift, repeated event failures and impossible spend are reported.
  await query('UPDATE credit_wallets SET available_seconds=available_seconds+1 WHERE user_id=$1', [holder]);
  const event = 'evt_fail' + tag;
  await query(`INSERT INTO webhook_events(provider,razorpay_event_id,event_type,status,attempts,failure_code)
    VALUES ('razorpay_test',$1,'payment.captured','failed',3,'PROCESS_FAILED')`, [event]);
  const { rows: [{ id: eventId }] } = await query('SELECT id FROM webhook_events WHERE razorpay_event_id=$1', [event]);
  ids.add(eventId);
  const spend = randomUUID();
  await wallet.apply(pending.user.id, { kind: 'reserve', operationId: spend, seconds: 4000 });
  await wallet.apply(pending.user.id, { kind: 'consume', operationId: spend + ':c', reservationId: spend, seconds: 4000 });
  const found = await mine();
  assert.deepEqual(found.map(f => [f.kind, f.severity]).sort(), [['abnormal_spend', 'warning'],
    ['failed_webhook', 'critical'], ['ledger_mismatch', 'critical']]);
  assert.equal(found.find(f => f.kind === 'ledger_mismatch').details.ledger_available, 10800);
  await query('UPDATE credit_wallets SET available_seconds=available_seconds-1 WHERE user_id=$1', [holder]);
  await query(`UPDATE webhook_events SET status='processed' WHERE id=$1`, [eventId]);

  // Every recovery is attributed with its reason.
  const { rows: log } = await query(`SELECT action,actor_label FROM admin_audit_logs
    WHERE target_user_id = ANY($1) ORDER BY id`, [[lost.user.id, pending.user.id]]);
  assert.deepEqual(log.map(x => x.action), ['payment.grant_recovered', 'payment.duplicate_refund',
    'refund.duplicate_failed', 'payment.duplicate_refund', 'credits.release_holds']);
  assert.equal(log[2].actor_label, 'razorpay');
});
