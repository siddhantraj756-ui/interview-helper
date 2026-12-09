const express = require('express');
const { verifyWebhookSignature } = require('../billing/razorpay');
const {
  activateSubscriptionFromPayment,
  recordWebhookEvent,
  markWebhookProcessed,
} = require('../billing/service');

const router = express.Router();

router.post('/razorpay', async (req, res) => {
  const rawBody = Buffer.isBuffer(req.body)
    ? req.body
    : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}));
  const signature = req.headers['x-razorpay-signature'];
  const signatureValid = verifyWebhookSignature(rawBody, signature);

  let payload;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch (_) {
    return res.status(400).json({ error: 'INVALID_JSON' });
  }

  if (!signatureValid) {
    return res.status(400).json({ error: 'INVALID_SIGNATURE' });
  }

  const eventId = payload.event_id || payload.id || `${payload.event}:${payload.created_at || Date.now()}`;
  const eventType = payload.event || 'unknown';
  const recorded = await recordWebhookEvent({
    providerEventId: String(eventId),
    eventType,
    signatureValid: true,
  });

  // Duplicate delivery — already handled.
  if (!recorded) {
    return res.json({ ok: true, duplicate: true });
  }

  try {
    if (eventType === 'payment.captured' || eventType === 'order.paid') {
      const entity = payload.payload?.payment?.entity || payload.payload?.order?.entity || {};
      const orderId = entity.order_id || entity.id || null;
      const paymentIdNotes = entity.notes?.payment_id || null;
      const razorpayPaymentId = eventType === 'payment.captured' ? entity.id : entity.payments?.[0] || null;

      await activateSubscriptionFromPayment({
        paymentId: paymentIdNotes,
        razorpayPaymentId,
        razorpayOrderId: orderId,
      });
    }

    await markWebhookProcessed(recorded.id, 'processed');
    res.json({ ok: true });
  } catch (err) {
    console.error('[webhook/razorpay]', err);
    await markWebhookProcessed(recorded.id, 'failed', err.code || 'PROCESS_FAILED');
    res.status(500).json({ error: 'WEBHOOK_PROCESS_FAILED', message: err.message });
  }
});

module.exports = router;
