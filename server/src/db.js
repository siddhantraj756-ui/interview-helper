const { Pool } = require('pg');

const { verifyConnection } = require('./database-target');

let pool;

function assertTestDatabase(url) {
  if (!/^postgresql:\/\/(?:wallet_test|opencluely_api):[a-f0-9]+@127\.0\.0\.1:\d+\/opencluely_test(?:_upgrade)?$/.test(url)) {
    throw Error('Tests need disposable local PostgreSQL. Run npm --prefix server test.');
  }
}

function getPool() {
  if (pool) return pool;

  const connectionString = process.env.DATABASE_URL;
  if (process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT) {
    assertTestDatabase(connectionString);
  }
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set. Copy server/.env.example to server/.env and add your Neon URL.');
  }

  pool = new Pool({
    connectionString,
    ssl: connectionString.includes('sslmode=require') || connectionString.includes('neon.tech')
      ? { rejectUnauthorized: true }
      : undefined,
    onConnect: async client => {
      await verifyConnection(client, connectionString);
      if (process.env.DATABASE_ACCESS_MODE === 'restricted') {
        await require('./runtime-role').verifyLogin(client);
      }
    },
    max: 10,
    idleTimeoutMillis: 30_000,
  });

  pool.on('error', (err) => {
    console.error('[db] unexpected pool error');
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

module.exports = { getPool, query, ping, close, assertTestDatabase };
