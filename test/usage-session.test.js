'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { UsageSession } = require('../src/services/usage-session');

function fixture(t) {
  let time = 0;
  let fail = false;
  const calls = [];
  const session = new UsageSession({
    clock: () => time, token: () => 'test', base: () => 'http://localhost',
    request: async (method, url, opts) => {
      calls.push({ method, url, ...opts });
      if (fail) throw Error('offline');
      const ended = url.endsWith('/end');
      return { ok: true, body: {
        serverTime: new Date(time).toISOString(), availableSeconds: ended ? 87 : 60,
        session: { id: 'local', status: ended ? 'ended' : 'active', revision: 1,
          consumedSeconds: ended ? 3 : 0, confirmedAt: new Date(0).toISOString(),
          reservedSeconds: ended ? 0 : 30, owned: true,
          authorizedUntil: ended ? null : new Date(30000).toISOString() },
      } };
    },
  });
  t.after(() => session.reset());
  return { session, calls, advance: n => { time += n; }, offline: value => { fail = value; } };
}

test('display counts the unspent hold once and refreshing never resets elapsed time', async t => {
  const x = fixture(t);
  assert.equal((await x.session.send('start')).remainingSeconds, 90);
  x.advance(3000);
  assert.equal(x.session.snapshot().remainingSeconds, 87);
  assert.equal((await x.session.send('current')).elapsedSeconds, 3);
  assert.equal(x.session.snapshot().remainingSeconds, 87);
  await x.session.stop();
  assert.ok(x.calls.at(-1).url.endsWith('/end'));
  assert.equal(x.session.snapshot().remainingSeconds, undefined);
});

test('offline retry reuses the start UUID and failed pauses prevent implicit renewal', async t => {
  const x = fixture(t);
  x.offline(true);
  assert.equal((await x.session.send('start')).error, 'CONNECTION_LOST');
  x.offline(false);
  await x.session.send('start');
  assert.equal(x.calls[0].bodyObj.id, x.calls[1].bodyObj.id);
  x.offline(true);
  await x.session.send('pause');
  x.offline(false);
  assert.equal((await x.session.send('current')).error, 'STOP_UNCONFIRMED');
  await x.session.send('heartbeat');
  assert.equal(x.calls.length, 4);
  x.advance(3600000);
  assert.equal(x.session.snapshot().expired, true);
  assert.equal(x.session.snapshot().remainingSeconds, 60);
});

test('switching accounts clears balances and invalidates queued actions', async t => {
  const x = fixture(t);
  await x.session.send('start');
  const pending = x.session.send('heartbeat');
  x.session.reset();
  assert.equal((await pending).error, 'AUTH_REQUIRED');
  assert.equal(x.calls.length, 1);
  assert.equal(x.session.snapshot().status, undefined);
});

test('a failed balance read preserves the active lease and heartbeat timer', async t => {
  const x = fixture(t);
  await x.session.send('start');
  const timer = x.session.timer;
  x.offline(true);
  assert.equal((await x.session.send('current')).error, 'REFRESH_FAILED');
  assert.equal(x.session.snapshot().managed, true);
  assert.equal(x.session.timer, timer);
  x.offline(false);
  assert.equal((await x.session.send('heartbeat')).managed,true);
});

test('lost heartbeat is retried once with the same revision and device', async t => {
  const x = fixture(t);
  await x.session.send('start');
  x.offline(true);
  assert.equal((await x.session.send('heartbeat')).error,'CONNECTION_LOST');
  assert.equal(x.calls.length,3);
  assert.deepEqual(x.calls[1],x.calls[2]);
  assert.equal(x.session.snapshot().managed,false);
  assert.equal(x.session.snapshot().requireChoice,true);
});
