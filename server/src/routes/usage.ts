import { Hono } from "hono";
import type { Pool } from "pg";
import type { Variables } from "../types";
import { isNonNegativeInt, isPositiveInt, isUuid, numberField, readJson, safeLabel } from "../validation";

export function createUsageRoutes(pool: Pool) {
  const routes = new Hono<{ Variables: Variables }>();
  routes.post("/v1/me/usage", async (c) => {
    const body = await readJson(c);
    if (!body || !isUuid(body.operationId) || !isPositiveInt(body.attemptNo) || !safeLabel(body.feature, 80) ||
        !["started", "succeeded", "failed", "canceled", "unknown"].includes(body.outcome) ||
        !numberField(body.inputTokens) || !numberField(body.outputTokens) || !numberField(body.audioMs) || !numberField(body.imageBytes) || !numberField(body.estimatedCostMicros) ||
        (body.actualCostMicros !== undefined && body.actualCostMicros !== null && !isNonNegativeInt(body.actualCostMicros)) ||
        (body.latencyMs !== undefined && body.latencyMs !== null && !isNonNegativeInt(body.latencyMs)))
      return c.json({ error: "INVALID_USAGE_RECORD" }, 400);
    try {
      if (body.reservationId) {
        const reservation = await pool.query(
          "SELECT id FROM credit_reservations WHERE id=$1 AND user_id=$2 AND operation_id=$3",
          [body.reservationId, c.get("userId"), body.operationId],
        );
        if (!reservation.rowCount) return c.json({ error: "RESERVATION_NOT_FOUND" }, 404);
      }
      const result = await pool.query(
        `INSERT INTO usage_records (user_id, operation_id, reservation_id, attempt_no, feature, provider, model,
            input_tokens, output_tokens, audio_ms, image_bytes, estimated_cost_micros, actual_cost_micros,
            outcome, error_code, latency_ms)
         SELECT $1,$2,r.id,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16
         FROM (SELECT 1) AS one LEFT JOIN credit_reservations r ON r.id=$3 AND r.user_id=$1
         RETURNING id, operation_id, attempt_no, feature, outcome, created_at`,
        [c.get("userId"), body.operationId, body.reservationId || null, body.attemptNo, body.feature,
          safeLabel(body.provider, 80) ? body.provider : null, safeLabel(body.model, 160) ? body.model : null,
          body.inputTokens ?? 0, body.outputTokens ?? 0, body.audioMs ?? 0, body.imageBytes ?? 0,
          body.estimatedCostMicros ?? 0, body.actualCostMicros ?? null, body.outcome,
          safeLabel(body.errorCode, 120) ? body.errorCode : null, body.latencyMs ?? null],
      );
      return c.json({ usage: result.rows[0] }, 201);
    } catch (error: any) {
      if (error?.code === "23505") return c.json({ error: "USAGE_ALREADY_RECORDED" }, 409);
      return c.json({ error: "USAGE_RECORD_FAILED" }, 500);
    }
  });

  routes.get("/v1/me/usage", async (c) => {
    const limit = Math.min(Math.max(Number(c.req.query("limit") || 25), 1), 100);
    const offset = Math.max(Number(c.req.query("offset") || 0), 0);
    try {
      const result = await pool.query(
        `SELECT id, operation_id, reservation_id, attempt_no, feature, provider, model, input_tokens, output_tokens,
                audio_ms, image_bytes, estimated_cost_micros, actual_cost_micros, outcome, error_code, latency_ms, created_at
         FROM usage_records WHERE user_id=$1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`, [c.get("userId"), limit, offset],
      );
      return c.json({ usage: result.rows, page: { limit, offset } });
    } catch { return c.json({ error: "USAGE_LOOKUP_FAILED" }, 500); }
  });


  return routes;
}
