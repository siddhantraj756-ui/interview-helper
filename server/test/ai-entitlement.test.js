const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const {
  testToken,
  startTestServer,
  request,
  cleanupTestUser,
  closeDb,
} = require('./helpers');

const FREE = 'entitled-free@opencluely.test';
const BLOCKED = 'blocked-user@opencluely.test';

describe('managed AI entitlement HTTP', () => {
  let ctx;
  let previousFree;

  before(async () => {
    previousFree = process.env.FREE_ACCESS_EMAILS;
    process.env.FREE_ACCESS_EMAILS = FREE;
    await cleanupTestUser(FREE);
    await cleanupTestUser(BLOCKED);
    ctx = await startTestServer();
  });

  after(async () => {
    if (ctx) await ctx.close();
    await cleanupTestUser(FREE);
    await cleanupTestUser(BLOCKED);
    process.env.FREE_ACCESS_EMAILS = previousFree;
    await closeDb();
  });

  it('returns ENTITLEMENT_REQUIRED for non-subscriber', async () => {
    const res = await request(ctx.port, 'POST', '/v1/ai/responses', {
      headers: { Authorization: `Bearer ${testToken(BLOCKED)}` },
      body: { text: 'hello', skill: 'interview' },
    });
    assert.equal(res.status, 403);
    assert.equal(res.json?.error, 'ENTITLEMENT_REQUIRED');
  });

  it('returns ENTITLEMENT_REQUIRED for speech sessions without plan', async () => {
    const res = await request(ctx.port, 'POST', '/v1/speech/sessions', {
      headers: { Authorization: `Bearer ${testToken(BLOCKED)}` },
      body: { skill: 'interview', autoRespond: false },
    });
    assert.equal(res.status, 403);
    assert.equal(res.json?.error, 'ENTITLEMENT_REQUIRED');
  });

  it('lets free-access users pass entitlement on /v1/ai/status', async () => {
    const res = await request(ctx.port, 'GET', '/v1/ai/status', {
      headers: { Authorization: `Bearer ${testToken(FREE)}` },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json?.entitlements?.managedAi, true);
    assert.equal(res.json?.entitlements?.complimentary, true);
  });
});
