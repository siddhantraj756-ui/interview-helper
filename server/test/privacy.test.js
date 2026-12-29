const { test } = require('node:test');
const assert = require('node:assert/strict');
const { inspect } = require('node:util');
const { startTestServer, request, testToken, query, closeDb, cleanupTestUser } = require('./helpers');

test('malformed body and failed managed requests keep private data out of errors and logs', async t => {
  const email = 'privacy-fixture@opencluely.test';
  const marker = 'PRIVATE_FIXTURE_57492';
  const image = Buffer.from(marker).toString('base64');
  const token = testToken(email);
  process.env.FREE_ACCESS_EMAILS = email;
  process.env.OPENAI_API_KEY = marker;
  process.env.GEMINI_PAID_API_KEY = marker;
  const ctx = await startTestServer();
  t.after(async () => {
    await ctx.close();
    await query('DELETE FROM provider_usage WHERE user_id IN (SELECT id FROM users WHERE email=$1)', [email]);
    await cleanupTestUser(email);
    await closeDb();
  });
  const logs = [], calls = [];
  for (const level of ['error', 'warn', 'log', 'info']) {
    t.mock.method(console, level, (...args) => logs.push(inspect(args)));
  }
  t.mock.method(global, 'fetch', async (url, options) => {
    calls.push({ url, ...options });
    return new Response(JSON.stringify({ error: { message: marker } }), { status: 503 });
  });
  const post = body => request(ctx.port, 'POST', '/v1/ai/responses', {
    headers: { Authorization: 'Bearer ' + token }, body
  });
  const invalid = await post(Buffer.from(marker + '{'));
  assert.equal(invalid.status, 400);
  const failed = await post({ text: marker, prompt: marker, history: [{ role: 'user', content: marker }],
    imageBase64: image, mimeType: 'image/png' });
  assert.match(failed.raw, /PROVIDER_ERROR/);
  assert.deepEqual(calls.map(c => new URL(c.url).origin),
    ['https://api.openai.com', 'https://generativelanguage.googleapis.com']);
  assert.equal(calls[1].headers['x-goog-api-key'], marker);
  for (const c of calls) {
    assert.ok(!c.url.includes(marker));
    assert.ok(c.body.includes(marker) && c.body.includes(image));
  }
  for (const value of [marker, image, token]) {
    assert.ok(![...logs, invalid.raw, failed.raw].join('').includes(value));
  }
});

test('managed AI budgets are per user, bound concurrency and reset at 60 seconds', () => {
  const { acquire } = require('../src/usage/limits');
  const start = () => acquire('fixture', 0);
  const releases = [start(), start(), start()];
  assert.throws(start, { status: 429 });
  releases.forEach(release => release());
  for (let i = 3; i < 30; i++) start()();
  assert.throws(() => acquire('fixture', 59999), { status: 429 });
  acquire('other', 59999)();
  acquire('fixture', 60000)();
});
