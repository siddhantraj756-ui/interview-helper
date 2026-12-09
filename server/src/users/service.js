const { query } = require('../db');
const { hasFreeAccess } = require('../config/access');
const { isAzureSpeechConfigured } = require('../speech/azure-recognizer');

async function upsertUser({ loginSubject, email }) {
  const existing = await query(
    `SELECT id, login_subject, email, status, created_at, updated_at, deleted_at
     FROM users
     WHERE login_subject = $1
     LIMIT 1`,
    [loginSubject]
  );

  if (existing.rows[0]) {
    const row = existing.rows[0];
    if (email && email !== row.email) {
      const updated = await query(
        `UPDATE users
         SET email = $2, updated_at = NOW()
         WHERE id = $1
         RETURNING id, login_subject, email, status, created_at, updated_at, deleted_at`,
        [row.id, email]
      );
      return updated.rows[0];
    }
    return row;
  }

  const inserted = await query(
    `INSERT INTO users (login_subject, email, status)
     VALUES ($1, $2, 'active')
     RETURNING id, login_subject, email, status, created_at, updated_at, deleted_at`,
    [loginSubject, email || null]
  );
  return inserted.rows[0];
}

async function getActiveSubscription(userId) {
  const result = await query(
    `SELECT id, plan_code, status, period_start, period_end, cancel_at_period_end, updated_at
     FROM subscriptions
     WHERE user_id = $1
       AND status IN ('active', 'past_due')
     ORDER BY
       CASE WHEN status = 'active' THEN 0 ELSE 1 END,
       updated_at DESC
     LIMIT 1`,
    [userId]
  );
  return result.rows[0] || null;
}

function complimentarySubscription() {
  return {
    id: null,
    plan_code: 'tester',
    status: 'active',
    period_start: null,
    period_end: null,
    cancel_at_period_end: false,
    complimentary: true,
  };
}

function toPublicUser(user, subscription, profile = {}) {
  const free = hasFreeAccess(user.email);
  const effective = free ? complimentarySubscription() : subscription;
  const managedAi = free || effective?.status === 'active';

  return {
    id: user.id,
    email: user.email,
    displayName: profile.displayName || null,
    status: user.status,
    subscription: effective
      ? {
          id: effective.id,
          planCode: effective.plan_code,
          status: effective.status,
          periodStart: effective.period_start,
          periodEnd: effective.period_end,
          cancelAtPeriodEnd: !!effective.cancel_at_period_end,
          complimentary: !!effective.complimentary || free,
        }
      : null,
    entitlements: {
      managedAi,
      managedSpeech: managedAi && isAzureSpeechConfigured(),
      byok: true,
      complimentary: free,
    },
  };
}

module.exports = {
  upsertUser,
  getActiveSubscription,
  toPublicUser,
  hasFreeAccess,
};
