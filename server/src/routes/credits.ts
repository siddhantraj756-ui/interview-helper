import { Hono } from "hono";
import type { Pool } from "pg";
import type { Variables } from "../types";
import { isNonNegativeInt, isPositiveInt, isUuid, readJson } from "../validation";

export function createCreditRoutes(pool: Pool) {
  const routes = new Hono<{ Variables: Variables }>();
  routes.get("/v1/me/credits", async (c) => {
    try {
      const wallet = await pool.query(
        `INSERT INTO credit_wallets (user_id) VALUES ($1) ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id
         RETURNING available_credits, reserved_credits, version, updated_at`, [c.get("userId")],
      );
      const ledger = await pool.query(
        `SELECT id, operation_id, amount_reserved, amount_settled, status, reference_type, reference_id, created_at, settled_at
         FROM credit_ledger WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`, [c.get("userId")],
      );
      return c.json({ wallet: wallet.rows[0], recentActivity: ledger.rows });
    } catch { return c.json({ error: "CREDITS_LOOKUP_FAILED" }, 500); }
  });

  routes.post("/v1/me/credits/reservations", async (c) => {
    const body = await readJson(c);
    const idempotencyKey = c.req.header("Idempotency-Key")?.trim();
    if (!body || !idempotencyKey || idempotencyKey.length > 200 || !isUuid(body.operationId) || !isPositiveInt(body.credits))
      return c.json({ error: "INVALID_RESERVATION", message: "Provide Idempotency-Key, UUID operationId, and positive integer credits." }, 400);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("INSERT INTO credit_wallets (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [c.get("userId")]);
      // Serialize same-user reservations before checking idempotency so retries replay cleanly.
      const wallet = await client.query("SELECT available_credits FROM credit_wallets WHERE user_id=$1 FOR UPDATE", [c.get("userId")]);
      const prior = await client.query("SELECT * FROM credit_reservations WHERE user_id=$1 AND idempotency_key=$2 FOR UPDATE", [c.get("userId"), idempotencyKey]);
      if (prior.rowCount) {
        if (Number(prior.rows[0].reserved) !== body.credits || prior.rows[0].operation_id !== body.operationId) {
          await client.query("ROLLBACK"); return c.json({ error: "IDEMPOTENCY_CONFLICT" }, 409);
        }
        await client.query("COMMIT"); return c.json({ reservation: prior.rows[0], idempotentReplay: true });
      }
      if (Number(wallet.rows[0].available_credits) < body.credits) {
        await client.query("ROLLBACK"); return c.json({ error: "INSUFFICIENT_CREDITS", availableCredits: Number(wallet.rows[0].available_credits) }, 402);
      }
      const reservation = await client.query(
        `INSERT INTO credit_reservations (user_id, operation_id, idempotency_key, reserved, status, expires_at)
         VALUES ($1,$2,$3,$4,'reserved',now()+interval '30 minutes') RETURNING *`,
        [c.get("userId"), body.operationId, idempotencyKey, body.credits],
      );
      await client.query("UPDATE credit_wallets SET available_credits=available_credits-$2, reserved_credits=reserved_credits+$2, version=version+1, updated_at=now() WHERE user_id=$1", [c.get("userId"), body.credits]);
      await client.query(
        `INSERT INTO credit_ledger (user_id, operation_id, idempotency_key, amount_reserved, status, reference_type, reference_id)
         VALUES ($1,$2,$3,$4,'reserved','reservation',$5)`, [c.get("userId"), body.operationId, `reserve:${idempotencyKey}`, body.credits, reservation.rows[0].id],
      );
      await client.query("COMMIT"); return c.json({ reservation: reservation.rows[0], idempotentReplay: false }, 201);
    } catch (error: any) {
      await client.query("ROLLBACK");
      if (error?.code === "23505") return c.json({ error: "RESERVATION_CONFLICT" }, 409);
      return c.json({ error: "RESERVATION_FAILED" }, 500);
    } finally { client.release(); }
  });

  routes.post("/v1/me/credits/reservations/:id/settle", async (c) => {
    const body = await readJson(c);
    if (!body || !isNonNegativeInt(body.actualCredits)) return c.json({ error: "INVALID_SETTLEMENT" }, 400);
    return transitionReservation(c.get("userId"), c.req.param("id"), "settled", body.actualCredits);
  });
  routes.post("/v1/me/credits/reservations/:id/release", async (c) =>
    transitionReservation(c.get("userId"), c.req.param("id"), "released", 0));

  async function transitionReservation(userId: string, reservationId: string, nextStatus: "settled" | "released", actual: number) {
    if (!isUuid(reservationId)) return Response.json({ error: "INVALID_RESERVATION_ID" }, { status: 400 });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query("SELECT * FROM credit_reservations WHERE id=$1 AND user_id=$2 FOR UPDATE", [reservationId, userId]);
      if (!result.rowCount) { await client.query("ROLLBACK"); return Response.json({ error: "RESERVATION_NOT_FOUND" }, { status: 404 }); }
      const reservation = result.rows[0];
      if (reservation.status === nextStatus && (nextStatus !== "settled" || Number(reservation.settled) === actual)) {
        await client.query("COMMIT"); return Response.json({ reservation, idempotentReplay: true });
      }
      if (reservation.status !== "reserved") { await client.query("ROLLBACK"); return Response.json({ error: "RESERVATION_ALREADY_FINAL" }, { status: 409 }); }
      const reserved = Number(reservation.reserved);
      if (actual > reserved) { await client.query("ROLLBACK"); return Response.json({ error: "SETTLEMENT_EXCEEDS_RESERVATION" }, { status: 400 }); }
      const refund = reserved - actual;
      const updated = await client.query(
        `UPDATE credit_reservations SET status=$2, settled=$3, settled_at=now() WHERE id=$1 RETURNING *`,
        [reservationId, nextStatus, nextStatus === "settled" ? actual : 0],
      );
      await client.query(
        `UPDATE credit_wallets SET reserved_credits=reserved_credits-$2, available_credits=available_credits+$3,
         version=version+1, updated_at=now() WHERE user_id=$1`, [userId, reserved, refund],
      );
      await client.query(
        `UPDATE credit_ledger SET amount_settled=$2, status=$3, settled_at=now() WHERE user_id=$1 AND reference_type='reservation' AND reference_id=$4`,
        [userId, nextStatus === "settled" ? actual : 0, nextStatus, reservationId],
      );
      await client.query("COMMIT"); return Response.json({ reservation: updated.rows[0], idempotentReplay: false });
    } catch {
      await client.query("ROLLBACK"); return Response.json({ error: "RESERVATION_TRANSITION_FAILED" }, { status: 500 });
    } finally { client.release(); }
  }


  return routes;
}
