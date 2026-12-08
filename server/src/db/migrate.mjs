import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import pg from "pg";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });

const connectionString = process.env.DATABASE_URL_UNPOOLED;
if (!connectionString) {
  console.error("DATABASE_URL_UNPOOLED is required for schema migrations.");
  process.exit(1);
}

const { Pool } = pg;
const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 10000 });
const migrationName = "001_initial_schema.sql";
const migrationPath = path.resolve(__dirname, "../../migrations", migrationName);

try {
  const sql = await fs.readFile(migrationPath, "utf8");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    const existing = await client.query("SELECT 1 FROM schema_migrations WHERE name = $1", [migrationName]);
    if (existing.rowCount === 0) {
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [migrationName]);
      console.log(`Applied ${migrationName}`);
    } else {
      console.log(`${migrationName} is already applied`);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
} catch (error) {
  console.error("Database migration failed:", error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
