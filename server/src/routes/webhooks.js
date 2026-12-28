'use strict';

const express = require('express');
const { query } = require('../db');
const { verifyWebhookSignature, isRazorpayConfigured } = require('../billing/razorpay');
const { recordWebhookEvent, reconcile, mode } = require('../billing/service');
const refunds = require('../billing/refunds');
const router = express.Router();

router.post('/razorpay', async (req, res) => {
  if (!isRazorpayConfigured()) return res.status(503).json({ error: 'BILLING_NOT_CONFIGURED' });
  if (!Buffer.isBuffer(req.body) || !verifyWebhookSignature(req.body, req.get('x-razorpay-signature'))) {
    return res.status(400).json({ error: 'INVALID_SIGNATURE' });
  }
  let payload;
  try { payload = JSON.parse(req.body.toString('utf8')); }
  catch { return res.status(400).json({ error: 'INVALID_JSON' }); }
  const providerEventId = req.get('x-razorpay-event-id');
  const eventType = payload?.event;
  if (!providerEventId || typeof eventType !== 'string') return res.status(400).json({ error: 'INVALID_EVENT' });

  let claim;
  try {
    await recordWebhookEvent({ providerEventId, eventType, signatureValid: true });
    // A failed delivery or abandoned lease is retryable. A duplicate in
    // progress must not acknowledge an event the first worker might lose.
    const result = await query(`UPDATE webhook_events SET status='processing',
      attempts=attempts+1, processing_started_at=now(),failure_code=NULL
      WHERE provider=$1 AND razorpay_event_id=$2 AND event_type=$3 AND
        (status IN ('received','failed') OR
         (status='processing' AND processing_started_at < now()-interval '2 minutes'))
      RETURNING id,attempts`, [mode, providerEventId, eventType]);
    claim = result.rows[0];
    if (!claim) {
      const prior = await query(`SELECT status FROM webhook_events
        WHERE provider=$1 AND razorpay_event_id=$2 AND event_type=$3`, [mode, providerEventId, eventType]);
      if (['processed','ignored'].includes(prior.rows[0]?.status)) return res.json({ ok: true, duplicate: true });
      return res.status(503).json({ error: 'EVENT_BUSY' });
    }
    const refundEvent = ['refund.created','refund.processed','refund.failed'].includes(eventType);
    const disputeEvent = /^payment\.dispute\.(created|won|lost|closed|under_review|action_required)$/.test(eventType);
    const supported = refundEvent || disputeEvent ||
      ['order.paid','payment.captured','payment.failed','payment.authorized'].includes(eventType);
    if (refundEvent) await refunds.onRefundEvent(payload.payload?.refund?.entity);
    else if (disputeEvent) await refunds.onDisputeEvent(payload.payload?.dispute?.entity);
    else if (supported) {
      const payment = payload.payload?.payment?.entity;
      const order = payload.payload?.order?.entity;
      if ((payment && order && payment.order_id !== order.id) ||
          (eventType.startsWith('payment.') && !payment?.id)) throw Error('Invalid references');
      const row = await reconcile(payment?.order_id || order?.id, payment?.id);
      if (['order.paid','payment.captured'].includes(eventType) && !['paid','refunded'].includes(row.status)) {
        throw Error('Capture not yet confirmed');
      }
    }
    await query(`UPDATE webhook_events SET status=$3,processed_at=now()
      WHERE id=$1 AND attempts=$2`, [claim.id, claim.attempts, supported ? 'processed' : 'ignored']);
    res.json({ ok: true });
  } catch {
    if (claim) await query(`UPDATE webhook_events SET status='failed',failure_code='PROCESS_FAILED'
      WHERE id=$1 AND attempts=$2`, [claim.id, claim.attempts]).catch(() => {});
    res.status(500).json({ error: 'WEBHOOK_PROCESS_FAILED' });
  }
});

module.exports = router;
