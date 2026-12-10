const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { startTestServer, request, closeDb, query } = require('./helpers');

describe('auth handoff poll', () => {
  let ctx;

  before(async () => {
    ctx = await startTestServer();
  });

  after(async () => {
    if (ctx) await ctx.close();
    await closeDb();
  });

  it('create → ready → consumed', async () => {
    const state = crypto.randomUUID();
    const fakeToken = `handoff-token-${state}`;

    const pending = await request(ctx.port, 'GET', `/auth/desktop/poll/${state}`);
    assert.equal(pending.status, 200);
    assert.equal(pending.json.status, 'pending');

    const created = await request(ctx.port, 'POST', '/auth/desktop/handoff', {
      body: { token: fakeToken, state },
    });
    assert.equal(created.status, 200);
    assert.equal(created.json.code, state);

    const ready = await request(ctx.port, 'GET', `/auth/desktop/poll/${state}`);
    assert.equal(ready.status, 200);
    assert.equal(ready.json.status, 'ready');
    assert.equal(ready.json.token, fakeToken);

    const again = await request(ctx.port, 'GET', `/auth/desktop/poll/${state}`);
    assert.equal(again.status, 200);
    assert.equal(again.json.status, 'consumed');

    await query(`DELETE FROM auth_handoffs WHERE code = $1::uuid`, [state]);
  });
});
