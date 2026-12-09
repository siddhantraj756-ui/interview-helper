const { getPool, query } = require('../db');
const { getPlanConfig } = require('../config/access');
const { getRazorpayClient, isRazorpayConfigured } = require('./razorpay');

async function createCheckout({ userId, idempotencyKey }) {
  if (!isRazorpayConfigured()) {
    throw Object.assign(new Error('Razorpay keys are missing in server/.env'), {
      status: 503,
      code: 'BILLING_NOT_CONFIGURED',
      expose: true,
    });
  }

  const plan = getPlanConfig();
  if (!Number.isFinite(plan.pricePaise) || plan.pricePaise <= 0) {
    throw Object.assign(new Error('Invalid PLAN_PRICE_PAISE'), {
      status: 500,
      code: 'PLAN_MISCONFIGURED',
      expose: true,
    });
  }

  if (idempotencyKey) {
    const existing = await query(
      `SELECT id, status, razorpay_order_id, amount_paise, currency
       FROM payments
       WHERE user_id = $1 AND idempotency_key = $2
       LIMIT 1`,
      [userId, idempotencyKey]
    );
    if (existing.rows[0]?.razorpay_order_id) {
      return {
        paymentId: existing.rows[0].id,
        orderId: existing.rows[0].razorpay_order_id,
        amountPaise: Number(existing.rows[0].amount_paise),
        currency: existing.rows[0].currency,
        keyId: process.env.RAZORPAY_KEY_ID,
        plan,
      };
    }
  }

  const paymentInsert = await query(
    `INSERT INTO payments (user_id, amount_paise, currency, status, idempotency_key)
     VALUES ($1, $2, $3, 'pending', $4)
     RETURNING id`,
    [userId, plan.pricePaise, plan.currency, idempotencyKey || null]
  );
  const paymentId = paymentInsert.rows[0].id;

  const razorpay = getRazorpayClient();
  const order = await razorpay.orders.create({
    amount: plan.pricePaise,
    currency: plan.currency,
    receipt: String(paymentId).slice(0, 40),
    notes: {
      user_id: userId,
      payment_id: paymentId,
      plan_code: plan.code,
    },
  });

  await query(
    `UPDATE payments
     SET razorpay_order_id = $2
     WHERE id = $1`,
    [paymentId, order.id]
  );

  return {
    paymentId,
    orderId: order.id,
    amountPaise: plan.pricePaise,
    currency: plan.currency,
    keyId: process.env.RAZORPAY_KEY_ID,
    plan,
  };
}

async function activateSubscriptionFromPayment({
  paymentId,
  razorpayPaymentId,
  razorpayOrderId,
}) {
  const paymentResult = await query(
    `SELECT id, user_id, status, amount_paise, currency
     FROM payments
     WHERE id = $1 OR razorpay_order_id = $2
     ORDER BY created_at DESC
     LIMIT 1`,
    [paymentId || null, razorpayOrderId || null]
  );
  const payment = paymentResult.rows[0];
  if (!payment) {
    throw Object.assign(new Error('Payment not found'), {
      status: 404,
      code: 'PAYMENT_NOT_FOUND',
      expose: true,
    });
  }

  if (payment.status === 'paid') {
    return getSubscriptionSnapshot(payment.user_id);
  }

  const plan = getPlanConfig();
  const periodStart = new Date();
  const periodEnd = new Date(periodStart.getTime() + plan.intervalDays * 24 * 60 * 60 * 1000);

  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE payments
       SET status = 'paid',
           razorpay_payment_id = COALESCE($2, razorpay_payment_id),
           razorpay_order_id = COALESCE($3, razorpay_order_id),
           paid_at = NOW()
       WHERE id = $1`,
      [payment.id, razorpayPaymentId || null, razorpayOrderId || null]
    );

    const existingSub = await client.query(
      `SELECT id FROM subscriptions
       WHERE user_id = $1
       ORDER BY updated_at DESC
       LIMIT 1`,
      [payment.user_id]
    );

    let subscriptionId;
    if (existingSub.rows[0]) {
      const updated = await client.query(
        `UPDATE subscriptions
         SET plan_code = $2,
             status = 'active',
             period_start = $3,
             period_end = $4,
             cancel_at_period_end = FALSE,
             updated_at = NOW()
         WHERE id = $1
         RETURNING id`,
        [existingSub.rows[0].id, plan.code, periodStart.toISOString(), periodEnd.toISOString()]
      );
      subscriptionId = updated.rows[0].id;
    } else {
      const inserted = await client.query(
        `INSERT INTO subscriptions (
           user_id, plan_code, status, period_start, period_end, cancel_at_period_end
         ) VALUES ($1, $2, 'active', $3, $4, FALSE)
         RETURNING id`,
        [payment.user_id, plan.code, periodStart.toISOString(), periodEnd.toISOString()]
      );
      subscriptionId = inserted.rows[0].id;
    }

    await client.query(
      `UPDATE payments
       SET subscription_id = $2
       WHERE id = $1`,
      [payment.id, subscriptionId]
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  return getSubscriptionSnapshot(payment.user_id);
}

async function getSubscriptionSnapshot(userId) {
  const result = await query(
    `SELECT id, plan_code, status, period_start, period_end, cancel_at_period_end, updated_at
     FROM subscriptions
     WHERE user_id = $1
     ORDER BY updated_at DESC
     LIMIT 1`,
    [userId]
  );
  return result.rows[0] || null;
}

async function recordWebhookEvent({ providerEventId, eventType, signatureValid }) {
  const inserted = await query(
    `INSERT INTO webhook_events (provider, razorpay_event_id, event_type, status, signature_valid)
     VALUES ('razorpay', $1, $2, 'received', $3)
     ON CONFLICT (provider, razorpay_event_id) DO NOTHING
     RETURNING id`,
    [providerEventId, eventType, !!signatureValid]
  );
  return inserted.rows[0] || null;
}

async function markWebhookProcessed(eventId, status = 'processed', failureCode = null) {
  await query(
    `UPDATE webhook_events
     SET status = $2,
         processed_at = NOW(),
         failure_code = $3
     WHERE id = $1`,
    [eventId, status, failureCode]
  );
}

module.exports = {
  createCheckout,
  activateSubscriptionFromPayment,
  getSubscriptionSnapshot,
  recordWebhookEvent,
  markWebhookProcessed,
};
