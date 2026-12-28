'use strict';

const { query } = require('../db');

const aggregates = `
  count(*)::int attempts,
  count(*) FILTER (WHERE outcome='failed')::int failures,
  count(*) FILTER (WHERE outcome='cancelled')::int cancelled,
  count(*) FILTER (WHERE outcome='running')::int unfinished,
  count(*) FILTER (WHERE cost_inr IS NULL)::int unpriced,
  sum(input_tokens) AS input, sum(output_tokens) AS output,
  sum(images) AS images, sum(audio_bytes) AS bytes, sum(cost_inr) AS cost`;

function metrics(row) {
  return {
    attempts: row.attempts, failures: row.failures, cancelled: row.cancelled,
    unfinished: row.unfinished, unpriced: row.unpriced,
    inputTokens: Number(row.input), outputTokens: Number(row.output),
    images: Number(row.images), speechSeconds: Number(row.bytes) / 32000,
    knownCostInr: Number(row.cost),
    costInr: row.unpriced || row.unfinished ? null : Number(row.cost),
  };
}

async function analytics(start, end, environment, netPaise) {
  const params = [start, end, environment];
  const filter = 'environment=$3 AND started_at >= $1 AND started_at < $2';
  const [breakdown, sessions, activity] = await Promise.all([
    query(`SELECT provider,model,${aggregates} FROM provider_usage WHERE ${filter}
      GROUP BY GROUPING SETS ((),(provider,model)) ORDER BY provider,model`, params),
    query(`SELECT session_id, max(started_at) AS latest, ${aggregates}
      FROM provider_usage WHERE ${filter} AND session_id IS NOT NULL
      GROUP BY session_id ORDER BY latest DESC,session_id LIMIT 50`, params),
    // Session leases and wallets belong to this deployment's isolated database.
    query(`SELECT
      (SELECT count(*)::int FROM (
        SELECT user_id FROM provider_usage WHERE ${filter}
        UNION SELECT user_id FROM usage_sessions WHERE started_at<$2 AND coalesce(ended_at,now())>=$1
      ) users) AS active,
      (SELECT count(*)::int FROM usage_sessions WHERE status='active' AND authorized_until>now()) AS running,
      (SELECT coalesce(sum(available_seconds::bigint + reserved_seconds),0) FROM credit_grants
        WHERE expires_at IS NULL OR expires_at>now()) AS outstanding,
      (SELECT applied_at FROM schema_migrations WHERE id='011_provider_usage.sql') AS since`, params),
  ]);
  const { active, running, outstanding, since } = activity.rows[0];
  const total = metrics(breakdown.rows.find(row => !row.provider));
  const completePeriod = !!since && +start >= +since;
  const margin = completePeriod && total.costInr !== null ? netPaise / 100 - total.costInr : null;
  return {
    activeUsers: active, activeSessions: running, outstandingSeconds: Number(outstanding),
    trackingSince: since, completePeriod, total,
    marginInr: margin, marginPercent: margin !== null && netPaise > 0 ? margin * 10000 / netPaise : null,
    providers: breakdown.rows.filter(row => row.provider).map(r => ({ provider:r.provider, model:r.model, ...metrics(r) })),
    sessions: sessions.rows.map(r => ({ sessionId:r.session_id, latest:r.latest, ...metrics(r) })),
  };
}

module.exports = { analytics };
