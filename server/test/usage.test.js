const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const {
  testToken,
  startTestServer,
  request,
  cleanupTestUser,
  setUsage,
  closeDb,
  query,
} = require('./helpers');
const { assertWithinLimit, getMonthlyLimit } = require('../src/usage/service');
const { upsertUser } = require('../src/users/service');

const EMAIL = 'usage-limit@opencluely.test';

describe('usage limit', () => {
  let ctx;

  before(async () => {
    process.env.FREE_ACCESS_EMAILS = EMAIL;
    process.env.MANAGED_MONTHLY_REQUEST_LIMIT = '5';
    await cleanupTestUser(EMAIL);
    ctx = await startTestServer();
  });

  after(async () => {
    if (ctx) await ctx.close();
    await cleanupTestUser(EMAIL);
    await closeDb();
  });

  it('assertWithinLimit throws CREDITS_INSUFFICIENT at cap', async () => {
    const user = await upsertUser({
      loginSubject: `test-subject:${EMAIL}`,
      email: EMAIL,
    });
    const limit = getMonthlyLimit();
    await setUsage(user.id, limit);

    await assert.rejects(
      () => assertWithinLimit(user.id),
      (err) => {
        assert.equal(err.code, 'CREDITS_INSUFFICIENT');
        assert.equal(err.status, 429);
        return true;
      }
    );
  });

  it('POST /v1/ai/responses returns 429 when over limit', async () => {
    const user = await upsertUser({
      loginSubject: `test-subject:${EMAIL}`,
      email: EMAIL,
    });
    await setUsage(user.id, getMonthlyLimit());

    const res = await request(ctx.port, 'POST', '/v1/ai/responses', {
      headers: { Authorization: `Bearer ${testToken(EMAIL)}` },
      body: { text: 'hello', skill: 'interview' },
    });

    assert.equal(res.status, 429);
    assert.equal(res.json?.error, 'CREDITS_INSUFFICIENT');
  });

  it('assertWithinLimit allows requests under the cap', async () => {
    const user = await upsertUser({
      loginSubject: `test-subject:${EMAIL}`,
      email: EMAIL,
    });
    await setUsage(user.id, 0);
    const usage = await assertWithinLimit(user.id);
    assert.ok(usage.remaining > 0);
  });
});
