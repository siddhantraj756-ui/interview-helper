const { test } = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const { PassThrough } = require('node:stream');
const { OpenAIProvider } = require('../src/services/openai.provider');
const marker = 'PRIVATE_FIXTURE_57263';

test('desktop diagnostic formatter omits private metadata and exception details', () => {
  const { logger } = require('../src/core/logger');
  const meta = Object.fromEntries(['token', 'resume', 'prompt', 'transcript', 'audio', 'screenshot',
    'stack', 'rawResponse', 'error', 'state', 'email'].map(name => [name, marker]));
  for (const flags of [{}, { rejection: true }, { exception: true }]) {
    const info = logger.format.transform({ ...meta, ...flags, level: 'error', statusCode: 503,
      message: Object.keys(flags).length ? marker : 'Request failed' });
    const line = info[Symbol.for('message')];
    assert.match(line, /503/);
    assert.ok(!line.includes(marker));
  }
});

test('personal OpenAI and both Gemini transports use only their own header and hide provider errors', async t => {
  const calls = [];
  const openai = new OpenAIProvider({fetchImpl: async (url, opts) => {
    calls.push([url, opts]);
    return new Response(JSON.stringify({error: {message: marker}}), {status: 401});
  }});
  const check = e => !e.message.includes(marker) && e.message.includes('401');
  await assert.rejects(openai.generate({apiKey: marker, text: 'test'}), check);
  t.mock.method(https, 'request', (url, opts, respond) => {
    calls.push([url, opts]);
    const req = new PassThrough();
    req.on('finish', () => {
      const res = new PassThrough();
      res.statusCode = 401;
      respond(res);
      res.end(marker);
    });
    return req;
  });
  const gemini = require('../src/services/llm.service');
  await assert.rejects(gemini._streamRequestForModel({}, 'fixture', marker, () => {}), check);
  await assert.rejects(gemini._executeAlternativeRequestForModel({}, 'fixture', marker), check);
  assert.equal(calls.length, 3);
  calls.forEach(([url, opts], i) => {
    assert.equal(new URL(url).origin, i ? 'https://generativelanguage.googleapis.com' : 'https://api.openai.com');
    assert.ok(!url.includes(marker));
    assert.equal(i ? opts.headers['x-goog-api-key'] : opts.headers.Authorization, i ? marker : 'Bearer ' + marker);
  });
});
test('public artifact guard catches private files, credentials and key material', () => {
  const { sensitive } = require('../scripts/check-public-artifacts');
  for (const name of ['server/src/app.js', 'src/.env.local', 'run.log', 'client.pem']) {
    assert.ok(sensitive(name, Buffer.alloc(0)));
  }
  const pem = '-----BEGIN PRIVATE KEY-----\n';
  assert.ok(!sensitive('README.md', Buffer.from(pem + 'Kh9NV...')));
  for (const value of [pem + 'A'.repeat(64), 'postgres://user:password@localhost/example',
    'AIza' + 'x'.repeat(35), 'sk-proj-' + 'x'.repeat(48), marker]) {
    assert.ok(sensitive('bundle.js', Buffer.from(value), [marker]));
  }
  assert.ok(!sensitive('bundle.js', Buffer.from('https://api.example.test')));
});
