if (require.main === module && process.env.NODE_ENV !== 'test') {
  require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
}

const fs = require('fs');
const path = require('path');
const { getPool, close } = require('../src/db');

// Routing identifiers are not credentials. Review new IDs after recreating a branch.
const { execFileSync } = require('node:child_process');

function verifyTarget(branch, connectionString, env = process.env,
  gitBranch = () => execFileSync('git', ['branch', '--show-current'],
    { cwd: __dirname, encoding: 'utf8' }).trim()) {
  if (env.RAILWAY_ENVIRONMENT_ID || env.RAILWAY_PROJECT_ID || env.RAILWAY_ENVIRONMENT_NAME) {
    if (env.RAILWAY_ENVIRONMENT_ID === '83ec2390-3118-480b-887a-04afc0e7b1d9' &&
        env.RAILWAY_ENVIRONMENT_NAME === 'production' &&
        env.RAILWAY_GIT_BRANCH === 'main' && branch === 'br-flat-morning-aw2u69z8') return 'production';
    throw Error('Migration stopped. Railway environment, Git branch and Neon branch must match.');
  }
  if (!branch && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(connectionString).hostname)) {
    return 'local PostgreSQL';
  }
  if (branch === 'br-rapid-band-awy6rxkp' && gitBranch() === 'dev') return 'Neon Dev';
  throw Error('Migration stopped. Local Neon development requires Git dev and the Neon Dev branch.');
}

async function migrate(pool, through) {
  const dir = path.join(__dirname, '..', 'migrations');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
  const client = await pool.connect();
  try {
    // Check the actual branch and serialize startups inside one transaction,
    // including on transaction-pooled Neon connections.
    await client.query('BEGIN');
    const { rows: [target] } = await client.query("SELECT current_setting('neon.branch_id', true) AS branch");
    console.log('[migrate] verified', verifyTarget(target.branch, pool.options.connectionString));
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
if (require.main === module) migrate(getPool()).catch((err) => {
  console.error('[migrate] failed', err.message);
  process.exitCode = 1;
}).finally(close);
