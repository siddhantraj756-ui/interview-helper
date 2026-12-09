require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const fs = require('fs');
const path = require('path');
const { getPool, close } = require('../src/db');

async function migrate() {
  const pool = getPool();
  const client = await pool.connect();
  const migrationsDir = path.join(__dirname, '..', 'migrations');
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    for (const file of files) {
      const id = file;
      const already = await client.query('SELECT 1 FROM schema_migrations WHERE id = $1', [id]);
      if (already.rowCount) {
        console.log(`[migrate] skip ${id}`);
        continue;
      }

      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      console.log(`[migrate] apply ${id}`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [id]);
        await client.query('COMMIT');
        console.log(`[migrate] done  ${id}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }

    console.log('[migrate] all migrations applied');
  } finally {
    client.release();
    await close();
  }
}

migrate().catch((err) => {
  console.error('[migrate] failed', err.message);
  process.exit(1);
});
