const { Pool } = require('pg');

let pool;

function getPool() {
  if (pool) return pool;

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set. Copy server/.env.example to server/.env and add your Neon URL.');
  }

  pool = new Pool({
    connectionString,
    ssl: connectionString.includes('sslmode=require') || connectionString.includes('neon.tech')
      ? { rejectUnauthorized: true }
      : undefined,
    max: 10,
    idleTimeoutMillis: 30_000,
  });

  pool.on('error', (err) => {
    console.error('[db] unexpected pool error', err.message);
  });

  return pool;
}

async function query(text, params) {
  return getPool().query(text, params);
}

async function ping() {
  const result = await query('SELECT NOW() AS now, current_database() AS database');
  return result.rows[0];
}

async function close() {
  if (!pool) return;
  const current = pool;
  pool = null;
  await current.end();
}

module.exports = { getPool, query, ping, close };
