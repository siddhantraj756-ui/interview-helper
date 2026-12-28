'use strict';

const { getPool } = require('../db');

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

function identifier(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) fail('INVALID_IDENTIFIER');
}

function validate(op) {
  identifier(op.operationId);
  if (op.operationId.startsWith('expiry:')) fail('INVALID_IDENTIFIER');
  if (!Number.isSafeInteger(op.seconds) || op.seconds < 1 || op.seconds > 2147483647) {
    fail('INVALID_SECONDS');
  }
  switch (op.kind) {
    case 'grant':
      identifier(op.sourceId);
      if (!['trial', 'purchase', 'support', 'promotion'].includes(op.sourceType)) fail('INVALID_SOURCE');
      if (op.expiresAt != null && !Number.isFinite(Date.parse(op.expiresAt))) fail('INVALID_EXPIRY');
      break;
    case 'reserve': if (op.grantId != null) identifier(op.grantId); break;
    case 'release':
    case 'consume': identifier(op.reservationId); break;
    case 'reverse': identifier(op.grantId); break;
    default: fail('INVALID_OPERATION');
  }
}

function sameGrant(row, op) {
  return row.source_type === op.sourceType && row.source_id === op.sourceId &&
    row.original_seconds === op.seconds && row.plan_id === (op.planId ?? null) &&
    (row.expires_at?.getTime() ?? null) === (op.expiresAt == null ? null : Date.parse(op.expiresAt));
}

async function replay(client, userId, op) {
  const { rows } = await client.query(`SELECT l.kind,l.reservation_id,l.available_delta,l.reserved_delta,g.*
    FROM credit_ledger l JOIN credit_grants g ON g.id=l.grant_id
    WHERE l.user_id=$1 AND l.operation_id=$2 ORDER BY l.id`, [userId, op.operationId]);
  if (!rows.length) return null;
  const first = rows[0];
  const seconds = rows.reduce((sum, r) => sum + Math.abs(r.available_delta || r.reserved_delta), 0);
  if (first.kind !== op.kind || seconds !== op.seconds ||
      (op.kind === 'grant' && !sameGrant(first, op)) ||
      ((op.kind === 'reverse' || (op.kind === 'reserve' && op.grantId)) && first.id !== op.grantId) ||
      (first.reservation_id && first.reservation_id !== op.reservationId)) fail('OPERATION_CONFLICT');
  return { duplicate: true, grantIds: rows.map(r => r.id) };
}

async function entry(client, userId, now, op, grantId, available, reserved) {
  // One round trip per allocation. All three changes share the wallet transaction.
  const result = await client.query(`WITH changed AS (
    UPDATE credit_grants SET available_seconds=available_seconds+$6,
      reserved_seconds=reserved_seconds+$7 WHERE user_id=$1 AND id=$2 RETURNING id
  ), recorded AS (
    INSERT INTO credit_ledger
    (user_id,grant_id,operation_id,kind,reservation_id,available_delta,reserved_delta,occurred_at)
    SELECT $1,id,$3,$4,$5,$6,$7,$8 FROM changed RETURNING user_id
  )
  UPDATE credit_wallets SET available_seconds=available_seconds+$6,
    reserved_seconds=reserved_seconds+$7,revision=revision+1
    WHERE user_id IN (SELECT user_id FROM recorded)`,
  [userId, grantId, op.operationId, op.kind, op.reservationId ?? null, available, reserved, now]);
  if (result.rowCount !== 1) fail('WALLET_NOT_FOUND');
}

async function expire(client, userId, now) {
  const { rows } = await client.query(`SELECT * FROM credit_grants WHERE user_id=$1 AND expires_at <= $2
    AND (available_seconds>0 OR reserved_seconds>0) FOR UPDATE`, [userId, now]);
  for (const grant of rows) {
    await entry(client, userId, now, { kind: 'expire', operationId: 'expiry:' + grant.id },
      grant.id, -grant.available_seconds, -grant.reserved_seconds);
  }
}

async function issue(client, userId, now, op) {
  const { rows } = await client.query(`INSERT INTO credit_grants
    (user_id,plan_id,source_type,source_id,original_seconds,available_seconds,granted_at,expires_at)
    VALUES ($1,$2,$3,$4,$5,0,$6,$7)
    ON CONFLICT (source_type,source_id) DO NOTHING RETURNING id`,
  [userId, op.planId ?? null, op.sourceType, op.sourceId, op.seconds, now, op.expiresAt ?? null]);
  if (!rows.length) {
    const { rows: [prior] } = await client.query(`SELECT * FROM credit_grants
      WHERE user_id=$1 AND source_type=$2 AND source_id=$3`, [userId, op.sourceType, op.sourceId]);
    if (!prior || !sameGrant(prior, op)) fail('SOURCE_CONFLICT');
    return { duplicate: true, grantIds: [prior.id] };
  }
  await entry(client, userId, now, op, rows[0].id, op.seconds, 0);
  return { duplicate: false, grantIds: [rows[0].id] };
}

async function allocate(client, userId, now, op) {
  // Only the holder of this reservation can settle it. A new top-up must
  // never change which grants were reserved for an earlier operation.
  const settling = op.kind === 'consume' || op.kind === 'release';
  const { rows } = settling
    ? await client.query(`SELECT g.id, SUM(l.reserved_delta)::int AS remaining
        FROM credit_ledger l JOIN credit_grants g ON g.id=l.grant_id
        WHERE l.user_id=$1 AND g.reserved_seconds>0 AND
          ((l.kind='reserve' AND l.operation_id=$2) OR l.reservation_id=$2)
        GROUP BY g.id ORDER BY g.expires_at NULLS LAST,g.granted_at,g.issued_order`,
      [userId, op.reservationId])
    : await client.query(`SELECT id,available_seconds AS remaining FROM credit_grants
        WHERE user_id=$1 AND available_seconds>0 AND ($2::uuid IS NULL OR id=$2)
        ORDER BY expires_at NULLS LAST,granted_at,issued_order FOR UPDATE`,
      [userId, op.kind === 'reverse' || op.kind === 'reserve' ? op.grantId ?? null : null]);

  if (rows.reduce((sum, row) => sum + row.remaining, 0) < op.seconds) {
    fail(settling ? 'RESERVATION_INSUFFICIENT' : 'CREDITS_INSUFFICIENT');
  }
  let left = op.seconds;
  const grantIds = [];
  for (const row of rows) {
    const amount = Math.min(left, row.remaining);
    if (!amount) continue;
    const available = op.kind === 'release' ? amount : op.kind === 'consume' ? 0 : -amount;
    const reserved = op.kind === 'reserve' ? amount : settling ? -amount : 0;
    await entry(client, userId, now, op, row.id, available, reserved);
    grantIds.push(row.id);
    left -= amount;
    if (!left) break;
  }
  return { duplicate: false, grantIds };
}

// Every operation takes the wallet lock first, including expiry. A caller
// such as payment confirmation can supply its own open transaction.
function createCreditService({ clock = () => new Date() } = {}) {
  async function locked(userId, work, transaction, settleFirst = false) {
    const client = transaction || await getPool().connect();
    try {
      if (!transaction) await client.query('BEGIN');
      const lock = await client.query('SELECT user_id FROM credit_wallets WHERE user_id=$1 FOR UPDATE', [userId]);
      if (!lock.rowCount) fail('WALLET_NOT_FOUND');
      const now = await clock(client);
      let checked = false;
      const expireDue = async () => {
        if (!checked) await expire(client, userId, now);
        checked = true;
      };
      if (!settleFirst) await expireDue();
      const result = await work(client, now, expireDue);
      if (!checked) await expireDue();
      if (!transaction) await client.query('COMMIT');
      return result;
    } catch (error) {
      if (!transaction) await client.query('ROLLBACK');
      throw error;
    } finally {
      if (!transaction) client.release();
    }
  }

  async function applyLocked(client, userId, now, op) {
    validate(op);
    const prior = await replay(client, userId, op);
    if (prior) return prior;
    return op.kind === 'grant' ? issue(client, userId, now, op) : allocate(client, userId, now, op);
  }

  // At a grant boundary, settle the already held interval before expiring
  // unused time. Expire before reserving from a top-up or reading the result.
  function withSessionWallet(userId, work) {
    return locked(userId, (client, now, expireDue) =>
      work(client, now, async op => {
        if (op.kind === 'reserve') await expireDue();
        return applyLocked(client, userId, now, op);
      }, expireDue), null, true);
  }

  async function apply(userId, op, transaction) {
    return locked(userId, (client, now) => applyLocked(client, userId, now, op), transaction);
  }

  // Expiry runs first, so an expired hold settles as zero. The release and
  // optional reversal return the number of seconds that were still held.
  function settleHold(userId, { reservationId, reverseGrantId }, transaction) {
    return locked(userId, async (client, now) => {
      const { rows: [hold] } = await client.query(`SELECT COALESCE(SUM(l.reserved_delta),0)::int AS left
        FROM credit_ledger l JOIN credit_grants g ON g.id=l.grant_id
        WHERE l.user_id=$1 AND g.reserved_seconds>0 AND
          ((l.kind='reserve' AND l.operation_id=$2) OR l.reservation_id=$2)`, [userId, reservationId]);
      if (hold.left > 0) {
        await applyLocked(client, userId, now, { kind: 'release', seconds: hold.left, reservationId,
          operationId: reservationId + ':release' });
        if (reverseGrantId) await applyLocked(client, userId, now, { kind: 'reverse', seconds: hold.left,
          grantId: reverseGrantId, operationId: reservationId + ':reverse' });
      }
      return hold.left;
    }, transaction);
  }

  function balance(userId) {
    return locked(userId, async client => {
      const { rows: [wallet] } = await client.query(`SELECT available_seconds AS "availableSeconds",
        reserved_seconds AS "reservedSeconds",revision,
        (SELECT min(expires_at) FROM credit_grants WHERE user_id=$1
          AND (available_seconds>0 OR reserved_seconds>0)) AS "nextExpiry"
        FROM credit_wallets WHERE user_id=$1`, [userId]);
      return wallet;
    });
  }

  function ledger(userId, { before = null, limit = 25 } = {}) {
    return locked(userId, async client => {
      const { rows } = await client.query(`SELECT id,kind,grant_id AS "grantId",
        available_delta AS "availableDelta",reserved_delta AS "reservedDelta",occurred_at AS "occurredAt"
        FROM credit_ledger WHERE user_id=$1 AND ($2::bigint IS NULL OR id < $2)
        ORDER BY id DESC LIMIT $3`, [userId, before, limit + 1]);
      return { entries: rows.slice(0, limit), nextCursor: rows.length > limit ? rows[limit - 1].id : null };
    });
  }

  return { apply, balance, ledger, settleHold, withSessionWallet };
}

module.exports = { createCreditService };
