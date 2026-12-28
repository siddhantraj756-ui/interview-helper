'use strict';

const { getPool, query } = require('../db');
const gateway = require('../billing/razorpay');
const billing = require('../billing/service');
const refunds = require('../billing/refunds');
const { createCreditService } = require('../credits/service');
const { createUsageService } = require('../usage/sessions');
const { fail, reasonOf, requestKey, prior, record } = require('../admin/audit');
const credits = createCreditService();
const usage = createUsageService();
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const mode = billing.mode;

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

// Holds still reserved on an unexpired grant that no active session or open
// refund owns. Expiry clears a grant's whole hold, matching settleHold.
const ORPHAN_HOLDS = `WITH holds AS (
    SELECT l.user_id,COALESCE(l.reservation_id,l.operation_id) AS reservation,SUM(l.reserved_delta)::int AS held
    FROM credit_ledger l JOIN credit_grants g ON g.id=l.grant_id
    WHERE g.reserved_seconds>0 AND (l.kind='reserve' OR l.reservation_id IS NOT NULL)
      AND ($1::uuid IS NULL OR l.user_id=$1)
    GROUP BY 1,2 HAVING SUM(l.reserved_delta)>0)
  SELECT h.* FROM holds h
  WHERE NOT EXISTS (SELECT 1 FROM usage_sessions s WHERE s.user_id=h.user_id AND s.status='active'
      AND s.reservation_id=h.reservation)
    AND NOT EXISTS (SELECT 1 FROM refunds r WHERE 'refund:' || r.id = h.reservation
      AND r.status IN ('review','pending','processing'))
  ORDER BY h.user_id,h.reservation LIMIT 100`;

const dailyLimit = () => Number(process.env.ALERT_DAILY_SECONDS) || 43200;

// Each check returns rows with a reference and an optional user_id. Rows never
// include emails or tokens because they are copied into alerts.
const checks = [
  ['paid_without_grant', 'critical', () => query(`SELECT p.id AS reference,p.user_id,p.status,p.paid_at,
      p.grant_seconds FROM payments p WHERE p.provider_mode IS NOT NULL AND p.status IN ('paid','refunded')
      AND NOT EXISTS (SELECT 1 FROM credit_grants g WHERE g.source_type='purchase' AND g.source_id=p.id::text)
      ORDER BY p.paid_at LIMIT 100`)],
  ['grant_without_payment', 'critical', () => query(`SELECT g.id AS reference,g.user_id,g.source_id AS payment_id,
      g.original_seconds,p.status AS payment_status FROM credit_grants g
      LEFT JOIN payments p ON p.id::text=g.source_id AND p.provider_mode IS NOT NULL
      WHERE g.source_type='purchase' AND (p.id IS NULL OR p.user_id<>g.user_id OR p.status NOT IN ('paid','refunded'))
      ORDER BY g.granted_at LIMIT 100`)],
  ['duplicate_capture', 'critical', () => query(`SELECT a.razorpay_payment_id AS reference,p.user_id,
      p.id AS payment_id,p.amount_paise FROM payment_attempts a JOIN payments p ON p.id=a.payment_id
      WHERE a.status='captured' AND a.refunded_at IS NULL AND p.provider_mode IS NOT NULL
        AND a.razorpay_payment_id IS DISTINCT FROM p.razorpay_payment_id
      ORDER BY a.updated_at LIMIT 100`)],
  ['uncaptured_payment', 'warning', () => query(`SELECT p.id AS reference,p.user_id,p.razorpay_order_id,
      a.razorpay_payment_id AS attempt,a.updated_at FROM payment_attempts a JOIN payments p ON p.id=a.payment_id
      WHERE p.status='pending' AND p.provider_mode IS NOT NULL AND a.status='authorized'
        AND a.updated_at < now()-interval '15 minutes'
      ORDER BY a.updated_at LIMIT 100`)],
  ['failed_webhook', 'warning', () => query(`SELECT id::text AS reference,event_type,status,attempts,failure_code,
      received_at FROM webhook_events WHERE received_at > now()-interval '7 days' AND (status='failed'
        OR (status='processing' AND processing_started_at < now()-interval '10 minutes')
        OR (status='received' AND received_at < now()-interval '10 minutes'))
      ORDER BY received_at LIMIT 100`)],
  ['refund_unsettled', 'warning', () => query(`SELECT id AS reference,user_id,kind,status,amount_paise,failure_code,
      updated_at FROM refunds WHERE kind='refund' AND status IN ('pending','processing')
        AND updated_at < now()-interval '30 minutes' ORDER BY updated_at LIMIT 100`)],
  ['refund_awaiting_approval', 'warning', () => query(`SELECT id AS reference,user_id,amount_paise,created_at
      FROM refunds WHERE status='review' AND created_at < now()-interval '24 hours' ORDER BY created_at LIMIT 100`)],
  ['stuck_session', 'warning', () => query(`SELECT id AS reference,user_id,authorized_until,held_seconds
      FROM usage_sessions WHERE status='active' AND authorized_until < now()-interval '2 minutes'
      ORDER BY authorized_until LIMIT 100`)],
  ['orphan_hold', 'critical', () => query(ORPHAN_HOLDS, [null]).then(r => ({ rows: r.rows.map(h =>
    ({ reference: h.user_id + ':' + h.reservation, user_id: h.user_id, reservation: h.reservation, held: h.held })) }))],
  ['ledger_mismatch', 'critical', () => query(`SELECT w.user_id AS reference,w.user_id,
      w.available_seconds,w.reserved_seconds,COALESCE(g.available,0)::int AS grant_available,
      COALESCE(g.reserved,0)::int AS grant_reserved,COALESCE(l.available,0)::int AS ledger_available,
      COALESCE(l.reserved,0)::int AS ledger_reserved
    FROM credit_wallets w
    LEFT JOIN (SELECT user_id,SUM(available_seconds) AS available,SUM(reserved_seconds) AS reserved
      FROM credit_grants GROUP BY user_id) g ON g.user_id=w.user_id
    LEFT JOIN (SELECT user_id,SUM(available_delta) AS available,SUM(reserved_delta) AS reserved
      FROM credit_ledger GROUP BY user_id) l ON l.user_id=w.user_id
    WHERE w.available_seconds<>COALESCE(g.available,0) OR w.reserved_seconds<>COALESCE(g.reserved,0)
       OR w.available_seconds<>COALESCE(l.available,0) OR w.reserved_seconds<>COALESCE(l.reserved,0)
    LIMIT 100`)],
  // One session consumes at most one second per second.
  ['abnormal_spend', 'warning', () => query(`SELECT user_id AS reference,user_id,
      SUM(-reserved_delta) FILTER (WHERE occurred_at > now()-interval '1 hour')::int AS last_hour,
      SUM(-reserved_delta)::int AS last_day FROM credit_ledger
    WHERE kind='consume' AND occurred_at > now()-interval '24 hours' GROUP BY user_id
    HAVING SUM(-reserved_delta) FILTER (WHERE occurred_at > now()-interval '1 hour') > 3900
        OR SUM(-reserved_delta) > $1 LIMIT 100`, [dailyLimit()])],
];

async function scan() {
  const results = await Promise.all(checks.map(([, , run]) => run()));
  return checks.flatMap(([kind, severity], i) => results[i].rows.map(({ reference, user_id: userId = null, ...details }) => ({
    key: kind + ':' + reference, kind,
    // Events that keep failing are repeated confirmation failures.
    severity: kind === 'failed_webhook' && details.attempts >= 3 ? 'critical' : severity,
    userId, reference: String(reference), details,
  })));
}

// Safe provider re-checks that mirror webhook delivery. Pending orders are
// checked on a widening interval so abandoned checkouts cost few API calls.
async function recheck({ limit = 10 } = {}) {
  const outcome = { orders: 0, refunds: 0, errors: 0 };
  if (!gateway.isRazorpayConfigured()) return outcome;
  const { rows: orders } = await query(`SELECT id,razorpay_order_id FROM payments
    WHERE status='pending' AND provider_mode=$1 AND razorpay_order_id IS NOT NULL
      AND created_at BETWEEN now()-interval '48 hours' AND now()-interval '10 minutes'
      AND (checked_at IS NULL OR checked_at < now()-GREATEST(interval '10 minutes',(now()-created_at)/3))
    ORDER BY created_at LIMIT $2`, [mode, limit]);
  for (const order of orders) {
    await query('UPDATE payments SET checked_at=now() WHERE id=$1', [order.id]);
    try { await billing.reconcile(order.razorpay_order_id); outcome.orders++; }
    catch { outcome.errors++; }
  }
  const { rows: open } = await query(`SELECT id FROM refunds WHERE kind='refund' AND status IN ('pending','processing')
    AND updated_at < now()-interval '10 minutes' ORDER BY updated_at LIMIT $1`, [limit]);
  for (const refund of open) {
    try { await refunds.sync(refund.id); outcome.refunds++; }
    catch {
      outcome.errors++;
      await query(`UPDATE refunds SET updated_at=now() WHERE id=$1 AND status IN ('pending','processing')`, [refund.id]);
    }
  }
  return outcome;
}

// Records open issues and returns the ones that opened or reopened in this sweep.
// The advisory lock keeps two instances from notifying twice.
async function persist(findings) {
  return transaction(async db => {
    const { rows: [{ locked }] } = await db.query(
      "SELECT pg_try_advisory_xact_lock(hashtext('opencluely:ops-sweep')) AS locked");
    if (!locked) return null;
    const { rows: open } = await db.query('SELECT key FROM ops_alerts WHERE resolved_at IS NULL');
    const known = new Set(open.map(r => r.key));
    for (const f of findings) {
      await db.query(`INSERT INTO ops_alerts(key,kind,severity,user_id,reference,details)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (key) DO UPDATE SET last_seen_at=now(),
          severity=EXCLUDED.severity,details=EXCLUDED.details,
          occurrences=ops_alerts.occurrences + (ops_alerts.resolved_at IS NOT NULL)::int,
          opened_at=CASE WHEN ops_alerts.resolved_at IS NULL THEN ops_alerts.opened_at ELSE now() END,
          resolved_at=NULL`, [f.key, f.kind, f.severity, f.userId, f.reference, f.details]);
    }
    const { rows: resolved } = await db.query(`UPDATE ops_alerts SET resolved_at=now()
      WHERE resolved_at IS NULL AND NOT (key = ANY($1)) RETURNING key`, [findings.map(f => f.key)]);
    return { opened: findings.filter(f => !known.has(f.key)), resolved: resolved.map(r => r.key) };
  });
}

async function notify(opened) {
  if (!opened.length) return false;
  const lines = opened.map(f => `${f.severity.toUpperCase()} ${f.kind} ${f.reference}`);
  for (const line of lines) console.warn('[alert]', line);
  const url = process.env.OPS_ALERT_WEBHOOK_URL;
  if (!url) return false;
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: `OpenCluely ${mode}: ${opened.length} new issue(s)\n` + lines.join('\n') }),
      signal: AbortSignal.timeout(5000) });
    return res.ok;
  } catch (err) {
    console.warn('[alert] Delivery failed', err.name);
    return false;
  }
}

async function sweep() {
  const rechecked = await recheck();
  const findings = await scan();
  const changes = await persist(findings);
  const delivered = changes ? await notify(changes.opened) : false;
  return { rechecked, findings: findings.length, opened: changes?.opened.length ?? 0,
    resolved: changes?.resolved.length ?? 0, delivered };
}

async function overview() {
  const findings = await scan();
  const { rows } = await query(`SELECT key,opened_at,occurrences FROM ops_alerts
    WHERE key = ANY($1) AND resolved_at IS NULL`, [findings.map(f => f.key)]);
  const since = new Map(rows.map(r => [r.key, r]));
  const { rows: [last] } = await query('SELECT max(last_seen_at) AS at FROM ops_alerts');
  return { checkedAt: new Date(), lastSweepAt: last.at,
    findings: findings.map(f => ({ ...f, openedAt: since.get(f.key)?.opened_at ?? null,
      occurrences: since.get(f.key)?.occurrences ?? 0 })) };
}

async function audited(actor, body, work) {
  const reason = reasonOf(body?.reason), key = requestKey(body?.requestKey);
  const db = await getPool().connect();
  try {
    const earlier = await prior(db, actor, key);
    if (earlier) return { replayed: true, ...earlier };
  } finally { db.release(); }
  return work({ reason, key });
}

// A paid order without its grant receives the grant the purchase would have
// created. A pending order is re-checked with the provider instead.
function recoverPayment(actor, paymentId, body) {
  if (!uuid.test(paymentId || '')) fail('PAYMENT_NOT_FOUND', 404);
  return audited(actor, body, async ({ reason, key }) => {
    const { rows: [payment] } = await query('SELECT * FROM payments WHERE id=$1 AND provider_mode=$2', [paymentId, mode]);
    if (!payment) fail('PAYMENT_NOT_FOUND', 404);
    if (payment.user_id === actor.id) fail('SELF_ACTION', 403);
    if (payment.status === 'pending') {
      if (!payment.razorpay_order_id) fail('NOTHING_TO_RECOVER', 409);
      const row = await billing.reconcile(payment.razorpay_order_id);
      await transaction(db => record(db, actor, { action: 'payment.recheck', reason, key, target: payment.user_id,
        reference: payment.id, outcome: row.status, details: { order: payment.razorpay_order_id } }));
      return { paymentId: payment.id, status: row.status };
    }
    if (payment.status !== 'paid') fail('NOTHING_TO_RECOVER', 409);
    return transaction(async db => {
      const { rows: [locked] } = await db.query('SELECT * FROM payments WHERE id=$1 FOR UPDATE', [payment.id]);
      const { rowCount } = await db.query(`SELECT 1 FROM credit_grants WHERE source_type='purchase' AND source_id=$1`,
        [locked.id]);
      if (rowCount || locked.status !== 'paid') fail('NOTHING_TO_RECOVER', 409);
      const { rows: [{ now }] } = await db.query('SELECT clock_timestamp() AS now');
      const expiresAt = locked.validity_days == null ? null
        : new Date(locked.paid_at.getTime() + locked.validity_days * 86400000);
      if (expiresAt && expiresAt <= now) fail('PURCHASE_EXPIRED', 409);
      const granted = await credits.apply(locked.user_id, { kind: 'grant', operationId: 'order:' + locked.id,
        sourceType: 'purchase', sourceId: locked.id, planId: locked.plan_id, seconds: locked.grant_seconds, expiresAt }, db);
      await record(db, actor, { action: 'payment.grant_recovered', reason, key, target: locked.user_id,
        reference: locked.id, outcome: 'granted',
        details: { grantId: granted.grantIds[0], seconds: locked.grant_seconds, expiresAt } });
      return { paymentId: locked.id, status: locked.status, grantId: granted.grantIds[0], seconds: locked.grant_seconds };
    });
  });
}

// Refunds the full amount of a second capture. The receipt lookup prevents a
// second provider refund if the response was lost.
function refundDuplicate(actor, capture, body) {
  if (!/^pay_[a-z0-9]+$/i.test(capture || '')) fail('CAPTURE_NOT_FOUND', 404);
  return audited(actor, body, async ({ reason, key }) => {
    const { rows: [row] } = await query(`SELECT a.razorpay_payment_id,a.refunded_at,p.id AS payment_id,p.user_id,
      p.razorpay_order_id,p.razorpay_payment_id AS fulfilled_by FROM payment_attempts a
      JOIN payments p ON p.id=a.payment_id WHERE a.razorpay_payment_id=$1 AND a.status='captured'
        AND p.provider_mode=$2`, [capture, mode]);
    if (!row || row.fulfilled_by === capture) fail('CAPTURE_NOT_FOUND', 404);
    if (row.user_id === actor.id) fail('SELF_ACTION', 403);
    if (row.refunded_at) fail('NOTHING_TO_RECOVER', 409);
    const client = gateway.getRazorpayClient();
    const remote = await client.payments.fetch(capture);
    if (remote.id !== capture || remote.order_id !== row.razorpay_order_id ||
        !['captured', 'refunded'].includes(remote.status)) fail('PAYMENT_MISMATCH', 409);
    const existing = await client.payments.fetchMultipleRefund(capture, { count: 100 });
    let refund = existing.items?.find(r => r.status !== 'failed' &&
      (r.notes?.duplicate_of === row.payment_id || remote.status === 'refunded'));
    refund ||= await client.payments.refund(capture, { amount: remote.amount - (remote.amount_refunded || 0),
      speed: 'normal', notes: { duplicate_of: row.payment_id } });
    return transaction(async db => {
      await db.query(`UPDATE payment_attempts SET refunded_at=COALESCE(refunded_at,now()),updated_at=now()
        WHERE razorpay_payment_id=$1`, [capture]);
      await record(db, actor, { action: 'payment.duplicate_refund', reason, key, target: row.user_id,
        reference: refund.id, outcome: refund.status,
        details: { paymentId: row.payment_id, capture, amountPaise: refund.amount } });
      return { capture, refund: refund.id, status: refund.status, amountPaise: refund.amount };
    });
  });
}

// Times out a session past its authorization, then releases holds that no
// session or refund owns. The wallet lock keeps the owner check consistent.
function releaseHolds(actor, userId, body) {
  if (!uuid.test(userId || '')) fail('ACCOUNT_NOT_FOUND', 404);
  if (userId === actor.id) fail('SELF_ACTION', 403);
  return audited(actor, body, async ({ reason, key }) => {
    const { rowCount } = await query('SELECT 1 FROM credit_wallets WHERE user_id=$1', [userId]);
    if (!rowCount) fail('ACCOUNT_NOT_FOUND', 404);
    const session = await usage.run(userId, 'cleanup');
    return transaction(async db => {
      await db.query('SELECT 1 FROM credit_wallets WHERE user_id=$1 FOR UPDATE', [userId]);
      const { rows: holds } = await db.query(ORPHAN_HOLDS, [userId]);
      const released = [];
      for (const h of holds) {
        released.push({ reservation: h.reservation,
          seconds: await credits.settleHold(userId, { reservationId: h.reservation }, db) });
      }
      const seconds = released.reduce((n, r) => n + r.seconds, 0);
      await record(db, actor, { action: 'credits.release_holds', reason, key, target: userId,
        reference: null, outcome: released.length ? 'released' : 'nothing_held',
        details: { released, seconds, session: session.session && { id: session.session.id, status: session.session.status } } });
      return { released, seconds, session: session.session };
    });
  });
}

module.exports = { scan, recheck, sweep, overview, recoverPayment, refundDuplicate, releaseHolds };
