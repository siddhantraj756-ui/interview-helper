'use strict';
const { query } = require('../db');
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const pageSize = 15;
const paymentFields = `id, plan_name, amount_paise, currency, grant_seconds, status,
  created_at, paid_at, razorpay_order_id`;

// Cursor lookups are scoped to the same customer as the page itself.
const views = {
  payments: `SELECT ${paymentFields},
    (SELECT status FROM payment_attempts WHERE payment_id=p.id ORDER BY updated_at DESC LIMIT 1) AS attempt
    FROM payments p WHERE user_id=$1 AND provider_mode='razorpay_test'
    AND ($2::uuid IS NULL OR (created_at,id) < (SELECT created_at,id FROM payments
      WHERE user_id=$1 AND id=$2 AND provider_mode='razorpay_test'))
    ORDER BY created_at DESC,id DESC LIMIT $3`,
  sessions: `SELECT id,started_at,ended_at,status,consumed_seconds,pauses_tracked,
    (SELECT json_agg(json_build_object('start',paused_at,'end',finished_at) ORDER BY revision)
      FROM session_pauses WHERE session_id=s.id) AS pauses
    FROM usage_sessions s WHERE user_id=$1 AND ($2::uuid IS NULL OR (started_at,id) <
      (SELECT started_at,id FROM usage_sessions WHERE user_id=$1 AND id=$2))
    ORDER BY started_at DESC,id DESC LIMIT $3`,
  // Holds and releases move seconds within the wallet without changing its total.
  ledger: `SELECT l.id,l.occurred_at,l.kind,g.source_type,l.available_delta+l.reserved_delta AS seconds,
    COALESCE(p.razorpay_order_id,p.id::text) AS order_ref,p.status AS payment_status,
    s.id AS session_id
    FROM credit_ledger l JOIN credit_grants g ON g.id=l.grant_id AND g.user_id=l.user_id
    LEFT JOIN payments p ON g.source_type='purchase' AND p.id::text=g.source_id AND p.user_id=l.user_id
    LEFT JOIN usage_sessions s ON l.kind='consume' AND s.user_id=l.user_id
      AND split_part(l.reservation_id,':',1)='session' AND s.id::text=split_part(l.reservation_id,':',2)
    WHERE l.user_id=$1 AND l.kind NOT IN ('reserve','release') AND ($2::bigint IS NULL OR l.id<$2)
    ORDER BY l.id DESC LIMIT $3`
};

async function history(req, res) {
  const { view, before = null } = req.query;
  const valid = view === 'ledger' ? /^[1-9][0-9]{0,18}$/ : uuid;
  if (typeof view !== 'string' || !Object.hasOwn(views, view) ||
      (before !== null && (typeof before !== 'string' || !valid.test(before) ||
        (view === 'ledger' && BigInt(before) > 9223372036854775807n)))) {
    return res.status(400).json({ error: 'INVALID_HISTORY' });
  }
  const { rows } = await query(views[view], [req.auth.user.id, before, pageSize + 1]);
  const contact = process.env.BILLING_SUPPORT_EMAIL?.trim();
  res.json({ entries: rows.slice(0, pageSize), next: rows.length > pageSize ? rows[pageSize-1].id : null,
    support: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contact || '') ? contact : null });
}

async function receipt(req, res) {
  const { id } = req.params;
  const payment = uuid.test(id) && (await query(`SELECT ${paymentFields} FROM payments
    WHERE user_id=$1 AND id=$2 AND provider_mode='razorpay_test'
      AND status IN ('paid','refunded') AND paid_at IS NOT NULL`, [req.auth.user.id, id])).rows[0];
  if (!payment) return res.status(404).json({ error: 'RECEIPT_UNAVAILABLE' });
  res.json({ text: [
    'OpenCluely | TEST RECEIPT | Simulated payment only',
    'No money was collected. This is not a tax invoice.',
    '', 'Reference: ' + payment.id, 'Order: ' + (payment.razorpay_order_id || payment.id),
    'Paid: ' + payment.paid_at.toISOString(), 'Plan: ' + payment.plan_name,
    'Credit (seconds): ' + payment.grant_seconds,
    'Amount: ' + payment.currency + ' ' + (payment.amount_paise / 100).toFixed(2),
    'Status: ' + payment.status, ''
  ].join('\n') });
}

module.exports = { history, receipt };
