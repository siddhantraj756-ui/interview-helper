'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { Pool } = require('pg');
const { testToken, startTestServer, request } = require('./helpers');
const { getPool, close, assertTestDatabase } = require('../src/db');
const { provision, prepareDatabase } = require('../src/runtime-role');

test('migration owner and restricted API login operate independently on disposable PostgreSQL', async t => {
  const url = process.env.TEST_DATABASE_URL;
  assertTestDatabase(url);
  const owner = new Pool({connectionString: url});
  t.after(async () => { await close(); await owner.end(); });
  await assert.rejects(prepareDatabase(owner, 'restricted'), /dedicated API login/);
  await assert.rejects(prepareDatabase(owner, 'typo'), /Invalid/);
  await assert.rejects(provision(owner), /missing or privileged/);
  const secret = randomBytes(24).toString('hex');
  await owner.query("CREATE ROLE opencluely_api LOGIN PASSWORD '" + secret + "'");
  await provision(owner);
  await provision(owner);
  const runtime = new URL(url);
  runtime.username = 'opencluely_api';
  runtime.password = secret;
  process.env.DATABASE_URL = runtime.href;
  process.env.DATABASE_ACCESS_MODE = 'restricted';
  const api = getPool();
  await prepareDatabase(api, 'restricted');
  await assert.rejects(prepareDatabase(api, 'automatic'), {code: '42501'});
  for (const sql of [
    'CREATE TABLE public.unexpected(id int)',
    'UPDATE schema_migrations SET id=id WHERE false',
    'DELETE FROM users WHERE false',
    'DELETE FROM credit_ledger WHERE false',
    'UPDATE admin_audit_logs SET reason=reason WHERE false',
    'DELETE FROM admin_roles WHERE false',
    'INSERT INTO admin_roles(user_id,role) SELECT id,\'support\' FROM users WHERE false',
  ]) await assert.rejects(api.query(sql), { code: '42501' });
  await owner.query('GRANT UPDATE ON admin_roles TO opencluely_api');
  await assert.rejects(prepareDatabase(api, 'restricted'), /Incorrect API table/);
  await provision(owner);
  const ctx = await startTestServer();
  t.after(() => ctx.close());
  const email = randomUUID() + '@opencluely.test';
  const headers = { Authorization: 'Bearer ' + testToken(email) };
  const me = await request(ctx.port, 'GET', '/v1/me', {headers});
  assert.equal(me.status, 200);
  const { rows: [user] } = await api.query('SELECT id FROM users WHERE email=$1', [email]);
  const wallet = require('../src/credits/service').createCreditService();
  await wallet.apply(user.id, { kind: 'grant', operationId: randomUUID(), sourceType: 'purchase',
    sourceId: randomUUID(), seconds: 10800 });
  const sessions = require('../src/usage/sessions').createUsageService();
  const args = {id: randomUUID(), deviceId: randomUUID()};
  for (const action of ['start','pause','resume','end']) {
    const state = await sessions.run(user.id, action, args);
    args.revision = state.session?.revision;
  }
  assert.equal((await wallet.balance(user.id)).reservedSeconds, 0);
  assert.equal((await api.query('SELECT * FROM session_pauses WHERE session_id=$1 AND finished_at IS NOT NULL', [args.id])).rowCount, 1);
  await api.query("INSERT INTO admin_audit_logs(actor_label,action,reason,outcome) VALUES ('fixture','review','role test','success')");
  const release = await require('../src/usage/shared-limits').claim('managed', user.id);
  await release();
  await api.query("INSERT INTO request_limits(bucket) VALUES ('role-fixture')");
  await api.query("DELETE FROM request_limits WHERE bucket='role-fixture'");
  await owner.query('DELETE FROM schema_migrations WHERE id=$1', ['012_request_limits.sql']);
  try {
    await assert.rejects(prepareDatabase(api, 'restricted'), /Pending migrations/);
  } finally {
    await owner.query("INSERT INTO schema_migrations(id) VALUES ('012_request_limits.sql')");
  }
});
