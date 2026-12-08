import { Hono } from "hono";
import { cors } from "hono/cors";
import { attachDatabasePool } from "@neon/functions";
import { Pool } from "pg";
import { createRemoteJWKSet, jwtVerify } from "jose";
import dotenv from "dotenv";
import { createInferenceRoutes } from "./routes/inference";
import { createAccountRoutes } from "./routes/account";
import { createCreditRoutes } from "./routes/credits";
import { createUsageRoutes } from "./routes/usage";
import type { Variables } from "./types";

dotenv.config({ path: "server/.env" });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Neon did not provide DATABASE_URL to the API function");

const pool = new Pool({ connectionString: databaseUrl, max: 5 });
attachDatabasePool(pool);
const app = new Hono<{ Variables: Variables }>();
app.use("/v1/*", cors({ origin: "*", allowHeaders: ["Authorization", "Content-Type", "Idempotency-Key"], allowMethods: ["GET", "POST", "PATCH", "OPTIONS"] }));

app.get("/health/live", (c) => c.json({ status: "ok", service: "opencluely-api" }));
app.get("/health/ready", async (c) => {
  try { await pool.query("SELECT 1"); return c.json({ status: "ready", database: "ok" }); }
  catch { return c.json({ status: "unavailable", database: "error" }, 503); }
});

let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;
function getJwks() {
  const url = process.env.NEON_AUTH_JWKS_URL;
  if (!url) throw new Error("NEON_AUTH_JWKS_URL is not configured");
  jwks ??= createRemoteJWKSet(new URL(url));
  return jwks;
}

// Every /v1 route is tied to a verified Neon Auth identity and an internal user.
app.use("/v1/*", async (c, next) => {
  const header = c.req.header("Authorization") || "";
  if (!header.toLowerCase().startsWith("bearer ")) return c.json({ error: "AUTH_REQUIRED" }, 401);
  let subject: string;
  let email: string | null;
  try {
    const authBaseUrl = process.env.NEON_AUTH_BASE_URL;
    if (!authBaseUrl) throw new Error("NEON_AUTH_BASE_URL is not configured");
    const { payload } = await jwtVerify(header.slice(7), getJwks(), { issuer: new URL(authBaseUrl).origin });
    if (typeof payload.sub !== "string" || !payload.sub) return c.json({ error: "AUTH_REQUIRED" }, 401);
    subject = payload.sub;
    email = typeof payload.email === "string" ? payload.email : null;
  } catch {
    return c.json({ error: "AUTH_REQUIRED" }, 401);
  }
  try {
    const result = await pool.query(
      `INSERT INTO users (identity_subject, email, status) VALUES ($1, $2, 'active')
       ON CONFLICT (identity_subject) DO UPDATE SET email = COALESCE(EXCLUDED.email, users.email), updated_at = now()
       RETURNING id, status`, [subject, email],
    );
    if (result.rows[0].status !== "active") return c.json({ error: "ACCOUNT_UNAVAILABLE" }, 403);
    c.set("userId", result.rows[0].id);
    c.set("identitySubject", subject);
    c.set("userEmail", email);
  } catch { return c.json({ error: "USER_LOOKUP_FAILED" }, 500); }
  await next();
});

app.route("/", createAccountRoutes(pool));
app.route("/", createCreditRoutes(pool));
app.route("/", createUsageRoutes(pool));
app.route("/v1", createInferenceRoutes(pool));

export default app;
