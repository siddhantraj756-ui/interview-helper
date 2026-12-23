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
