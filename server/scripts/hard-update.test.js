'use strict';

// Run from the repo root with npm run test:hard-update. This exercises both
// packages without loading either .env file or contacting external services.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const WebSocket = require('ws');
const AppUpdateService = require('../../src/services/app-update.service');
const CloudSpeechClient = require('../../src/services/cloud-speech.client');
const { signDesktopSession } = require('../src/auth/desktop-session');
const { version } = require('../../package.json');

const previous = '1.0.30';
const minimum = '1.0.31';

test('cloud speech before and after the mandatory desktop upgrade', { timeout: 30000 }, async t => {
  Object.assign(process.env, {
    AZURE_SPEECH_KEY: 'local-test',
    AZURE_SPEECH_REGION: 'local-test',
    DESKTOP_SESSION_SECRET: 'local-test',
    APP_LATEST_VERSION: minimum,
    MIN_CLIENT_VERSION: '1.0.27',
  });
  const users = require('../src/users/service');
  t.mock.method(users, 'upsertUser', async ({ email }) => ({ id: 'local-user', email }));
  t.mock.method(users, 'getActiveSubscription', async () => ({
    status: 'active', period_start: new Date(Date.now() - 60000), period_end: new Date(Date.now() + 60000),
  }));
  t.mock.method(require('../src/speech/azure-recognizer'), 'createAzureRecognizer', () => ({
    start() {}, stop() {}, write() {},
  }));
  // This compatibility test has synthetic users and no database.
  t.mock.method(require('../src/db'), 'query', async (sql, args) => {
    assert.match(sql, /public\.claim_request/);
    assert.match(args[0], /^speech:/);
    return { rows: [{ accepted: true }] };
  });
  const attempts = [];
  t.mock.method(require('../src/usage/meter'), 'meter', ({ userId }, provider) => ({
    start() { attempts.push([userId, provider]); },
    audio() {},
    finish() {},
  }));
  const { createApp } = require('../src/app');
  const { attachSpeechWebSocket } = require('../src/speech/ws');
  const server = createApp().listen(0, '127.0.0.1');
  const wss = attachSpeechWebSocket(server);
  t.after(() => {
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    server.close();
  });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.PUBLIC_API_URL = base;
  const token = signDesktopSession({ subject: 'test', email: 'test@example.com' });
  const getApiBaseUrl = () => base;
  const desktop = current => new AppUpdateService({
    getApiBaseUrl, electron: { app: { getVersion: () => current, isPackaged: false } },
  });
  const old = desktop(previous);
  const updated = desktop(version);
  const speech = new CloudSpeechClient({
    getApiBaseUrl,
    getAccessToken: () => token,
    onUpdateRequired: policy => updated.applyRequiredUpdate(policy),
  });

  const createOldSession = () => fetch(base + '/v1/speech/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'X-OpenCluely-Version': previous,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ autoRespond: false }),
  });
  const legacyUrl = async () => {
    const response = await createOldSession();
    assert.equal(response.status, 201);
    const { wsUrl, sessionId } = await response.json();
    return `${wsUrl}?sessionId=${sessionId}&token=${encodeURIComponent(token)}`;
  };

  await t.test('a soft prompt keeps the previous build working', async () => {
    assert.equal((await old.check()).updateRequired, 'soft');
    const ws = new WebSocket(await legacyUrl());
    await once(ws, 'open');
    ws.close();
    await once(ws, 'close');
  });

  await t.test('raising the minimum blocks the old app and pending legacy sockets', async () => {
    const pending = await legacyUrl();
    process.env.MIN_CLIENT_VERSION = minimum;
    assert.equal((await old.check()).updateRequired, 'hard');
    assert.ok(old.getHardBlockMessage());
    const response = await createOldSession();
    assert.equal(response.status, 426);
    const policy = await response.json();
    assert.equal(policy.minimumVersion, minimum);
    assert.equal(policy.error, 'CLIENT_UPDATE_REQUIRED');
    for (const [headers, status] of [
      [{}, 426],
      [{ 'X-OpenCluely-Version': previous }, 426],
      // Claiming the new version cannot re-enable a URL token.
      [{ 'X-OpenCluely-Version': version }, 401],
      [{ 'X-OpenCluely-Version': version, Authorization: 'Bearer ' + token }, 401],
    ]) {
      const socket = new WebSocket(pending, { headers });
      const [, rejected] = await once(socket, 'unexpected-response');
      rejected.resume();
      assert.equal(rejected.statusCode, status);
    }
  });

  await t.test('the new desktop connects with headers and no URL token', async () => {
    assert.equal((await updated.check()).updateRequired, 'none');
    const handshake = once(server, 'upgrade');
    await speech.startSession({ autoRespond: false });
    const [req] = await handshake;
    assert.equal(req.url, '/v1/speech/ws?sessionId=' + speech.sessionId);
    assert.equal(req.headers.authorization, 'Bearer ' + token);
    assert.equal(req.headers['x-opencluely-version'], version);
    assert.equal(speech.isRecording, true);
    await speech.stopSession({ flush: false });
  });

  await t.test('a minimum raised between POST and WebSocket immediately blocks the app', async () => {
    server.prependOnceListener('upgrade', () => { process.env.MIN_CLIENT_VERSION = '99.0.0'; });
    await assert.rejects(speech.startSession({ autoRespond: false }), {
      code: 'CLIENT_UPDATE_REQUIRED', status: 426,
    });
    assert.equal(speech.isAudioPipelineArmed(), false);
    assert.equal(updated.isHardRequired(), true);
    assert.equal(updated.getStatus().minimumVersion, '99.0.0');
  });

  await t.test('reverting the minimum restores compatibility on the next check', async () => {
    process.env.MIN_CLIENT_VERSION = '1.0.27';
    assert.equal((await updated.check()).updateRequired, 'none');
    assert.equal((await old.check()).updateRequired, 'soft');
    assert.equal(old.getHardBlockMessage(), null);
  });
  assert.deepEqual(attempts, [['local-user', 'azure'], ['local-user', 'azure']]);
  await t.test('speech rejects a message over the one MiB limit', async () => {
    const ws = new WebSocket(await legacyUrl());
    await once(ws, 'open');
    const closed = once(ws, 'close');
    ws.send(Buffer.alloc(1024 * 1024 + 1));
    assert.equal((await closed)[0], 1009);
  });
});
