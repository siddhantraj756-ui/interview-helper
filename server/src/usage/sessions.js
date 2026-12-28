'use strict';

const { query } = require('../db');
const { createCreditService } = require('../credits/service');
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const serverClock = async db => (await db.query('SELECT clock_timestamp() AS now')).rows[0].now;

function reject(code, status = 409) {
  throw Object.assign(new Error(code), { code, status, expose: true });
}

function createUsageService({ clock = serverClock } = {}) {
  const credits = createCreditService({ clock });

  async function run(userId, action, { deviceId, id, revision, within } = {}) {
    const read = action === 'current' || action === 'cleanup';
    const terminate = action === 'terminate';
    if (!read && !terminate && (typeof id !== 'string' || typeof deviceId !== 'string' || !uuid.test(id) || !uuid.test(deviceId) ||
        (action !== 'start' && (!Number.isSafeInteger(revision) || revision < 0)))) {
      reject('INVALID_SESSION_REQUEST', 400);
    }
    let revoked, timedOut = null;
    const result = await credits.withSessionWallet(userId, async (db, now, apply, expireDue) => {
      const one = async (sql, params) => (await db.query(sql, params)).rows[0];
      let s = await one('SELECT * FROM usage_sessions WHERE user_id=$1 AND ended_at IS NULL FOR UPDATE', [userId]);

      async function result(row = s) {
        await expireDue();
        const wallet = await one('SELECT available_seconds FROM credit_wallets WHERE user_id=$1', [userId]);
        return {
          serverTime: now, availableSeconds: wallet.available_seconds,
          session: row ? {
            id: row.id, status: row.status, revision: row.revision, owned: row.device_id === deviceId,
            consumedSeconds: row.consumed_seconds, reservedSeconds: row.held_seconds,
            confirmedAt: row.confirmed_at, authorizedUntil: row.authorized_until,
          } : null,
        };
      }

      async function save(state, held = 0, until = null) {
        if (state !== 'active') revoked = s.id;
        const reservation = held ? 'session:' + s.id + ':' + (s.revision + 1) : null;
        if (held) await apply({ kind: 'reserve', operationId: reservation, seconds: held });
        s = await one(`UPDATE usage_sessions SET status=$2,revision=revision+1,device_id=$3,
          confirmed_at=$4,authorized_until=$5,consumed_seconds=$6,remainder_ms=$7,
          reservation_id=$8,held_seconds=$9,ended_at=$10 WHERE id=$1 RETURNING *`,
        [s.id, state, s.device_id, now, until, s.consumed_seconds, s.remainder_ms, reservation, held,
          ['active','paused'].includes(state) ? null : now]);
      }

      async function settle(confirmed) {
        // An intervening balance check may already have expired this hold.
        const { left } = await one(`SELECT COALESCE(sum(l.reserved_delta),0)::int AS left
          FROM credit_ledger l JOIN credit_grants g ON g.id=l.grant_id
          WHERE l.user_id=$1 AND l.operation_id=$2 AND l.kind='reserve' AND g.reserved_seconds>0`,
        [userId, s.reservation_id]);
        const elapsed = Math.max(0, Math.min(+now, +s.authorized_until) - s.confirmed_at);
        const millis = s.remainder_ms + (confirmed ? elapsed : 0);
        const used = Math.min(left, Math.floor(millis / 1000));
        s.remainder_ms = millis % 1000;
        s.consumed_seconds += used;
        for (const [kind, seconds] of [['consume', used], ['release', left - used]]) {
          if (seconds) await apply({ kind, seconds, reservationId: s.reservation_id,
            operationId: s.reservation_id + ':' + kind });
        }
      }

      async function renew(starting) {
        await expireDue();
        const grant = await one(`SELECT available_seconds,expires_at FROM credit_grants
          WHERE user_id=$1 AND available_seconds>0
          ORDER BY expires_at NULLS LAST,granted_at,issued_order LIMIT 1`, [userId]);
        if (!grant) {
          if (starting) reject('CREDITS_INSUFFICIENT');
          return save('exhausted');
        }
        // Bound each reservation to one grant so an expiry cannot debit a later top-up.
        const lifetime = grant.expires_at ? grant.expires_at - now : Infinity;
        const held = Math.min(30, grant.available_seconds, Math.ceil((lifetime + s.remainder_ms) / 1000));
        await save('active', held, new Date(+now + Math.min(lifetime, held * 1000 - s.remainder_ms)));
      }

      const owner = s && s.device_id === deviceId;
      const matching = owner && s.id === id && s.revision === revision;
      if (s?.status === 'active') {
        const late = now - s.authorized_until;
        // No authorization beyond the deadline. A final short interval can
        // arrive just after its cutoff. Never charge for transport latency.
        const short = s.authorized_until - s.confirmed_at < 30000;
        const boundary = matching && ['heartbeat','pause','end'].includes(action) &&
          late >= 0 && late <= 2000 && (short || late === 0);
        if (now < s.confirmed_at || (late >= 0 && !boundary)) {
          await settle(false);
          await save('timed_out');
          if (action !== 'start' && !terminate) return result();
          timedOut = s.id;
          s = null;
        }
      }
      if (read) return result();
      // Operator stop: charge only confirmed time inside the authorization.
      if (terminate) {
        const before = s ? { id: s.id, status: s.status } : timedOut && { id: timedOut, status: 'timed_out' };
        if (s) {
          if (s.status === 'active') await settle(true);
          await save('ended');
        }
        const outcome = await result();
        await within?.(db, before, outcome);
        return outcome;
      }
      if (action === 'start') {
        const old = await one('SELECT * FROM usage_sessions WHERE id=$1 AND user_id=$2', [id, userId]);
        if (old) return result(old);
        if (s) reject('SESSION_ALREADY_OPEN');
        s = await one(`INSERT INTO usage_sessions(id,user_id,device_id,status,started_at,confirmed_at)
          VALUES ($1,$2,$3,'paused',$4,$4) ON CONFLICT DO NOTHING RETURNING *`, [id,userId,deviceId,now]);
        if (!s) reject('SESSION_ALREADY_OPEN');
        await renew(true);
        return result();
      }
      if (!s || s.id !== id) {
        const old = await one('SELECT * FROM usage_sessions WHERE id=$1 AND user_id=$2', [id, userId]);
        if (!old) reject('SESSION_NOT_FOUND', 404);
        return result(old);
      }
      if (!owner && !(s.status === 'paused' && action === 'resume')) reject('OTHER_DEVICE');
      // A lost response, delayed heartbeat or duplicate click cannot settle a second interval.
      if (revision < s.revision) return result();
      if (revision !== s.revision) reject('INVALID_REVISION');
      if (now < s.confirmed_at) reject('CLOCK_ROLLBACK');
      if (action === 'resume' && s.status === 'paused') {
        s.device_id = deviceId;
        await renew(false);
      } else if (action === 'end' && s.status === 'paused') {
        await save('ended');
      } else if (s.status === 'active' && ['heartbeat','pause','end'].includes(action)) {
        await settle(true);
        if (action === 'heartbeat') await renew(false);
        else await save(action === 'pause' ? 'paused' : 'ended');
      } else reject('INVALID_TRANSITION');
      return result();
    });
    if (revoked) require('./access').revoke(revoked);
    return result;
  }

  async function cleanup() {
    const cutoff = new Date((await clock({ query })).getTime() - 2000);
    const { rows } = await query(`SELECT user_id FROM usage_sessions WHERE status='active'
      AND authorized_until<=$1 ORDER BY authorized_until LIMIT 100`, [cutoff]);
    for (const row of rows) await run(row.user_id, 'cleanup');
  }
  return { run, cleanup };
}

module.exports = { createUsageService };
