'use strict';

const { test, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startTestServer, request, testToken, query, closeDb } = require('./helpers');
const { createCreditService } = require('../src/credits/service');
const { getPool, assertTestDatabase } = require('../src/db');
const { upsertUser, getActiveSubscription, toPublicUser } = require('../src/users/service');
const { resolveTestAuth } = require('../src/middleware/requireAuth');
const { resolveAuthFromToken } = require('../src/auth/resolveAuth');

let ctx, pack;
const account = (email = randomUUID() + '@opencluely.test') =>
  upsertUser({ loginSubject: 'test-subject:' + email, email });
const grant = (seconds, options = {}) => ({
  kind: 'grant', operationId: randomUUID(), sourceType: 'purchase', sourceId: randomUUID(),
  seconds, ...options,
});
const reserve = (seconds, operationId = randomUUID()) => ({ kind: 'reserve', seconds, operationId });
const settle = (kind, reservationId, seconds) => ({ kind, reservationId, seconds, operationId: randomUUID() });

before(async () => {
  assert.equal((await query(`SELECT * FROM plans WHERE code IN ('professional','trial')`)).rowCount, 0);
  const result = await query(`INSERT INTO plans(code,revision,name,price_paise,seconds,validity_days,enabled)
    VALUES ('professional',1,'Professional',100000,10800,60,true),('trial',1,'Trial',0,600,7,true)
    RETURNING id,code,seconds`);
  pack = result.rows.find(p => p.code === 'professional');
  ctx = await startTestServer();
});
after(async () => {
  if (ctx) await ctx.close();
  await closeDb();
});

async function reconcile(wallet, id, available, reserved = 0) {
  const balance = await wallet.balance(id);
  assert.deepEqual([balance.availableSeconds, balance.reservedSeconds], [available, reserved]);
  const { rows } = await query(`SELECT g.id FROM credit_grants g JOIN credit_ledger l ON l.grant_id=g.id
    WHERE g.user_id=$1 GROUP BY g.id HAVING SUM(l.available_delta)<>g.available_seconds
    OR SUM(l.reserved_delta)<>g.reserved_seconds`, [id]);
  assert.deepEqual(rows, []);
  const { rows: [totals] } = await query(`SELECT COALESCE(SUM(available_seconds),0)::int AS available,
    COALESCE(SUM(reserved_seconds),0)::int AS reserved FROM credit_grants WHERE user_id=$1`, [id]);
  assert.deepEqual(totals, { available, reserved });
}

test('isolated database guard and test auth outside tests', async () => {
  for (const url of ['postgresql://remote.invalid/main', 'postgresql://wallet_test:ab@127.0.0.1:5432/production',
    process.env.TEST_DATABASE_URL + '?host=remote.invalid']) {
    assert.throws(() => assertTestDatabase(url), /disposable/);
  }
  const token = testToken('blocked@opencluely.test');
  process.env.NODE_ENV = 'production';
  try {
    assert.equal(await resolveTestAuth(token), null);
    await assert.rejects(resolveAuthFromToken(token), { status: 401 });
  } finally { process.env.NODE_ENV = 'test'; }
});

test('sign-in grants no trial minutes and complimentary access stays independent of credits', async t => {
  const regular = randomUUID() + '@opencluely.test';
  const tester = randomUUID() + '@opencluely.test';
  const previous = process.env.FREE_ACCESS_EMAILS;
  t.after(() => {
    if (previous === undefined) delete process.env.FREE_ACCESS_EMAILS;
    else process.env.FREE_ACCESS_EMAILS = previous;
  });
  process.env.FREE_ACCESS_EMAILS = tester;
  // Even the enabled zero-price fixture must stay out of the paid catalogue.
  const catalogue = await require('../src/billing/service').plans();
  assert.ok(catalogue.some(plan => plan.id === pack.id));
  assert.ok(catalogue.every(plan => plan.amountPaise > 0 && plan.code !== 'trial'));
  for (const email of [regular, tester]) {
    const headers = { Authorization: 'Bearer ' + testToken(email) };
    for (let visit = 0; visit < 2; visit++) {
      const me = await request(ctx.port, 'GET', '/v1/me', { headers });
      assert.equal(me.status, 200);
      assert.equal(me.json.entitlements.complimentary, email === tester);
      assert.equal(me.json.entitlements.managedAi, email === tester);
      const wallet = await request(ctx.port, 'GET', '/v1/credits', { headers });
      assert.equal(wallet.status, 200);
      assert.equal(wallet.json.availableSeconds, 0);
    }
    const grants = await query('SELECT 1 FROM credit_grants g JOIN users u ON u.id=g.user_id WHERE u.email=$1', [email]);
    assert.equal(grants.rowCount, 0);
  }
});

test('legacy coverage begins at period start and stops at expiry even when active', async () => {
  const user = await account();
  const end = new Date(Date.now() + 60000);
  await query(`INSERT INTO subscriptions(user_id,plan_code,status,period_start,period_end)
    VALUES ($1,'legacy','active',$2,$3)`, [user.id, new Date(end.getTime() - 86400000), end]);
  const sub = await getActiveSubscription(user.id);
  for (const offset of [-1, 0, 1]) {
    const at = new Date(end.getTime() + offset);
    const expected = at < sub.period_end;
    const access = toPublicUser(user, sub, {}, +at).entitlements;
    assert.equal(access.managedAi, expected);
    assert.equal(access.managedSpeech, expected);
  }
  assert.equal(toPublicUser(user, sub, {}, +sub.period_start - 1).entitlements.managedAi, false);
  assert.equal(toPublicUser(user, sub, {}, +sub.period_start).entitlements.managedAi, true);
  await query("UPDATE subscriptions SET period_end=NOW() WHERE user_id=$1", [user.id]);
  assert.equal(await getActiveSubscription(user.id), null);
  for (const status of ['past_due', 'canceled']) {
    await query('UPDATE subscriptions SET status=$2 WHERE user_id=$1', [user.id, status]);
    assert.equal(toPublicUser(user, await getActiveSubscription(user.id)).entitlements.managedAi, false);
  }
  const tester = await account();
  process.env.FREE_ACCESS_EMAILS = tester.email;
  assert.equal(toPublicUser(tester, null).entitlements.complimentary, true);
  assert.equal(toPublicUser(await account(), null).entitlements.managedAi, false);
});

test('three-hour purchase, duplicate delivery and top-up reconcile to 12,600 seconds', async () => {
  const { id } = await account();
  const wallet = createCreditService();
  await reconcile(wallet, id, 0);
  const purchase = grant(pack.seconds, { planId: pack.id });
  const receipts = await Promise.all([purchase, purchase, { ...purchase, operationId: randomUUID() }]
    .map(op => wallet.apply(id, op)));
  assert.equal(receipts.filter(r => !r.duplicate).length, 1);
  await reconcile(wallet, id, 10800);
  await assert.rejects(wallet.apply(id, { ...purchase, seconds: 1 }), { code: 'OPERATION_CONFLICT' });
  await assert.rejects(wallet.apply((await account()).id, purchase), { code: 'SOURCE_CONFLICT' });
  for (const minutes of [45, 30, 75]) {
    const hold = reserve(minutes * 60);
    await wallet.apply(id, hold);
    const use = settle('consume', hold.operationId, hold.seconds);
    await wallet.apply(id, use);
    assert.equal((await wallet.apply(id, use)).duplicate, true);
  }
  await reconcile(wallet, id, 1800);
  await wallet.apply(id, grant(pack.seconds, { planId: pack.id }));
  await reconcile(wallet, id, 12600);
});

test('earliest expiry first, partial consumption and release, expired holds cannot return', async () => {
  const { id } = await account();
  let time = Date.UTC(2026, 0, 1);
  const wallet = createCreditService({ clock: () => new Date(time) });
  const late = await wallet.apply(id, grant(20));
  const early = await wallet.apply(id, grant(10, { expiresAt: new Date(time + 10000), sourceType: 'trial' }));
  const hold = await wallet.apply(id, reserve(15, 'first'));
  assert.deepEqual(hold.grantIds, [...early.grantIds, ...late.grantIds]);
  await wallet.apply(id, settle('consume', 'first', 3));
  await wallet.apply(id, settle('release', 'first', 2));
  await reconcile(wallet, id, 17, 10);
  time += 10000;
  await reconcile(wallet, id, 15, 5);
  await assert.rejects(wallet.apply(id, settle('release', 'first', 6)), { code: 'RESERVATION_INSUFFICIENT' });
  await wallet.apply(id, settle('release', 'first', 5));
  await reconcile(wallet, id, 20);
  assert.equal((await wallet.ledger(id)).entries.filter(e => e.kind === 'expire').length, 1);
});

test('concurrent reservations cannot overdraw or spend each other’s time', async () => {
  const { id } = await account();
  const wallet = createCreditService();
  const { grantIds: [grantId] } = await wallet.apply(id, grant(25));
  const results = await Promise.allSettled(['a', 'b', 'c'].map(key => wallet.apply(id, reserve(10, key))));
  const winners = ['a', 'b', 'c'].filter((key, i) => results[i].status === 'fulfilled');
  assert.equal(winners.length, 2);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'CREDITS_INSUFFICIENT');
  await assert.rejects(wallet.apply(id, settle('consume', winners[0], 11)), { code: 'RESERVATION_INSUFFICIENT' });
  const reverse = { kind: 'reverse', grantId, operationId: 'refund', seconds: 6 };
  await assert.rejects(wallet.apply(id, reverse), { code: 'CREDITS_INSUFFICIENT' });
  await wallet.apply(id, { ...reverse, seconds: 5 });
  await reconcile(wallet, id, 0, 20);
  await assert.rejects(query('DELETE FROM credit_ledger WHERE user_id=$1', [id]), /append-only/);
});

test('same-time grants keep issue order and corrections never edit history', async () => {
  const { id } = await account();
  const wallet = createCreditService({ clock: () => new Date('2026-01-01T00:00:00Z') });
  const first = await wallet.apply(id, grant(10));
  const second = await wallet.apply(id, grant(15));
  const hold = await wallet.apply(id, reserve(12, 'hold'));
  assert.deepEqual(hold.grantIds, [...first.grantIds, ...second.grantIds]);
  await wallet.apply(id, settle('consume', 'hold', 12));
  const correction = { kind: 'reverse', operationId: 'correction', grantId: second.grantIds[0], seconds: 4 };
  await wallet.apply(id, correction);
  assert.equal((await wallet.apply(id, correction)).duplicate, true);
  await assert.rejects(query('UPDATE credit_ledger SET available_delta=1 WHERE user_id=$1 AND kind=$2',
    [id, 'grant']), /append-only/);
  await reconcile(wallet, id, 9);
});

test('failed operations and outer transaction failure leave no partial entries', async () => {
  const { id } = await account();
  const wallet = createCreditService();
  for (const seconds of [0, -1, 1.5, 2147483648]) {
    await assert.rejects(wallet.apply(id, grant(seconds)), { code: 'INVALID_SECONDS' });
  }
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await wallet.apply(id, grant(42), client);
    await assert.rejects(client.query('SELECT 1/0'), { code: '22012' });
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
  await reconcile(wallet, id, 0);
  assert.deepEqual((await wallet.ledger(id)).entries, []);
});

test('owner-only read routes, no grant endpoint, bounded cursor pagination', async () => {
  const user = await account();
  const other = await account();
  const wallet = createCreditService();
  await wallet.apply(user.id, grant(100));
  await wallet.apply(user.id, reserve(12));
  const call = (path, actor, method = 'GET') => request(ctx.port, method, '/v1/credits' + path,
    { headers: actor ? { Authorization: 'Bearer ' + testToken(actor.email) } : {} });
  for (const route of ['', '/ledger']) assert.equal((await call(route)).status, 401);
  assert.equal((await call('/grant', user, 'POST')).status, 404);
  assert.equal((await call('', user)).json.availableSeconds, 88);
  assert.equal((await call('?userId=' + user.id, other)).json.availableSeconds, 0);
  assert.deepEqual((await call('/ledger?userId=' + user.id, other)).json.entries, []);
  const page = (await call('/ledger?limit=1', user)).json;
  assert.equal(page.entries[0].kind, 'reserve');
  const next = (await call('/ledger?before=' + page.nextCursor, user)).json;
  assert.equal(next.entries[0].kind, 'grant');
  assert.equal(next.nextCursor, null);
  for (const invalid of ['limit=0', 'limit=101', 'before=bad', 'before=9999999999999999999']) {
    assert.equal((await call('/ledger?' + invalid, user)).status, 400);
  }
});
