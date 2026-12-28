'use strict';

const { getPool, query } = require('../db');
const gateway = require('./razorpay');
const { createCreditService } = require('../credits/service');
const wallet = createCreditService();
const mode = 'razorpay_test';

function fail(code, status = 409) {
  throw Object.assign(new Error(code), { code, status, expose: true });
}

async function transaction(work) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function plans() {
  const { rows } = await query(`SELECT id,code,name,revision,currency,price_paise::int AS "amountPaise",
    seconds+bonus_seconds AS seconds,validity_days AS "validityDays"
    FROM plans WHERE enabled AND price_paise>0 ORDER BY price_paise,revision DESC`);
  return rows;
}

async function getPayment(id, userId) {
  if (!/^[a-f0-9-]{36}$/i.test(id)) fail('PAYMENT_NOT_FOUND', 404);
  const { rows: [row] } = await query(`SELECT * FROM payments WHERE id=$1 AND provider_mode=$2
    AND ($3::uuid IS NULL OR user_id=$3)`, [id, mode, userId]);
  if (!row) fail('PAYMENT_NOT_FOUND', 404);
  return row;
}

function checkOrder(row, order) {
  if (!/^order_[a-z0-9]+$/i.test(order?.id) || order.receipt !== row.id ||
      (row.razorpay_order_id && row.razorpay_order_id !== order.id) ||
      order.amount !== Number(row.amount_paise) || order.currency !== row.currency ||
      order.notes?.user_id !== row.user_id || order.notes?.payment_id !== row.id ||
      order.notes?.mode !== mode) fail('ORDER_MISMATCH');
}

async function createCheckout({ userId, planId, idempotencyKey }) {
  const client = gateway.getRazorpayClient();
  if (typeof idempotencyKey !== 'string' || !/^[\w-]{8,128}$/.test(idempotencyKey) ||
      typeof planId !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(planId)) {
    fail('PLAN_AND_RETRY_ID_REQUIRED', 400);
  }
  // Only the request that inserts the row may create an external order.
  const inserted = await query(`INSERT INTO payments
    (user_id,amount_paise,currency,status,idempotency_key,provider_mode,plan_id,plan_code,
     plan_revision,plan_name,grant_seconds,validity_days)
    SELECT $1,price_paise,currency,'pending',$2,$3,id,code,revision,name,seconds+bonus_seconds,validity_days
    FROM plans WHERE id=$4 AND enabled AND price_paise>0
    ON CONFLICT (user_id,idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING RETURNING *`,
  [userId, idempotencyKey, mode, planId]);
  const row = inserted.rows[0] || (await query(`SELECT * FROM payments
    WHERE user_id=$1 AND idempotency_key=$2`, [userId, idempotencyKey])).rows[0];
  if (!row) fail('PLAN_UNAVAILABLE', 404);
  if (row.provider_mode !== mode || row.plan_id !== planId) fail('CHECKOUT_CONFLICT');
  if (row.razorpay_order_id) return row;

  let order;
  if (inserted.rowCount) {
    order = await client.orders.create({
      amount: Number(row.amount_paise), currency: row.currency, receipt: row.id,
      notes: { user_id: userId, payment_id: row.id, mode },
    });
  } else {
    // The process may have stopped after Razorpay accepted create().
    const result = await client.orders.all({ receipt: row.id });
    const matches = result.items.filter(item => item.receipt === row.id);
    if (matches.length !== 1) fail('ORDER_RECONCILIATION_PENDING', 503);
    order = matches[0];
  }
  checkOrder(row, order);
  const updated = await query(`UPDATE payments SET razorpay_order_id=$2
    WHERE id=$1 AND (razorpay_order_id IS NULL OR razorpay_order_id=$2) RETURNING *`, [row.id, order.id]);
  if (!updated.rowCount) fail('ORDER_CONFLICT');
  return updated.rows[0];
}

// Re-fetch via the configured test account even for signed callbacks. Never
// perform network IO while holding the order or wallet lock.
async function reconcile(orderId, paymentId) {
  if (!/^order_[a-z0-9]+$/i.test(orderId) || (paymentId && !/^pay_[a-z0-9]+$/i.test(paymentId))) {
    fail('INVALID_REFERENCE', 400);
  }
  const client = gateway.getRazorpayClient();
  const order = await client.orders.fetch(orderId);
  if (order.id !== orderId || !order.receipt) fail('ORDER_MISMATCH');
  const row = await getPayment(order.receipt);
  checkOrder(row, order);
  const attempts = paymentId ? [] : (await client.orders.fetchPayments(orderId)).items;
  // A failed attempt leaves the same order available for retry.
  const payment = paymentId ? await client.payments.fetch(paymentId)
    : attempts.find(item => item.status === 'captured') ||
      attempts.find(item => item.status === 'failed');
  if (!payment) return row;
  if (!/^pay_[a-z0-9]+$/i.test(payment.id) || (paymentId && paymentId !== payment.id) ||
      payment.order_id !== orderId || payment.amount !== order.amount ||
      payment.currency !== order.currency ||
      !['created','authorized','captured','failed','refunded'].includes(payment.status)) fail('PAYMENT_MISMATCH');
  if (['captured','refunded'].includes(payment.status) && (payment.captured !== true || order.status !== 'paid' ||
      order.amount_paid !== order.amount)) fail('CAPTURE_UNCONFIRMED');

  return transaction(async db => {
    const { rows: [locked] } = await db.query('SELECT * FROM payments WHERE id=$1 FOR UPDATE', [row.id]);
    checkOrder(locked, order);
    if (locked.provider_mode !== mode || locked.subscription_id) fail('WRONG_PRODUCT');
    // Replays after a refund find the original fulfillment. Refunded money never grants time.
    if (locked.razorpay_payment_id === payment.id && ['paid','refunded'].includes(locked.status)) return locked;
    // A second capture on a fulfilled order is recorded for refund and never grants time.
    const extra = ['paid','refunded'].includes(locked.status) && ['captured','refunded'].includes(payment.status);
    if (!extra && (payment.status === 'refunded' || payment.amount_refunded > 0)) fail('PAYMENT_MISMATCH');
    const attempt = await db.query(`INSERT INTO payment_attempts(razorpay_payment_id,payment_id,status)
      VALUES ($1,$2,$3) ON CONFLICT (razorpay_payment_id) DO UPDATE
      SET status=CASE WHEN payment_attempts.status='captured' THEN 'captured' ELSE EXCLUDED.status END,
          updated_at=now() WHERE payment_attempts.payment_id=EXCLUDED.payment_id`,
    [payment.id, locked.id, extra ? 'captured' : payment.status]);
    if (!attempt.rowCount) fail('ATTEMPT_CONFLICT');
    if (extra || payment.status !== 'captured') return locked;
    if (locked.status === 'paid' && locked.razorpay_payment_id === payment.id) return locked;
    if (locked.status !== 'pending') fail('PAYMENT_CONFLICT');
    const paid = await db.query(`UPDATE payments SET status='paid',paid_at=now(),
      razorpay_order_id=$2,razorpay_payment_id=$3 WHERE id=$1 RETURNING *`,
    [locked.id, orderId, payment.id]);
    const expiresAt = locked.validity_days == null ? null
      : new Date(paid.rows[0].paid_at.getTime() + locked.validity_days * 86400000);
    await wallet.apply(locked.user_id, {
      kind: 'grant', operationId: 'order:' + locked.id, sourceType: 'purchase',
      sourceId: locked.id, planId: locked.plan_id, seconds: locked.grant_seconds, expiresAt,
    }, db);
    return paid.rows[0];
  });
}

async function recordWebhookEvent({ providerEventId, eventType, signatureValid }) {
  const inserted = await query(`INSERT INTO webhook_events
    (provider,razorpay_event_id,event_type,status,signature_valid)
    VALUES ($1,$2,$3,'received',$4) ON CONFLICT DO NOTHING RETURNING id`,
  [mode, providerEventId, eventType, signatureValid]);
  return inserted.rows[0] || null;
}

module.exports = { plans, getPayment, createCheckout, reconcile, recordWebhookEvent, mode, fail };
