'use strict';
const { query } = require('../db');
const { getActiveSubscription, toPublicUser } = require('../users/service');
const { isRazorpayConfigured } = require('../billing/razorpay');
const revocations = new (require('events').EventEmitter)();
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function managedAccess(auth, headers) {
  const { user, profile } = auth;
  const sub = await getActiveSubscription(user.id);
  const me = toPublicUser(user, sub, profile);
  const id = headers['x-usage-session'];
  const device = headers['x-session-device'];
  let until = auth.expiresAt || Infinity;
  if (me.entitlements.managedAi && !me.entitlements.complimentary) {
    until = Math.min(until, +sub.period_end);
  }
  if (!me.entitlements.managedAi && isRazorpayConfigured() && uuid.test(id) && uuid.test(device)) {
    const { rows: [lease] } = await query(
      `SELECT authorized_until FROM usage_sessions
       WHERE user_id=$1 AND id=$2 AND device_id=$3 AND status='active'
       AND confirmed_at <= clock_timestamp() AND authorized_until > clock_timestamp()`,
      [user.id, id, device]);
    if (lease) {
      until = Math.min(until, +lease.authorized_until);
      me.entitlements.managedAi = me.entitlements.managedSpeech = true;
      me.lease = id;
    }
  }
  if (until <= Date.now()) me.entitlements.managedAi = me.entitlements.managedSpeech = false;
  return { ...me, until };
}

// Never extend an open stream across a different paid session.
function monitor(auth, headers, initial, stop, renew) {
  let closed = false, checking = false, deadline;
  const expire = () => { if (!closed) { dispose(); stop(); } };
  function arm(until) {
    clearTimeout(deadline);
    if (Number.isFinite(until)) deadline = setTimeout(expire, Math.min(2147483647, Math.max(0, until - Date.now())));
  }
  const timer = setInterval(async () => {
    if (closed || checking) return;
    checking = true;
    try {
      const { rows: [user] } = await query('SELECT * FROM users WHERE id=$1', [auth.user.id]);
      if (user?.status !== 'active') return expire();
      if (auth.loginId) auth.expiresAt = await require('../auth/renewal').checkLogin(auth.loginId, auth.subject);
      const current = await managedAccess({ ...auth, user }, headers);
      if (!current.entitlements.managedAi || current.lease !== initial.lease) return expire();
      if (!closed) { arm(current.until); renew?.(); }
    } catch { expire(); }
    finally { checking = false; }
  }, 2000);
  if (initial.lease) revocations.once(initial.lease, expire);
  function dispose() {
    if (initial.lease) revocations.off(initial.lease, expire);
    closed = true;
    clearInterval(timer);
    clearTimeout(deadline);
  }
  arm(initial.until);
  return dispose;
}
module.exports = { managedAccess, monitor, revoke: id => revocations.emit(id) };
