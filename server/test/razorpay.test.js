'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac, randomUUID } = require('node:crypto');
const { startTestServer, request, testToken, query, closeDb, signWebhook } = require('./helpers');
const gateway = require('../src/billing/razorpay');

test('test checkout refuses production, live keys and incomplete configuration', () => {
  const env = { PAYMENT_PROVIDER: 'razorpay_test', RAZORPAY_KEY_ID: 'rzp_test_fixture',
    RAZORPAY_KEY_SECRET: 'fixture', RAZORPAY_WEBHOOK_SECRET: 'hook' };
  assert.equal(gateway.isRazorpayConfigured(env), true);
  for (const override of [{ NODE_ENV: 'production' }, { RAILWAY_ENVIRONMENT_NAME: 'production' },
    { RAZORPAY_KEY_ID: 'rzp_live_fixture' }, { RAZORPAY_WEBHOOK_SECRET: '' }]) {
    assert.equal(gateway.isRazorpayConfigured({ ...env, ...override }), false);
  }
});

test('recover interrupted order creation and grant once across callbacks and webhook retries', async t => {
  Object.assign(process.env, { PAYMENT_PROVIDER: 'razorpay_test', RAZORPAY_KEY_ID: 'rzp_test_fixture',
    RAZORPAY_KEY_SECRET: 'fixture', RAZORPAY_WEBHOOK_SECRET: 'hook' });
  const ctx = await startTestServer();
  t.after(async () => { await ctx.close(); await closeDb(); });
  const { rows: [plan] } = await query(`INSERT INTO plans(code,revision,name,price_paise,seconds,validity_days,enabled)
    VALUES ('checkout',1,'Checkout',100000,10800,60,true) RETURNING id`);
  let order, calls = 0;
  const payment = { id: 'pay_123', order_id: 'order_123', currency: 'INR', amount: 100000, status: 'authorized' };
  t.mock.method(gateway, 'getRazorpayClient', () => ({
    orders: {
      create: async body => {
        calls++;
        order = { ...body, id: 'order_123', status: 'created' };
        throw Error('connection lost after creation');
      },
      all: async ({ receipt }) => ({ items: receipt === order.receipt ? [order] : [] }),
      fetch: async () => order,
      fetchPayments: async () => ({ items: [payment] }),
    },
    payments: { fetch: async () => payment },
  }));
  const headers = { Authorization: 'Bearer ' + testToken('buyer@opencluely.test') };
  const body = { planId: plan.id, idempotencyKey: randomUUID(), amount: 1 };
  const post = (path, data) => request(ctx.port, 'POST', '/v1/billing/' + path, { headers, body: data });
  assert.equal((await post('checkout', body)).status, 502);
  const [a,b] = await Promise.all([post('checkout', body), post('checkout', body)]);
  assert.equal(a.status, 200);
  assert.equal(a.json.paymentId, b.json.paymentId);
  assert.equal(calls, 1);
  assert.equal(order.amount, 100000);
  const link = new URL(a.json.checkoutUrl);
  const get = path => request(ctx.port, 'GET', path, { headers });
  assert.equal((await get(link.pathname)).status, 403);
  assert.equal((await get(link.pathname + link.search)).status, 200);
  const path = 'payments/' + a.json.paymentId;
  assert.equal((await request(ctx.port, 'GET', '/v1/billing/' + path, {
    headers: { Authorization: 'Bearer ' + testToken('other@opencluely.test') },
  })).status, 404);
  await query('UPDATE plans SET seconds=99, enabled=false WHERE id=$1', [plan.id]);
  const confirm = (sig = createHmac('sha256', 'fixture').update(order.id + '|' + payment.id).digest('hex')) =>
    post('confirm/' + order.receipt, { razorpay_order_id: order.id,
      razorpay_payment_id: payment.id, razorpay_signature: sig });
  assert.equal((await confirm('invalid')).status, 400);
  assert.equal((await confirm()).json.status, 'pending');
  payment.status = 'failed';
  assert.equal((await confirm()).json.status, 'pending');
  Object.assign(payment, { id: 'pay_456', status: 'captured', captured: true, amount: 1 });
  Object.assign(order, { status: 'paid', amount_paid: order.amount });
  assert.equal((await confirm()).status, 409);
  payment.amount = 100000;
  const raw = Buffer.from(JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: payment } } }));
  const deliver = id => request(ctx.port, 'POST', '/v1/webhooks/razorpay', {
    headers: { 'Content-Type': 'application/json', 'x-razorpay-event-id': id,
      'x-razorpay-signature': signWebhook(raw) }, body: raw,
  });
  const ledger = async () => (await query('SELECT available_delta FROM credit_ledger WHERE user_id=$1',
    [order.notes.user_id])).rows;
  await query("ALTER TABLE credit_ledger ADD CONSTRAINT simulate_failure CHECK (kind <> 'grant') NOT VALID");
  try {
    assert.equal((await deliver('evt_retry')).status, 500);
    assert.equal((await get('/v1/billing/' + path)).json.status, 'pending');
    assert.equal((await ledger()).length, 0);
  } finally {
    await query('ALTER TABLE credit_ledger DROP CONSTRAINT simulate_failure');
  }
  const results = await Promise.all([deliver('evt_retry'), deliver('evt_second'), confirm()]);
  assert.deepEqual(results.map(r => r.status), [200,200,200]);
  assert.equal((await deliver('evt_retry')).json.duplicate, true);
  assert.equal((await post(path + '/refresh', {})).json.status, 'paid');
  assert.deepEqual((await ledger()).map(r => Number(r.available_delta)), [10800]);
  const overview = (await get('/v1/billing/overview')).json;
  assert.equal(overview.purchased,10800);
  assert.equal(overview.consumed,0);
  assert.equal(overview.expiring[0].seconds,10800);
  assert.equal(overview.payments[0].status,'paid');
  const other = await request(ctx.port,'GET','/v1/billing/overview',{headers:{
    Authorization:'Bearer '+testToken('other@opencluely.test')
  }});
  assert.deepEqual(other.json,{purchased:0,consumed:0,expiring:[],payments:[]});
  assert.equal((await request(ctx.port,'GET','/v1/billing/overview')).status,401);
});

test('webhook alone fulfills an order while checkout API is offline and survives replay', async t => {
  Object.assign(process.env, { PAYMENT_PROVIDER: 'razorpay_test', RAZORPAY_KEY_ID: 'rzp_test_fixture',
    RAZORPAY_KEY_SECRET: 'fixture', RAZORPAY_WEBHOOK_SECRET: 'hook' });
  const { createWebhookApp } = require('../scripts/dev-webhook');
  const listener = createWebhookApp().listen(0, '127.0.0.1');
  await require('node:events').once(listener, 'listening');
  t.after(async () => { listener.close(); await closeDb(); });
  const plan = await query("INSERT INTO plans(code,revision,name,price_paise,seconds,enabled) VALUES ('offline',1,'Offline',100000,10800,true) RETURNING id");
  let order;
  const payment = { id: 'pay_offline', order_id: 'order_offline', currency: 'INR',
    amount: 100000, status: 'captured', captured: true };
  t.mock.method(gateway, 'getRazorpayClient', () => ({
    orders: {
      create: async data => { order = { ...data, id: payment.order_id, status: 'created' }; return order; },
      fetch: async () => order,
      fetchPayments: async () => ({ items: [payment] }),
    },
    payments: { fetch: async () => payment },
  }));
  const headers = { Authorization: 'Bearer ' + testToken('offline@opencluely.test') };
  const app = await startTestServer();
  try {
    const checkout = await request(app.port, 'POST', '/v1/billing/checkout', { headers,
      body: { planId: plan.rows[0].id, idempotencyKey: randomUUID() } });
    assert.equal(checkout.status, 200);
  } finally { await app.close(); }
  Object.assign(order, { status: 'paid', amount_paid: 100000 });
  const send = (event, id) => {
    const body = Buffer.from(JSON.stringify({ event, payload: event === 'order.paid'
      ? { order: { entity: order } } : { payment: { entity: payment } } }));
    return request(listener.address().port, 'POST', '/v1/webhooks/razorpay', {
      headers: { 'Content-Type': 'application/json', 'x-razorpay-event-id': id,
        'x-razorpay-signature': signWebhook(body) }, body });
  };
  assert.equal((await send('order.paid', 'evt_offline')).status, 200);
  assert.equal((await send('order.paid', 'evt_offline')).json.duplicate, true);
  assert.equal((await send('payment.captured', 'evt_late')).status, 200);
  const reopened = await startTestServer();
  try {
    const balance = await request(reopened.port, 'GET', '/v1/credits', { headers });
    assert.equal(balance.json.availableSeconds, 10800);
    const ledger = await query('SELECT available_delta FROM credit_ledger WHERE user_id=$1', [order.notes.user_id]);
    assert.deepEqual(ledger.rows, [{ available_delta: 10800 }]);
  } finally { await reopened.close(); }
});
