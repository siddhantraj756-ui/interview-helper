'use strict';

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createApp } = require('../src/app');
const {
  compareSemver,
  evaluateClientVersion,
} = require('../src/config/app-version');

const originalEnv = { ...process.env };
afterEach(() => {
  for (const key of ['MIN_CLIENT_VERSION', 'APP_LATEST_VERSION']) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
});

describe('app-version policy', () => {
  it('compares semver', () => {
    assert.equal(compareSemver('1.0.26', '1.0.27'), -1);
    assert.equal(compareSemver('1.0.27', '1.0.26'), 1);
    assert.equal(compareSemver('v1.0.26', '1.0.26'), 0);
  });

  it('marks hard when below MIN_CLIENT_VERSION', () => {
    process.env.MIN_CLIENT_VERSION = '1.0.27';
    delete process.env.APP_LATEST_VERSION;
    const result = evaluateClientVersion('1.0.26');
    assert.equal(result.updateRequired, 'hard');
    assert.equal(result.minimumVersion, '1.0.27');
  });

  it('marks soft when below APP_LATEST_VERSION but above minimum', () => {
    process.env.MIN_CLIENT_VERSION = '1.0.20';
    process.env.APP_LATEST_VERSION = '1.0.27';
    const result = evaluateClientVersion('1.0.26');
    assert.equal(result.updateRequired, 'soft');
  });

  it('marks none when current is latest', () => {
    process.env.MIN_CLIENT_VERSION = '1.0.20';
    process.env.APP_LATEST_VERSION = '1.0.26';
    const result = evaluateClientVersion('1.0.26');
    assert.equal(result.updateRequired, 'none');
  });
});

describe('version policy HTTP routes', () => {
  async function localApi(t) {
    const server = createApp().listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    return (route, headers = {}) => fetch(`http://127.0.0.1:${server.address().port}${route}`, {
      headers: { connection: 'close', ...headers },
    });
  }

  it('keeps legacy clients compatible until an explicit minimum is enabled', async t => {
    const get = await localApi(t);
    delete process.env.MIN_CLIENT_VERSION;
    process.env.APP_LATEST_VERSION = '1.0.27';
    const version = await get('/v1/app/version?current=1.0.26');
    assert.equal((await version.json()).updateRequired, 'soft');
    for (const route of ['/v1/ai/status', '/v1/speech/status']) {
      // Reaching authentication (no token) means version enforcement allowed the request.
      assert.equal((await get(route)).status, 401);
    }
  });

  it('returns 426 for old or missing versions on managed routes only', async t => {
    const get = await localApi(t);
    process.env.MIN_CLIENT_VERSION = '1.0.27';
    delete process.env.APP_LATEST_VERSION;
    const version = await get('/v1/app/version?current=1.0.26');
    assert.equal(version.status, 200);
    assert.equal((await version.json()).updateRequired, 'hard');
    assert.equal((await get('/v1/me')).status, 401);
    for (const route of ['/v1/ai/status', '/v1/speech/status']) {
      for (const version of [null, '1.0.26', '99-invalid']) {
        const res = await get(route, version ? { 'X-OpenCluely-Version': version } : {});
        assert.equal(res.status, 426);
        const body = await res.json();
        assert.equal(body.error, 'CLIENT_UPDATE_REQUIRED');
        assert.equal(body.minimumVersion, '1.0.27');
        assert.equal(body.updateRequired, 'hard');
      }
      assert.equal((await get(route, { 'X-OpenCluely-Version': '1.0.27' })).status, 401);
      assert.equal((await get(route, { 'X-Client-Version': '1.0.28' })).status, 401);
    }
  });
});
