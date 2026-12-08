import type { Pool } from "pg";

export async function hasActiveSubscription(pool: Pool, userId: string): Promise<boolean> {
  const result = await pool.query(
    `SELECT 1
     FROM subscriptions
     WHERE user_id = $1
       AND status IN ('active', 'trialing')
       AND (period_end IS NULL OR period_end > now())
     LIMIT 1`,
    [userId],
  );
  return result.rows.length > 0;
}
