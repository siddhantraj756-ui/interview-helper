const { test } = require('node:test');
const assert = require('node:assert/strict');
const { verifyTarget } = require('../scripts/migrate');

const dev = 'br-rapid-band-awy6rxkp';
const prod = 'br-flat-morning-aw2u69z8';
const url = 'postgresql://example.invalid/db';
const railway = {
  RAILWAY_ENVIRONMENT_ID: '83ec2390-3118-480b-887a-04afc0e7b1d9',
  RAILWAY_ENVIRONMENT_NAME: 'production',
  RAILWAY_GIT_BRANCH: 'main',
};

test('local development refuses production and unexpected remote databases', () => {
  assert.equal(verifyTarget(dev, url, {}, () => 'dev'), 'Neon Dev');
  assert.throws(() => verifyTarget(prod, url, {}, () => 'dev'));
  assert.throws(() => verifyTarget(dev, url, {}, () => 'main'));
  assert.throws(() => verifyTarget(null, url, {}, () => 'dev'));
});

test('only the expected main deployment may migrate production', () => {
  assert.equal(verifyTarget(prod, url, railway), 'production');
  assert.throws(() => verifyTarget(dev, url, railway));
  for (const key of Object.keys(railway)) {
    assert.throws(() => verifyTarget(prod, url, { ...railway, [key]: 'dev' }));
    assert.throws(() => verifyTarget(prod, url, { ...railway, [key]: undefined }));
  }
});

test('pool checks the server branch before allowing application queries', async () => {
  const { verifyConnection } = require('../src/database-target');
  const client = branch => ({ async query(sql) {
    assert.equal(sql, "SELECT current_setting('neon.branch_id', true) AS branch");
    return { rows: [{ branch }] };
  } });
  assert.equal(await verifyConnection(client(dev), url, {}, () => 'dev'), 'Neon Dev');
  assert.equal(await verifyConnection(client(prod), url, railway), 'production');
  for (const [branch, env] of [[prod, {}], [dev, railway], [null, railway], ['unknown', {}],
    [dev, { NODE_ENV: 'production' }], [dev, { RAILWAY_GIT_BRANCH: 'main' }]]) {
    await assert.rejects(verifyConnection(client(branch), url, env, () => 'dev'), /refused/);
  }
  await assert.rejects(verifyConnection({query: async () => { throw Error('identity unavailable'); }}, url),
    /identity unavailable/);
});

test('a production deployment cannot use the disposable local PostgreSQL pool', async () => {
  const { ping, close } = require('../src/db');
  const previous = process.env.RAILWAY_ENVIRONMENT_NAME;
  process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
  try {
    await assert.rejects(ping(), /Database connection refused/);
  } finally {
    if (previous === undefined) delete process.env.RAILWAY_ENVIRONMENT_NAME;
    else process.env.RAILWAY_ENVIRONMENT_NAME = previous;
  }
  try {
    assert.equal((await ping()).database, 'opencluely_test');
  } finally {
    await close();
  }
});
