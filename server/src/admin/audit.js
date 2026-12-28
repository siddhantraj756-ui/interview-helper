'use strict';

function fail(code, status = 400) {
  throw Object.assign(new Error(code), { code, status, expose: true });
}

function reasonOf(value) {
  const reason = typeof value === 'string' ? value.trim() : '';
  if (reason.length < 5 || reason.length > 500) fail('REASON_REQUIRED');
  return reason;
}

function requestKey(value) {
  if (typeof value !== 'string' || !/^[\w-]{8,128}$/.test(value)) fail('REQUEST_KEY_REQUIRED');
  return value;
}

// A repeated request key returns the original outcome instead of acting twice.
async function prior(db, actor, key) {
  const { rows: [row] } = await db.query(`SELECT action,target_user_id,reference,outcome,details
    FROM admin_audit_logs WHERE actor_label=$1 AND request_key=$2`, [actor.label, key]);
  return row || null;
}

async function record(db, actor, { action, reason, target = null, reference = null, outcome, details = {}, key = null }) {
  const { rows: [row] } = await db.query(`INSERT INTO admin_audit_logs
    (actor_id,actor_label,action,reason,target_user_id,reference,outcome,details,request_key)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,occurred_at`,
  [actor.id ?? null, actor.label, action, reason, target, reference, outcome, details, key]);
  return row;
}

module.exports = { fail, reasonOf, requestKey, prior, record };
