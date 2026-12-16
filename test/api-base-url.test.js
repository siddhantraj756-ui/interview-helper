const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  resolveApiBaseUrl,
  isLoopbackApiUrl,
  normalizeApiUrl,
} = require('../src/core/api-base-url');

describe('api-base-url', () => {
  it('detects loopback hosts', () => {
    assert.equal(isLoopbackApiUrl('http://127.0.0.1:8787'), true);
    assert.equal(isLoopbackApiUrl('http://localhost:8787'), true);
    assert.equal(isLoopbackApiUrl('https://interview-helper.example.com'), false);
  });

  it('packaged: baked wins over loopback env', () => {
    const url = resolveApiBaseUrl({
      isPackaged: true,
      envUrl: 'http://127.0.0.1:8787',
      bakedUrl: 'https://api.example.com',
    });
    assert.equal(url, 'https://api.example.com');
  });

  it('packaged: non-loopback env is kept when baked missing', () => {
    const url = resolveApiBaseUrl({
      isPackaged: true,
      envUrl: 'https://custom.example.com/',
      bakedUrl: '',
    });
    assert.equal(url, 'https://custom.example.com');
  });

  it('dev: env wins over baked', () => {
    const url = resolveApiBaseUrl({
      isPackaged: false,
      envUrl: 'http://127.0.0.1:8787',
      bakedUrl: 'https://api.example.com',
    });
    assert.equal(url, 'http://127.0.0.1:8787');
  });

  it('normalizes trailing slash', () => {
    assert.equal(normalizeApiUrl('https://api.example.com/'), 'https://api.example.com');
  });
});
