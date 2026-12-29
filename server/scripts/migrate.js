if (require.main === module && process.env.NODE_ENV !== 'test') {
  require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
}

const fs = require('fs');
const path = require('path');
const { getPool, close } = require('../src/db');

const { verifyTarget, verifyConnection } = require('../src/database-target');

async function migrate(pool, through) {
  const dir = path.join(__dirname, '..', 'migrations');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
  const client = await pool.connect();
  try {
    // Check the actual branch and serialize startups inside one transaction,
    // including on transaction-pooled Neon connections.
    await client.query('BEGIN');
    console.log('[migrate] verified', await verifyConnection(client, pool.options.connectionString));
    await client.query("SET LOCAL lock_timeout = '30s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('opencluely:schema_migrations'))");
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    for (const file of files) {
      if (through && file > through) break;
      const already = await client.query('SELECT 1 FROM schema_migrations WHERE id = $1', [file]);
      if (already.rowCount) {
        console.log('[migrate] skip', file);
        continue;
      }
      console.log('[migrate] apply', file);
      await client.query(fs.readFileSync(path.join(dir, file), 'utf8'));
      await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [file]);
    }
    await client.query('COMMIT');
    console.log('[migrate] all migrations applied');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { migrate, verifyTarget };
if (require.main === module) migrate(getPool()).then(async () => {
  if (process.argv.includes('--grant-api')) {
    await require('../src/runtime-role').provision(getPool());
    console.log('[migrate] API grants applied');
  }
}).catch((err) => {
  console.error('[migrate] failed', err.code || 'Check migration target, schema and role permissions');
  process.exitCode = 1;
}).finally(close);
