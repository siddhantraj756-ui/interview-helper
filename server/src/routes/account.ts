import { Hono } from "hono";
import type { Pool } from "pg";
import type { Variables } from "../types";
import { optionalString, readJson } from "../validation";

export function createAccountRoutes(pool: Pool) {
  const routes = new Hono<{ Variables: Variables }>();
  routes.get("/v1/me", async (c) => {
    try {
      await pool.query("INSERT INTO user_profiles (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [c.get("userId")]);
      const result = await pool.query(
        `SELECT u.id, u.email, u.email_verified, u.status, u.created_at,
                p.display_name, p.locale, p.timezone, p.preferences, p.updated_at AS profile_updated_at
         FROM users u JOIN user_profiles p ON p.user_id = u.id WHERE u.id = $1`, [c.get("userId")],
      );
      return c.json({ user: result.rows[0] });
    } catch { return c.json({ error: "USER_LOOKUP_FAILED" }, 500); }
  });

  routes.patch("/v1/me", async (c) => {
    const body = await readJson(c);
    if (!body || Object.keys(body).some((key) => !["displayName", "locale", "timezone", "preferences"].includes(key)))
      return c.json({ error: "INVALID_PROFILE", message: "Only displayName, locale, timezone, and preferences can be updated." }, 400);
    const displayName = body.displayName;
    const locale = body.locale;
    const timezone = body.timezone;
    const preferences = body.preferences;
    if ((displayName !== undefined && !optionalString(displayName, 120)) ||
        (locale !== undefined && !optionalString(locale, 35)) ||
        (timezone !== undefined && !optionalString(timezone, 80)) ||
        (preferences !== undefined && (!preferences || typeof preferences !== "object" || Array.isArray(preferences))))
      return c.json({ error: "INVALID_PROFILE" }, 400);
    try {
      const result = await pool.query(
        `INSERT INTO user_profiles (user_id, display_name, locale, timezone, preferences)
         VALUES ($1, $2, $3, $4, COALESCE($5::jsonb, '{}'::jsonb))
         ON CONFLICT (user_id) DO UPDATE SET
           display_name = COALESCE($2, user_profiles.display_name),
           locale = COALESCE($3, user_profiles.locale),
           timezone = COALESCE($4, user_profiles.timezone),
           preferences = CASE WHEN $5::jsonb IS NULL THEN user_profiles.preferences ELSE user_profiles.preferences || $5::jsonb END,
           updated_at = now()
         RETURNING user_id, display_name, locale, timezone, preferences, updated_at`,
        [c.get("userId"), displayName ?? null, locale ?? null, timezone ?? null, preferences === undefined ? null : JSON.stringify(preferences)],
      );
      return c.json({ profile: result.rows[0] });
    } catch { return c.json({ error: "PROFILE_UPDATE_FAILED" }, 500); }
  });

  routes.get("/v1/me/entitlements", async (c) => {
    try {
      const result = await pool.query(
        `SELECT s.id AS subscription_id, s.status AS subscription_status, s.period_end,
                p.code AS plan_code, p.name AS plan_name, p.interval,
                COALESCE(jsonb_agg(jsonb_build_object('feature', e.feature_key, 'limit', e.limit_value, 'unit', e.limit_unit, 'config', e.config))
                  FILTER (WHERE e.id IS NOT NULL), '[]'::jsonb) AS entitlements
         FROM subscriptions s JOIN plans p ON p.id = s.plan_id
         LEFT JOIN plan_entitlements e ON e.plan_id = p.id
         WHERE s.user_id = $1 AND s.status IN ('active', 'trialing')
           AND (s.period_end IS NULL OR s.period_end > now())
         GROUP BY s.id, p.id ORDER BY s.created_at DESC LIMIT 1`, [c.get("userId")],
      );
      return c.json({ subscription: result.rows[0] || null, entitlements: result.rows[0]?.entitlements || [] });
    } catch { return c.json({ error: "ENTITLEMENTS_LOOKUP_FAILED" }, 500); }
  });


  return routes;
}
