const { query } = require('../db');

function currentPeriod() {
  const now = new Date();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${now.getUTCFullYear()}-${month}`;
}

function getMonthlyLimit() {
  const limit = Number(process.env.MANAGED_MONTHLY_REQUEST_LIMIT || 500);
  return Number.isFinite(limit) && limit > 0 ? limit : 500;
}

async function getUsage(userId) {
  const period = currentPeriod();
  const result = await query(
    `SELECT request_count
     FROM usage_counters
     WHERE user_id = $1 AND period = $2`,
    [userId, period]
  );
  const used = Number(result.rows[0]?.request_count || 0);
  const limit = getMonthlyLimit();
  return {
    period,
    used,
    limit,
    remaining: Math.max(0, limit - used),
  };
}

async function assertWithinLimit(userId) {
  const usage = await getUsage(userId);
  if (usage.used >= usage.limit) {
    throw Object.assign(
      new Error(`Managed AI monthly limit reached (${usage.limit} requests).`),
      {
        status: 429,
        code: 'CREDITS_INSUFFICIENT',
        expose: true,
        usage,
      }
    );
  }
  return usage;
}

async function incrementUsage(userId) {
  const period = currentPeriod();
  const result = await query(
    `INSERT INTO usage_counters (user_id, period, request_count, updated_at)
     VALUES ($1, $2, 1, NOW())
     ON CONFLICT (user_id, period) DO UPDATE
       SET request_count = usage_counters.request_count + 1,
           updated_at = NOW()
     RETURNING request_count`,
    [userId, period]
  );
  return {
    period,
    used: Number(result.rows[0].request_count),
    limit: getMonthlyLimit(),
  };
}

module.exports = {
  currentPeriod,
  getMonthlyLimit,
  getUsage,
  assertWithinLimit,
  incrementUsage,
};
