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
      event_id: eventId,
      payload: {},
    };
    const raw = Buffer.from(JSON.stringify(payload));
    const sig = signWebhook(raw);

    const first = await request(ctx.port, 'POST', '/v1/webhooks/razorpay', {
      headers: {
        'x-razorpay-signature': sig,
        'Content-Type': 'application/json',
      },
      body: raw,
    });
    assert.equal(first.status, 200);
    assert.equal(first.json?.ok, true);

    const second = await request(ctx.port, 'POST', '/v1/webhooks/razorpay', {
      headers: {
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
