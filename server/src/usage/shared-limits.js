'use strict';
const { createHash, randomUUID } = require('node:crypto');
const db = require('../db');
const local = require('./limits');

const budgets = { managed: 30, speech: 12, pollPeer: 1200, renewPeer: 180, poll: 90, renew: 15, handoff: 20, exchange: 20 };
const ttl = () => Math.max(240000, 2 * Number(process.env.AI_TIMEOUT_MS || 90000) + 60000);

async function claim(scope, subject, store = db) {
  if (!Object.hasOwn(budgets, scope)) throw Error('Unknown request scope');
  const bucket = scope + ':' + createHash('sha256').update(String(subject)).digest('hex');
  const slot = scope === 'managed' ? randomUUID() : null;
  const { rows: [row] } = await store.query('SELECT public.claim_request($1,$2,$3,$4) AS accepted',
    [bucket, budgets[scope], slot, ttl()]);
  if (!row.accepted) throw Object.assign(Error('Request limit reached. Please retry shortly.'),
    { code: 'RATE_LIMITED', status: 429, expose: true });
  if (!slot) return;
  return async () => {
    try { await store.query('UPDATE request_limits SET active=active-$2::text WHERE bucket=$1', [bucket, slot]); }
    catch { console.warn('[limits] slot will expire automatically'); }
  };
}

async function reserveManaged(userId) {
  const release = local.acquire(userId);
  try {
    const shared = await claim('managed', userId);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      release();
      return shared();
    };
  } catch (err) { release(); throw err; }
}

function throttle(scope, identify) {
  return async (req, res, next) => {
    try {
      // Bound new per-state and per-token buckets even when credentials vary each attempt.
      if (scope === 'poll' || scope === 'renew') await claim(scope + 'Peer', req.socket.remoteAddress || 'unknown');
      await claim(scope, identify(req));
    }
    catch (err) {
      if (err.code === 'RATE_LIMITED') return res.set('Retry-After','60').status(429).json({error:'RATE_LIMITED'});
      return res.status(503).json({error:'LIMIT_CHECK_UNAVAILABLE'});
    }
    next();
  };
}

async function cleanup() {
  await db.query(`DELETE FROM request_limits WHERE touched_at < now() - ($1::bigint * interval '1 millisecond')`, [ttl() + 60000]);
  await db.query("DELETE FROM auth_handoffs WHERE expires_at < now() - interval '5 minutes'");
  await db.query('DELETE FROM desktop_logins WHERE expires_at <= now()');
}

module.exports = { claim, reserveManaged, throttle, cleanup };
