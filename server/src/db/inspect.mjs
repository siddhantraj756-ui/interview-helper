import dotenv from "dotenv";
import pg from "pg";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, "../../../.env") });

const connectionString = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL_UNPOOLED or DATABASE_URL is required.");
  process.exit(1);
}

const pool = new pg.Pool({ connectionString, max: 1, connectionTimeoutMillis: 10000 });
try {
  const identity = await pool.query(
    "SELECT current_database() AS database, current_user AS role, current_setting('server_version') AS postgres_version",
  );
  const relations = await pool.query(
    `SELECT table_schema, table_name
     FROM information_schema.tables
     WHERE table_type = 'BASE TABLE'
       AND table_schema NOT IN ('pg_catalog', 'information_schema')
     ORDER BY table_schema, table_name`,
  );
  console.log("Database connection succeeded (credentials redacted).");
  console.log(JSON.stringify({ ...identity.rows[0], tables: relations.rows }, null, 2));
} catch (error) {
  console.error("Database inspection failed:", error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
