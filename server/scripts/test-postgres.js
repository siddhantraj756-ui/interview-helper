'use strict';

// Own the entire database lifecycle. No fallback to a developer or hosted DB.
const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { Pool } = require('pg');
const assert = require('node:assert/strict');
const { assertTestDatabase } = require('../src/db');
const { migrate } = require('./migrate');

async function prepare(connectionString, upgrade) {
  assertTestDatabase(connectionString);
  const pool = new Pool({ connectionString });
  try {
    const { rows: [target] } = await pool.query('SELECT current_database() AS db, current_user AS role');
    assert.equal(target.db, new URL(connectionString).pathname.slice(1));
    assert.equal(target.role, 'wallet_test');
    if (upgrade) {
      await migrate(pool, '003_webhook_signature_valid.sql');
      await pool.query(`INSERT INTO users(login_subject) VALUES ('existing-account')`);
    }
    await Promise.all([migrate(pool), migrate(pool)]);
    // Migrations never publish offers or roles.
    const { rows: [seeded] } = await pool.query(`SELECT (SELECT count(*) FROM plans)::int AS plans,
      (SELECT count(*) FROM admin_roles)::int AS roles`);
    assert.deepEqual(seeded, { plans: 0, roles: 0 });
    if (upgrade) {
      await migrate(pool);
      const { rows } = await pool.query(`SELECT available_seconds FROM credit_wallets w
        JOIN users u ON u.id=w.user_id WHERE login_subject='existing-account'`);
      assert.deepEqual(rows, [{ available_seconds: 0 }]);
    }
  } finally {
    await pool.end();
  }
}

async function run() {
  const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
  const password = randomBytes(24).toString('hex');
  const name = 'opencluely-test-' + randomBytes(6).toString('hex');
  const container = execFileSync('docker', ['run', '-d', '--rm', '--name', name,
    '-p', '127.0.0.1::5432', '-e', 'POSTGRES_USER=wallet_test', '-e', 'POSTGRES_PASSWORD',
    '-e', 'POSTGRES_DB=opencluely_test', 'postgres:16-alpine'],
  { env: { ...process.env, POSTGRES_PASSWORD: password }, encoding: 'utf8' }).trim();
  try {
    const address = docker('port', container, '5432/tcp');
    assert.match(address, /^127\.0\.0\.1:\d+$/);
    for (let i = 0; i < 60; i++) {
      try {
        docker('exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'wallet_test', '-d', 'opencluely_test');
        break;
      } catch (err) {
        if (i === 59) throw err;
        await wait(500);
      }
    }
    docker('exec', container, 'createdb', '-U', 'wallet_test', 'opencluely_test_upgrade');
    const url = 'postgresql://wallet_test:' + password + '@' + address + '/opencluely_test';
    await prepare(url + '_upgrade', true);
    await prepare(url, false);
    const env = { NODE_ENV: 'test', TEST_DATABASE_URL: url, DATABASE_URL: url,
      DESKTOP_SESSION_SECRET: randomBytes(32).toString('hex') };
    for (const key of ['PATH', 'SystemRoot', 'HOME', 'TEMP', 'TMP', 'TMPDIR', 'USERPROFILE']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const endurance = ['--accelerated','--realtime','--smoke'].find(flag => process.argv.includes(flag));
    if (endurance) {
      const path = require('node:path');
      execFileSync(process.execPath, [path.join(__dirname, 'endurance.js'), endurance],
        { env, stdio:'inherit', cwd:path.resolve(__dirname,'../..'), timeout: 11000 * 1000 });
      return;
    }
    if (process.argv.includes('--admin-ui') || process.argv.includes('--desktop-session')) {
      const path = require('node:path');
      const root = path.resolve(__dirname, '../..');
      const preview = process.argv.includes('--admin-ui') ? 'admin-ui.js' : 'preview-session.js';
      execFileSync(require(path.join(root, 'node_modules/electron')), [path.join(__dirname, preview)],
        { env: { ...process.env, ...env }, cwd: root, stdio: 'inherit', timeout: 120000 });
      return;
    }
    if (process.argv.includes('--admin-preview')) {
      execFileSync(process.execPath, [require('node:path').join(__dirname, 'preview-admin.js')],
        { env: { ...env, ADMIN_PREVIEW_MINUTES: process.env.ADMIN_PREVIEW_MINUTES || '20' }, stdio: 'inherit' });
      return;
    }
    const files = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
    execFileSync(process.execPath, ['--test', '--test-concurrency=1', ...(files.length ? files : ['test'])],
      { env, stdio: 'inherit', cwd: require('node:path').join(__dirname, '..') });
  } finally {
    docker('rm', '-f', container);
  }
}

run().catch(err => { console.error(err.message); process.exitCode = 1; });
