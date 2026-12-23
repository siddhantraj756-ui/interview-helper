const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const {
  startTestServer,
  request,
  signWebhook,
  closeDb,
  query,
} = require('./helpers');
const { verifyWebhookSignature } = require('../src/billing/razorpay');
const { recordWebhookEvent } = require('../src/billing/service');

describe('razorpay webhook signature + duplicates', () => {
  let ctx;

  before(async () => {
    process.env.PAYMENT_PROVIDER = 'razorpay_test';
    process.env.RAZORPAY_KEY_ID = 'rzp_test_fixture';
    process.env.RAZORPAY_KEY_SECRET = 'fixture';
    process.env.RAZORPAY_WEBHOOK_SECRET = 'test_webhook_secret_sprint_b';
    ctx = await startTestServer();
  });

  after(async () => {
    if (ctx) await ctx.close();
    await closeDb();
  });

  it('verifyWebhookSignature accepts valid HMAC', () => {
    const body = Buffer.from('{"event":"payment.captured"}');
    const sig = signWebhook(body);
    assert.equal(verifyWebhookSignature(body, sig), true);
  });

  it('isolates the dev tunnel and verifies raw bytes before processing a delivery', async t => {
    const { createWebhookApp } = require('../scripts/dev-webhook');
    const server = createWebhookApp().listen(0, '127.0.0.1');
    await require('node:events').once(server, 'listening');
    t.after(() => server.close());
    const port = server.address().port;
    const path = '/v1/webhooks/razorpay';
    for (const url of ['/', '/v1/me', '/auth/desktop', '/v1/billing/checkout', path]) {
      assert.equal((await request(port, 'GET', url)).status, 404);
    }
    assert.equal((await request(port, 'POST', '/v1/billing/checkout')).status, 404);
    const body = Buffer.from('{ "event": "test.ignored" }');
    const headers = { 'Content-Type': 'application/json', 'x-razorpay-event-id': crypto.randomUUID(),
      'x-razorpay-signature': signWebhook(body) };
    assert.equal((await request(port, 'POST', path, { headers, body: Buffer.from('{}') })).status, 400);
    assert.equal((await request(port, 'POST', path, { headers, body })).status, 200);
    assert.equal((await request(port, 'POST', path, { headers, body })).json.duplicate, true);
  });

  it('verifyWebhookSignature rejects bad signature', () => {
    const body = Buffer.from('{"event":"payment.captured"}');
    assert.equal(verifyWebhookSignature(body, 'deadbeef'), false);
  });

  it('HTTP webhook returns INVALID_SIGNATURE for bad sig', async () => {
    const raw = Buffer.from(JSON.stringify({
      event: 'payment.captured',
      event_id: `evt_bad_${crypto.randomUUID()}`,
      payload: {},
    }));
    const res = await request(ctx.port, 'POST', '/v1/webhooks/razorpay', {
      headers: { 'x-razorpay-signature': 'invalid', 'Content-Type': 'application/json' },
      body: raw,
    });
    assert.equal(res.status, 400);
    assert.equal(res.json?.error, 'INVALID_SIGNATURE');
  });

  it('recordWebhookEvent ignores duplicate event ids', async () => {
    const eventId = `evt_dup_${crypto.randomUUID()}`;
    const first = await recordWebhookEvent({
      providerEventId: eventId,
      eventType: 'payment.captured',
      signatureValid: true,
    });
    assert.ok(first?.id);

    const second = await recordWebhookEvent({
      providerEventId: eventId,
      eventType: 'payment.captured',
      signatureValid: true,
    });
    assert.equal(second, null);

    await query(`DELETE FROM webhook_events WHERE razorpay_event_id = $1`, [eventId]);
  });

  it('HTTP webhook returns duplicate:true on second delivery', async () => {
    const eventId = `evt_http_dup_${crypto.randomUUID()}`;
    // Use a non-activating event so we only exercise idempotent recording.
    const payload = {
      event: 'subscription.paused',
      payload: {},
    };
    const raw = Buffer.from(JSON.stringify(payload));
    const sig = signWebhook(raw);

    const first = await request(ctx.port, 'POST', '/v1/webhooks/razorpay', {
      headers: {
        'x-razorpay-event-id': eventId,
        'x-razorpay-signature': sig,
        'Content-Type': 'application/json',
      },
      body: raw,
    });
    assert.equal(first.status, 200);
    assert.equal(first.json?.ok, true);

    const second = await request(ctx.port, 'POST', '/v1/webhooks/razorpay', {
      headers: {
        'x-razorpay-event-id': eventId,
        'x-razorpay-signature': sig,
        'Content-Type': 'application/json',
      },
      body: raw,
    });
    assert.equal(second.status, 200);
    assert.equal(second.json?.duplicate, true);

    await query(`DELETE FROM webhook_events WHERE razorpay_event_id = $1`, [eventId]);
  });
});
