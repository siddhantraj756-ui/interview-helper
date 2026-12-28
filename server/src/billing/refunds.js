'use strict';

const { getPool, query } = require('../db');
const gateway = require('./razorpay');
const { createCreditService } = require('../credits/service');
const { fail, reasonOf, requestKey, prior, record } = require('../admin/audit');
const wallet = createCreditService();
const mode = 'razorpay_test';
const system = { label: 'razorpay' };
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const open = ['review', 'pending', 'processing'];

async function transaction(work) {
  const db = await getPool().connect();
  try {
    await db.query('BEGIN');
    const result = await work(db);
    await db.query('COMMIT');
    return result;
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    db.release();
  }
}

// Cumulative rounding returns exactly the purchased seconds once fully refunded.
function share(payment, before, amount) {
  const total = Number(payment.amount_paise), seconds = payment.grant_seconds;
  return Math.floor(seconds * (before + amount) / total) - Math.floor(seconds * before / total);
}

// Locks the wallet before reading the grant so a session cannot reserve in between.
async function hold(db, payment, { kind, amount, status, providerRef = null, actor = null, reason = null }) {
  await db.query('SELECT 1 FROM credit_wallets WHERE user_id=$1 FOR UPDATE', [payment.user_id]);
  const { rows: [{ committed }] } = await db.query(`SELECT COALESCE(SUM(amount_paise),0)::bigint AS committed
    FROM refunds WHERE payment_id=$1 AND status = ANY($2)`, [payment.id, open]);
  const before = Number(payment.refunded_paise) + Number(committed);
  if (amount > Number(payment.amount_paise) - before) fail('REFUND_EXCEEDS_PAYMENT', 409);
  const seconds = share(payment, before, amount);
  const { rows: [grant] } = await db.query(`SELECT id,
    CASE WHEN expires_at <= clock_timestamp() THEN 0 ELSE available_seconds END AS available
    FROM credit_grants WHERE source_type='purchase' AND source_id=$1 AND user_id=$2`,
  [payment.id, payment.user_id]);
  const held = Math.min(seconds, grant?.available ?? 0);
  const { rows: [refund] } = await db.query(`INSERT INTO refunds
    (kind,payment_id,user_id,provider_ref,amount_paise,seconds,held_seconds,status,requested_by,reason)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
  [kind, payment.id, payment.user_id, providerRef, amount, seconds, held,
    status ?? (held < seconds ? 'review' : 'pending'), actor, reason]);
  if (held) {
    await wallet.apply(payment.user_id, { kind: 'reserve', grantId: grant.id, seconds: held,
      operationId: 'refund:' + refund.id }, db);
  }
  return refund;
}

async function lockedPayment(db, id) {
  if (!uuid.test(id || '')) fail('PAYMENT_NOT_FOUND', 404);
  const { rows: [payment] } = await db.query(`SELECT * FROM payments
    WHERE id=$1 AND provider_mode=$2 FOR UPDATE`, [id, mode]);
  if (!payment) fail('PAYMENT_NOT_FOUND', 404);
  return payment;
}

async function grantOf(db, refund) {
  const { rows: [grant] } = await db.query(`SELECT id FROM credit_grants
    WHERE source_type='purchase' AND source_id=$1 AND user_id=$2`, [refund.payment_id, refund.user_id]);
  return grant?.id;
}

async function replayed(actor, key) {
  const db = await getPool().connect();
  try { return await prior(db, actor, key); } finally { db.release(); }
}

async function request(actor, paymentId, body = {}) {
  const reason = reasonOf(body.reason), key = requestKey(body.requestKey);
  const amount = body.amountPaise;
  if (!Number.isSafeInteger(amount) || amount < 100) fail('INVALID_AMOUNT');
  const earlier = await replayed(actor, key);
  if (earlier) return detail(earlier.reference);
  const refund = await transaction(async db => {
    const payment = await lockedPayment(db, paymentId);
    if (payment.user_id === actor.id) fail('SELF_ACTION', 403);
    if (payment.status !== 'paid' || !payment.razorpay_payment_id) fail('PAYMENT_NOT_REFUNDABLE', 409);
    const { rowCount: busy } = await db.query(`SELECT 1 FROM refunds WHERE payment_id=$1 AND kind='refund'
      AND status = ANY($2)`, [payment.id, open]);
    if (busy) fail('REFUND_ALREADY_OPEN', 409);
    const created = await hold(db, payment, { kind: 'refund', amount, actor: actor.id, reason });
    await record(db, actor, { action: 'refund.request', reason, target: payment.user_id, key,
      reference: created.id, outcome: created.status,
      details: { paymentId, amountPaise: amount, seconds: created.seconds, heldSeconds: created.held_seconds } });
    return created;
  });
  return refund.status === 'pending' ? submit(refund.id) : refund;
}

async function decide(actor, refundId, body = {}, approve) {
  const reason = reasonOf(body.reason), key = requestKey(body.requestKey);
  if (!uuid.test(refundId || '')) fail('REFUND_NOT_FOUND', 404);
  const earlier = await replayed(actor, key);
  if (earlier) return detail(refundId);
  const refund = await transaction(async db => {
    const { rows: [row] } = await db.query(`SELECT * FROM refunds WHERE id=$1 AND kind='refund' FOR UPDATE`, [refundId]);
    if (!row) fail('REFUND_NOT_FOUND', 404);
    if (row.status !== 'review') fail('REFUND_NOT_IN_REVIEW', 409);
    if (row.user_id === actor.id) fail('SELF_ACTION', 403);
    if (approve && row.requested_by === actor.id) fail('SECOND_APPROVER_REQUIRED', 403);
    let next;
    if (approve) {
      next = (await db.query(`UPDATE refunds SET status='pending',approved_by=$2,updated_at=now()
        WHERE id=$1 RETURNING *`, [row.id, actor.id])).rows[0];
    } else {
      await wallet.settleHold(row.user_id, { reservationId: 'refund:' + row.id }, db);
      next = (await db.query(`UPDATE refunds SET status='rejected',updated_at=now(),settled_at=now()
        WHERE id=$1 RETURNING *`, [row.id])).rows[0];
    }
    await record(db, actor, { action: approve ? 'refund.approve' : 'refund.reject', reason, key,
      target: row.user_id, reference: row.id, outcome: next.status,
      details: { unrecoverableSeconds: row.seconds - row.held_seconds } });
    return next;
  });
  return refund.status === 'pending' ? submit(refund.id) : refund;
}

// Network calls happen outside locks. A lost response is recovered by the receipt.
async function submit(refundId) {
  const { rows: [row] } = await query(`SELECT r.*,p.razorpay_payment_id FROM refunds r
    JOIN payments p ON p.id=r.payment_id WHERE r.id=$1`, [refundId]);
  if (!row || row.status !== 'pending') return row && detail(row.id);
  const client = gateway.getRazorpayClient();
  let remote;
  try {
    const existing = await client.payments.fetchMultipleRefund(row.razorpay_payment_id, { count: 100 });
    remote = existing.items?.find(item => item.receipt === row.id || item.notes?.refund_id === row.id);
    remote ||= await client.payments.refund(row.razorpay_payment_id, {
      amount: Number(row.amount_paise), speed: 'normal', receipt: row.id, notes: { refund_id: row.id },
    });
  } catch (err) {
    await query(`UPDATE refunds SET failure_code=$2,updated_at=now() WHERE id=$1 AND status='pending'`,
      [row.id, String(err?.error?.code || err?.code || 'PROVIDER_UNAVAILABLE').slice(0, 64)]);
    fail('REFUND_SUBMIT_FAILED', 502);
  }
  return apply(remote, row.id);
}

function verify(refund, payment, remote) {
  if (!/^rfnd_[a-z0-9]+$/i.test(remote?.id) || remote.payment_id !== payment.razorpay_payment_id ||
      remote.amount !== Number(refund.amount_paise) ||
      (refund.provider_ref && refund.provider_ref !== remote.id) ||
      (!refund.provider_ref && remote.receipt !== refund.id && remote.notes?.refund_id !== refund.id)) {
    fail('REFUND_MISMATCH', 409);
  }
}

async function settle(db, refund, outcome, actor, details = {}) {
  const reservationId = 'refund:' + refund.id;
  if (outcome === 'processed') {
    const reversed = await wallet.settleHold(refund.user_id,
      { reservationId, reverseGrantId: await grantOf(db, refund) }, db);
    await db.query(`UPDATE payments SET refunded_paise=refunded_paise+$2,
      status=CASE WHEN refunded_paise+$2=amount_paise THEN 'refunded' ELSE status END WHERE id=$1`,
    [refund.payment_id, refund.amount_paise]);
    details.reversedSeconds = reversed;
    details.unrecoveredSeconds = refund.seconds - reversed;
    refund = (await db.query(`UPDATE refunds SET status='processed',reversed_seconds=$2,
      updated_at=now(),settled_at=now() WHERE id=$1 RETURNING *`, [refund.id, reversed])).rows[0];
  } else {
    await wallet.settleHold(refund.user_id, { reservationId }, db);
    refund = (await db.query(`UPDATE refunds SET status=$2,failure_code=$3,updated_at=now(),settled_at=now()
      WHERE id=$1 RETURNING *`, [refund.id, outcome, outcome === 'failed' ? 'PROVIDER_FAILED' : null])).rows[0];
  }
  await record(db, actor, { action: refund.kind + '.' + outcome, target: refund.user_id,
    reason: 'Provider confirmed ' + refund.kind + ' outcome', reference: refund.provider_ref || refund.id,
    outcome: refund.status, details: { refundId: refund.id, amountPaise: Number(refund.amount_paise), ...details } });
  return refund;
}

// One locked transition per refund. Repeated provider events find it settled.
async function apply(remote, refundId) {
  return transaction(async db => {
    const { rows: [refund] } = await db.query(`SELECT * FROM refunds WHERE id=$1 AND kind='refund' FOR UPDATE`, [refundId]);
    if (!refund) fail('REFUND_NOT_FOUND', 404);
    const payment = await lockedPayment(db, refund.payment_id);
    verify(refund, payment, remote);
    if (!open.includes(refund.status)) return refund;
    if (refund.status === 'pending') {
      await db.query(`UPDATE refunds SET status='processing',provider_ref=$2,failure_code=NULL,updated_at=now()
        WHERE id=$1`, [refund.id, remote.id]);
      refund.status = 'processing';
      refund.provider_ref = remote.id;
    }
    if (remote.status === 'processed') return settle(db, refund, 'processed', system);
    if (remote.status === 'failed') return settle(db, refund, 'failed', system);
    return refund;
  });
}

async function sync(refundId) {
  if (!uuid.test(refundId || '')) fail('REFUND_NOT_FOUND', 404);
  const { rows: [row] } = await query('SELECT * FROM refunds WHERE id=$1', [refundId]);
  if (!row) fail('REFUND_NOT_FOUND', 404);
  if (row.kind !== 'refund' || !open.includes(row.status)) return row;
  if (!row.provider_ref) return submit(row.id);
  return apply(await gateway.getRazorpayClient().refunds.fetch(row.provider_ref), row.id);
}

// Refund events are re-fetched. A provider refund without a local request is
// recorded and reverses only the unspent share of its purchase.
async function onRefundEvent(entity) {
  if (!/^rfnd_[a-z0-9]+$/i.test(entity?.id)) throw Error('Invalid refund reference');
  const remote = await gateway.getRazorpayClient().refunds.fetch(entity.id);
  const local = uuid.test(remote.receipt || '') ? remote.receipt
    : uuid.test(remote.notes?.refund_id || '') ? remote.notes.refund_id : null;
  const { rows: [known] } = await query(`SELECT id FROM refunds WHERE provider_ref=$1 OR id=$2::uuid`,
    [remote.id, local]);
  if (known) return apply(remote, known.id);
  const duplicate = await duplicateRefund(remote);
  if (duplicate) return duplicate;
  const created = await transaction(async db => {
    const { rows: [payment] } = await db.query(`SELECT * FROM payments WHERE razorpay_payment_id=$1
      AND provider_mode=$2 FOR UPDATE`, [remote.payment_id, mode]);
    if (!payment || !['paid', 'refunded'].includes(payment.status)) throw Error('Unknown refunded payment');
    const { rows: [again] } = await db.query('SELECT id FROM refunds WHERE provider_ref=$1', [remote.id]);
    if (again) return again;
    const refund = await hold(db, payment, { kind: 'refund', amount: remote.amount, status: 'processing',
      providerRef: remote.id, reason: 'Refund created at the provider' });
    await record(db, system, { action: 'refund.external', reason: 'Provider refund without local request',
      target: payment.user_id, reference: remote.id, outcome: 'processing',
      details: { refundId: refund.id, amountPaise: remote.amount, heldSeconds: refund.held_seconds } });
    return refund;
  });
  return apply(remote, created.id);
}

// Refunding a second capture returns money that never granted time. Only the
// attempt is marked; a failed refund reopens it for reconciliation.
async function duplicateRefund(remote) {
  return transaction(async db => {
    const { rows: [attempt] } = await db.query(`SELECT a.razorpay_payment_id,a.refunded_at,p.id AS payment_id,p.user_id
      FROM payment_attempts a JOIN payments p ON p.id=a.payment_id
      WHERE a.razorpay_payment_id=$1 AND a.status='captured' AND p.provider_mode=$2
        AND p.razorpay_payment_id IS DISTINCT FROM a.razorpay_payment_id FOR UPDATE OF a`, [remote.payment_id, mode]);
    if (!attempt) return null;
    const failed = remote.status === 'failed';
    const { rowCount } = await db.query(`UPDATE payment_attempts SET refunded_at=$2,updated_at=now()
      WHERE razorpay_payment_id=$1 AND (refunded_at IS NULL) = $3`,
    [attempt.razorpay_payment_id, failed ? null : new Date(), !failed]);
    if (rowCount) {
      await record(db, system, { action: failed ? 'refund.duplicate_failed' : 'refund.duplicate_capture',
        reason: 'Provider refund of a second capture', target: attempt.user_id, reference: remote.id,
        outcome: failed ? 'failed' : 'accepted',
        details: { paymentId: attempt.payment_id, capture: attempt.razorpay_payment_id, amountPaise: remote.amount } });
    }
    return { duplicateCapture: attempt.razorpay_payment_id, status: failed ? 'failed' : 'accepted' };
  });
}

// Disputes hold unspent time while open, reverse it if lost and release it if won.
async function onDisputeEvent(entity) {
  if (!/^disp_[a-z0-9]+$/i.test(entity?.id)) throw Error('Invalid dispute reference');
  const remote = await gateway.getRazorpayClient().disputes.fetch(entity.id);
  if (remote.id !== entity.id || !/^pay_[a-z0-9]+$/i.test(remote.payment_id) ||
      !Number.isSafeInteger(remote.amount) || remote.amount <= 0) throw Error('Dispute mismatch');
  return transaction(async db => {
    const { rows: [payment] } = await db.query(`SELECT * FROM payments WHERE razorpay_payment_id=$1
      AND provider_mode=$2 FOR UPDATE`, [remote.payment_id, mode]);
    if (!payment) throw Error('Unknown disputed payment');
    let { rows: [dispute] } = await db.query(`SELECT * FROM refunds WHERE provider_ref=$1 FOR UPDATE`, [remote.id]);
    if (!dispute) {
      dispute = await hold(db, payment, { kind: 'dispute', amount: remote.amount, status: 'pending',
        providerRef: remote.id, reason: 'Payment disputed at the provider' });
      await record(db, system, { action: 'dispute.open', reason: 'Payment disputed at the provider',
        target: payment.user_id, reference: remote.id, outcome: 'pending',
        details: { refundId: dispute.id, amountPaise: remote.amount, heldSeconds: dispute.held_seconds } });
    }
    if (!open.includes(dispute.status)) return dispute;
    if (remote.status === 'lost') return settle(db, dispute, 'processed', system);
    if (['won', 'closed'].includes(remote.status)) return settle(db, dispute, 'rejected', system);
    return dispute;
  });
}

async function detail(refundId) {
  const { rows: [row] } = await query('SELECT * FROM refunds WHERE id=$1', [refundId]);
  return row || null;
}

module.exports = { request, approve: (a, id, b) => decide(a, id, b, true), reject: (a, id, b) => decide(a, id, b, false),
  submit, sync, onRefundEvent, onDisputeEvent, share };
