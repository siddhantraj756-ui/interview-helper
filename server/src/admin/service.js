'use strict';

const { getPool, query } = require('../db');
const { hasFreeAccess } = require('../config/access');
const { createCreditService } = require('../credits/service');
const { createUsageService } = require('../usage/sessions');
const { fail, reasonOf, requestKey, prior, record } = require('./audit');
const credits = createCreditService();
const usage = createUsageService();
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const MAX_COMPENSATION = 43200;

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

// Each change validates its reason and key, refuses the operator's own account
// and returns the recorded outcome when the same key is sent again.
async function change(actor, userId, body, work) {
  const reason = reasonOf(body?.reason), key = requestKey(body?.requestKey);
  if (!uuid.test(userId || '')) fail('ACCOUNT_NOT_FOUND', 404);
  if (userId === actor.id) fail('SELF_ACTION', 403);
  const db = await getPool().connect();
  try {
    const earlier = await prior(db, actor, key);
    if (earlier) return { replayed: true, ...earlier };
  } finally { db.release(); }
  const { rowCount } = await query('SELECT 1 FROM users WHERE id=$1', [userId]);
  if (!rowCount) fail('ACCOUNT_NOT_FOUND', 404);
  return work({ reason, key });
}

function likePrefix(text) {
  return text.toLowerCase().replace(/[\\%_]/g, c => '\\' + c) + '%';
}

async function search(raw) {
  const q = typeof raw === 'string' ? raw.trim() : '';
  if (q.length < 3 || q.length > 200) fail('SEARCH_TOO_SHORT');
  const { rows } = await query(`SELECT DISTINCT u.id,u.email,u.status,u.created_at FROM users u
    LEFT JOIN payments p ON p.user_id=u.id
    WHERE ($1::uuid IS NOT NULL AND (u.id=$1::uuid OR p.id=$1::uuid))
       OR p.razorpay_order_id=$2 OR p.razorpay_payment_id=$2
       OR ($3::text IS NOT NULL AND lower(u.email) LIKE $3)
    ORDER BY u.created_at DESC LIMIT 20`,
  [uuid.test(q) ? q : null, q, q.includes('@') || !/^(order|pay)_/.test(q) ? likePrefix(q) : null]);
  return rows;
}

async function account(userId) {
  if (!uuid.test(userId || '')) fail('ACCOUNT_NOT_FOUND', 404);
  const { rows: [user] } = await query(`SELECT id,email,status,created_at FROM users WHERE id=$1`, [userId]);
  if (!user) fail('ACCOUNT_NOT_FOUND', 404);
  const one = [userId];
  const [roles, wallet, grants, payments, refunds, sessions, audit] = await Promise.all([
    query('SELECT role FROM admin_roles WHERE user_id=$1 ORDER BY role', one),
    query('SELECT available_seconds,reserved_seconds,revision FROM credit_wallets WHERE user_id=$1', one),
    query(`SELECT id,source_type,source_id,original_seconds,available_seconds,reserved_seconds,granted_at,expires_at
      FROM credit_grants WHERE user_id=$1 ORDER BY granted_at DESC LIMIT 50`, one),
    query(`SELECT p.id,p.plan_name,p.amount_paise,p.refunded_paise,p.currency,p.grant_seconds,p.status,
      p.razorpay_order_id,p.razorpay_payment_id,p.created_at,p.paid_at,
      (SELECT json_agg(json_build_object('id',a.razorpay_payment_id,'status',a.status) ORDER BY a.updated_at)
        FROM payment_attempts a WHERE a.payment_id=p.id) AS attempts
      FROM payments p WHERE user_id=$1 AND provider_mode IS NOT NULL ORDER BY created_at DESC LIMIT 50`, one),
    query(`SELECT id,kind,payment_id,provider_ref,amount_paise,seconds,held_seconds,reversed_seconds,status,
      requested_by,approved_by,reason,failure_code,created_at,settled_at
      FROM refunds WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50`, one),
    query(`SELECT id,status,started_at,ended_at,consumed_seconds,held_seconds,authorized_until
      FROM usage_sessions WHERE user_id=$1 ORDER BY started_at DESC LIMIT 20`, one),
    query(`SELECT id,occurred_at,actor_label,action,reason,reference,outcome,details
      FROM admin_audit_logs WHERE target_user_id=$1 ORDER BY id DESC LIMIT 50`, one),
  ]);
  return {
    user: { ...user, complimentary: hasFreeAccess(user.email), roles: roles.rows.map(r => r.role) },
    wallet: wallet.rows[0] || null, grants: grants.rows, payments: payments.rows, refunds: refunds.rows,
    sessions: sessions.rows, openSession: sessions.rows.find(s => !s.ended_at) || null, audit: audit.rows,
  };
}

function terminate(actor, userId, body) {
  return change(actor, userId, body, async ({ reason, key }) => {
    const outcome = await usage.run(userId, 'terminate', {
      within: (db, before) => record(db, actor, { action: 'session.terminate', reason, key, target: userId,
        reference: before?.id ?? null, outcome: before ? 'ended' : 'no_open_session',
        details: { previousStatus: before?.status ?? null } }),
    });
    return { session: outcome.session, availableSeconds: outcome.availableSeconds };
  });
}

// Suspension ends any open session in the same transaction as the status change.
function setStatus(actor, userId, body) {
  const status = body?.status;
  if (!['active', 'suspended'].includes(status)) fail('INVALID_STATUS');
  return change(actor, userId, body, async ({ reason, key }) => {
    let previous;
    const update = async (db, before = null) => {
      previous = (await db.query('SELECT status FROM users WHERE id=$1 FOR UPDATE', [userId])).rows[0].status;
      if (previous === 'deleted') fail('ACCOUNT_DELETED', 409);
      await db.query('UPDATE users SET status=$2,updated_at=now() WHERE id=$1', [userId, status]);
      await record(db, actor, { action: status === 'suspended' ? 'account.suspend' : 'account.restore',
        reason, key, target: userId, reference: before?.id ?? null, outcome: status,
        details: { previousStatus: previous, endedSession: before?.id ?? null } });
    };
    if (status === 'active') {
      await transaction(db => update(db));
      return { status, previousStatus: previous, session: null };
    }
    const outcome = await usage.run(userId, 'terminate', { within: update });
    return { status, previousStatus: previous, session: outcome.session };
  });
}

function compensate(actor, userId, body) {
  const seconds = body?.seconds, days = body?.validityDays ?? null;
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > MAX_COMPENSATION) fail('INVALID_SECONDS');
  if (days !== null && (!Number.isSafeInteger(days) || days < 1 || days > 365)) fail('INVALID_VALIDITY');
  return change(actor, userId, body, ({ reason, key }) => transaction(async db => {
    const { rows: [{ now }] } = await db.query('SELECT clock_timestamp() AS now');
    const sourceId = 'admin:' + key;
    const result = await credits.apply(userId, { kind: 'grant', operationId: sourceId, sourceType: 'support',
      sourceId, seconds, expiresAt: days ? new Date(+now + days * 86400000).toISOString() : null }, db);
    await record(db, actor, { action: 'credits.compensate', reason, key, target: userId,
      reference: result.grantIds[0], outcome: 'granted', details: { seconds, validityDays: days } });
    return { grantId: result.grantIds[0], seconds };
  }));
}

function correct(actor, userId, body) {
  const seconds = body?.seconds, grantId = body?.grantId;
  if (!Number.isSafeInteger(seconds) || seconds < 1) fail('INVALID_SECONDS');
  if (!uuid.test(grantId || '')) fail('GRANT_NOT_FOUND', 404);
  return change(actor, userId, body, ({ reason, key }) => transaction(async db => {
    const { rows: [grant] } = await db.query(`SELECT source_type FROM credit_grants WHERE id=$1 AND user_id=$2`,
      [grantId, userId]);
    if (!grant) fail('GRANT_NOT_FOUND', 404);
    // Paid time leaves only through the refund flow so revenue stays traceable.
    if (grant.source_type === 'purchase') fail('USE_REFUND_FOR_PURCHASE', 409);
    await credits.apply(userId, { kind: 'reverse', operationId: 'admin:' + key, grantId, seconds }, db)
      .catch(err => { if (err.code === 'CREDITS_INSUFFICIENT') fail('GRANT_BALANCE_TOO_LOW', 409); throw err; });
    await record(db, actor, { action: 'credits.correct', reason, key, target: userId, reference: grantId,
      outcome: 'reversed', details: { seconds, sourceType: grant.source_type } });
    return { grantId, seconds };
  }));
}

async function plans() {
  const { rows } = await query(`SELECT p.id,p.code,p.revision,p.name,p.price_paise,p.currency,p.seconds,
    p.bonus_seconds,p.validity_days,p.enabled,p.created_at,
    (SELECT count(*)::int FROM payments WHERE plan_id=p.id) AS orders
    FROM plans p ORDER BY p.code,p.revision DESC`);
  return rows;
}

function planTerms(body) {
  const { code, name, pricePaise, seconds, bonusSeconds = 0, validityDays = null } = body || {};
  if (typeof code !== 'string' || !/^[a-z0-9_-]{2,40}$/.test(code)) fail('INVALID_PLAN_CODE');
  if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 80) fail('INVALID_PLAN_NAME');
  if (!Number.isSafeInteger(pricePaise) || pricePaise < 100 || pricePaise > 10000000) fail('INVALID_PRICE');
  if (!Number.isSafeInteger(seconds) || seconds < 60 || seconds > 360000) fail('INVALID_SECONDS');
  if (!Number.isSafeInteger(bonusSeconds) || bonusSeconds < 0 || bonusSeconds > seconds) fail('INVALID_BONUS');
  if (validityDays !== null && (!Number.isSafeInteger(validityDays) || validityDays < 1 || validityDays > 3650)) {
    fail('INVALID_VALIDITY');
  }
  return { code, name: name.trim(), pricePaise, seconds, bonusSeconds, validityDays };
}

// A revision is a new disabled row. Orders keep the terms they were sold under.
async function revisePlan(actor, body) {
  const terms = planTerms(body), reason = reasonOf(body?.reason), key = requestKey(body?.requestKey);
  return transaction(async db => {
    const earlier = await prior(db, actor, key);
    if (earlier) return { replayed: true, ...earlier };
    await db.query("SELECT pg_advisory_xact_lock(hashtext('opencluely:plan:' || $1))", [terms.code]);
    const { rows: [plan] } = await db.query(`INSERT INTO plans
      (code,revision,name,price_paise,seconds,bonus_seconds,validity_days,enabled)
      SELECT $1,COALESCE(MAX(revision),0)+1,$2,$3,$4,$5,$6,false FROM plans WHERE code=$1 RETURNING *`,
    [terms.code, terms.name, terms.pricePaise, terms.seconds, terms.bonusSeconds, terms.validityDays]);
    await record(db, actor, { action: 'plan.revise', reason, key, reference: plan.id, outcome: 'created_disabled',
      details: { ...terms, revision: plan.revision } });
    return plan;
  });
}

// Enabling a revision retires the other revisions of the same code.
async function setPlanAvailability(actor, planId, body) {
  const enabled = body?.enabled, reason = reasonOf(body?.reason), key = requestKey(body?.requestKey);
  if (typeof enabled !== 'boolean') fail('INVALID_AVAILABILITY');
  if (!uuid.test(planId || '')) fail('PLAN_NOT_FOUND', 404);
  return transaction(async db => {
    const earlier = await prior(db, actor, key);
    if (earlier) return { replayed: true, ...earlier };
    const { rows: [plan] } = await db.query('SELECT * FROM plans WHERE id=$1 FOR UPDATE', [planId]);
    if (!plan) fail('PLAN_NOT_FOUND', 404);
    const retired = enabled ? (await db.query(`UPDATE plans SET enabled=false
      WHERE code=$1 AND id<>$2 AND enabled RETURNING id,revision`, [plan.code, plan.id])).rows : [];
    await db.query('UPDATE plans SET enabled=$2 WHERE id=$1', [plan.id, enabled]);
    await record(db, actor, { action: enabled ? 'plan.enable' : 'plan.disable', reason, key, reference: plan.id,
      outcome: enabled ? 'enabled' : 'disabled',
      details: { code: plan.code, revision: plan.revision, wasEnabled: plan.enabled, retired } });
    return { ...plan, enabled, retired };
  });
}

async function auditLog({ action, target, before } = {}) {
  if (target && !uuid.test(target)) fail('ACCOUNT_NOT_FOUND', 404);
  if (before && !/^[1-9][0-9]{0,18}$/.test(before)) fail('INVALID_CURSOR');
  const { rows } = await query(`SELECT id,occurred_at,actor_label,action,reason,target_user_id,reference,outcome,details
    FROM admin_audit_logs WHERE ($1::text IS NULL OR action LIKE $1 || '%')
    AND ($2::uuid IS NULL OR target_user_id=$2) AND ($3::bigint IS NULL OR id<$3)
    ORDER BY id DESC LIMIT 51`, [typeof action === 'string' && /^[a-z.]{1,40}$/.test(action) ? action : null,
    target || null, before || null]);
  return { entries: rows.slice(0, 50), next: rows.length > 50 ? rows[49].id : null };
}

// Revenue counts captured payments in the deployment mode. Support, trial and promotion time
// is reported as complimentary seconds and never as paid revenue.
async function report({ from, to } = {}) {
  const environment = require('../usage/meter').environment();
  const mode = 'razorpay_' + environment;
  const start = from ? new Date(from) : new Date(Date.now() - 30 * 86400000);
  const end = to ? new Date(to) : new Date();
  if (!Number.isFinite(+start) || !Number.isFinite(+end) || start >= end) fail('INVALID_RANGE');
  const range = [start, end];
  const [sales, refunds, grants, used] = await Promise.all([
    query(`SELECT count(*)::int AS orders,count(DISTINCT user_id)::int AS buyers,COALESCE(SUM(amount_paise),0)::bigint AS paise,
      COALESCE(SUM(grant_seconds),0)::bigint AS seconds FROM payments
      WHERE provider_mode=$3 AND paid_at>=$1 AND paid_at<$2`, [...range, mode]),
    query(`SELECT kind,count(*)::int AS count,COALESCE(SUM(amount_paise),0)::bigint AS paise,
      COALESCE(SUM(reversed_seconds),0)::bigint AS reversed,COALESCE(SUM(seconds-reversed_seconds),0)::bigint AS unrecovered
      FROM refunds WHERE status='processed' AND settled_at>=$1 AND settled_at<$2
        AND payment_id IN (SELECT id FROM payments WHERE provider_mode=$3) GROUP BY kind`, [...range, mode]),
    query(`SELECT source_type,COALESCE(SUM(original_seconds),0)::bigint AS seconds FROM credit_grants
      WHERE granted_at>=$1 AND granted_at<$2 GROUP BY source_type`, range),
    query(`SELECT COALESCE(SUM(-reserved_delta),0)::bigint AS seconds FROM credit_ledger
      WHERE kind='consume' AND occurred_at>=$1 AND occurred_at<$2`, range),
  ]);
  const refunded = refunds.rows.reduce((n, r) => n + Number(r.paise), 0);
  const grantSeconds = Object.fromEntries(grants.rows.map(r => [r.source_type, Number(r.seconds)]));
  const netPaise = Number(sales.rows[0].paise) - refunded;
  const analytics = await require('./analytics').analytics(start, end, environment, netPaise);
  return {
    from: start, to: end, mode, analytics, payingUsers: sales.rows[0].buyers,
    paidOrders: sales.rows[0].orders, grossPaise: Number(sales.rows[0].paise), refundedPaise: refunded,
    netPaise,
    refunds: refunds.rows.map(r => ({ kind: r.kind, count: r.count, paise: Number(r.paise),
      reversedSeconds: Number(r.reversed), unrecoveredSeconds: Number(r.unrecovered) })),
    purchasedSeconds: grantSeconds.purchase || 0,
    complimentarySeconds: (grantSeconds.support || 0) + (grantSeconds.trial || 0) + (grantSeconds.promotion || 0),
    consumedSeconds: Number(used.rows[0].seconds),
  };
}

module.exports = { search, account, terminate, setStatus, compensate, correct, plans, revisePlan,
  setPlanAvailability, auditLog, report };
