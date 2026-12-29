'use strict';
const { verifyConnection } = require('./database-target');
const { readdirSync } = require('node:fs');
const path = require('node:path');

// The dedicated login is provisioned separately. Never pass migration credentials to a restricted API.
const role = 'opencluely_api';
const grants = {
  SELECT: 'schema_migrations admin_roles subscriptions',
  'SELECT,INSERT': 'credit_ledger admin_audit_logs',
  'SELECT,INSERT,UPDATE': 'users plans credit_wallets credit_grants payments payment_attempts refunds webhook_events usage_counters usage_sessions session_pauses provider_usage ops_alerts',
  'SELECT,INSERT,UPDATE,DELETE': 'desktop_logins auth_handoffs request_limits',
};
const sequences = ['credit_ledger_id_seq', 'admin_audit_logs_id_seq'];

async function validateRole(db, name = role) {
  const { rows: [r] } = await db.query(`SELECT rolcanlogin AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls
    OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member=r.oid)
    OR has_database_privilege(r.oid,current_database(),'CREATE')
    OR has_schema_privilege(r.oid,'public','CREATE')
    OR EXISTS (SELECT 1 FROM pg_class WHERE relowner=r.oid AND relnamespace='public'::regnamespace)) AS safe
    FROM pg_roles r WHERE rolname=$1`, [name]);
  if (!r?.safe) throw Error('Dedicated API role missing or privileged');
}

async function verifyLogin(db) {
  const { rows: [identity] } = await db.query('SELECT current_user AS name, session_user AS login');
  if (identity.name !== role || identity.login !== role) throw Error('Expected dedicated API login');
  await validateRole(db);
}

async function checkRuntime(db) {
  await verifyLogin(db);
  const { rows } = await db.query('SELECT id FROM public.schema_migrations');
  const applied = new Set(rows.map(r => r.id));
  if (readdirSync(path.join(__dirname, '../migrations')).some(f => f.endsWith('.sql') && !applied.has(f))) {
    throw Error('Pending migrations require the separate migration job');
  }
  const { rows: [fn] } = await db.query(
    "SELECT has_function_privilege(current_user,'public.claim_request(text,integer,text,bigint)','EXECUTE') AS ok");
  if (!fn.ok) throw Error('API request budget permission missing');
  const { rows: tables } = await db.query(`SELECT t, p, has_table_privilege(current_user,'public.'||t,p) AS allowed
    FROM unnest($1::text[]) AS t CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','TRIGGER','REFERENCES']) AS p`,
    [Object.values(grants).join(' ').split(' ')]);
  for (const { t, p, allowed } of tables) {
    const expected = Object.entries(grants).some(([rights, names]) => names.split(' ').includes(t) && rights.split(',').includes(p));
    if (expected !== allowed) throw Error('Incorrect API table permissions: ' + t);
  }
  for (const seq of sequences) {
    const { rows: [s] } = await db.query("SELECT has_sequence_privilege(current_user,$1,'USAGE') AS ok", ['public.' + seq]);
    if (!s.ok) throw Error('API sequence permission missing');
  }
}

async function provision(pool) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await verifyConnection(db, pool.options.connectionString);
    await validateRole(db);
    await db.query('GRANT USAGE ON SCHEMA public TO ' + role);
    await db.query('GRANT EXECUTE ON FUNCTION public.claim_request(text,integer,text,bigint) TO ' + role);
    for (const [rights, names] of Object.entries(grants)) {
      const tables = names.split(' ').map(n => 'public.' + n).join(',');
      await db.query('REVOKE ALL ON ' + tables + ' FROM ' + role);
      await db.query('GRANT ' + rights + ' ON ' + tables + ' TO ' + role);
    }
    for (const seq of sequences) {
      await db.query('REVOKE ALL ON SEQUENCE public.' + seq + ' FROM ' + role);
      await db.query('GRANT USAGE ON SEQUENCE public.' + seq + ' TO ' + role);
    }
    await db.query('COMMIT');
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally { db.release(); }
}

async function prepareDatabase(pool, mode = 'automatic') {
  if (mode === 'restricted') return checkRuntime(pool);
  if (mode !== 'automatic') throw Error('Invalid DATABASE_ACCESS_MODE');
  return require('../scripts/migrate').migrate(pool);
}

module.exports = { provision, prepareDatabase, verifyLogin };
