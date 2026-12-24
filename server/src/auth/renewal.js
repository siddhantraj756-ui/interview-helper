'use strict';
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { query } = require('../db');
const { signDesktopSession, verifyDesktopSession } = require('./desktop-session');
const { getClerkClient, getClerkUserProfile } = require('./clerk');
const digest = secret => createHash('sha256').update(secret).digest('hex');
const valid = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
function denied() {
  throw Object.assign(Error('Sign in again'), { status:401, code:'AUTH_REQUIRED' });
}

function issue(identity, loginId) {
  const token = signDesktopSession({ ...identity, loginId });
  return { token, expiresAt: verifyDesktopSession(token).expiresAt };
}

async function enroll(token) {
  const identity = verifyDesktopSession(token);
  if (!identity.sessionId || identity.loginId) return {token};
  const id = randomUUID();
  const refreshToken = randomBytes(32).toString('base64url');
  const result = issue(identity,id);
  await query('DELETE FROM desktop_logins WHERE expires_at <= now()');
  await query(`INSERT INTO desktop_logins(id,subject,clerk_session,digest,access_until,expires_at)
    VALUES ($1,$2,$3,$4,$5,now()+interval '30 days')`,
    [id,identity.subject,identity.sessionId,digest(refreshToken),new Date(result.expiresAt)]);
  return {...result,refreshToken};
}

async function revoke(secret) {
  if (valid(secret)) await query('DELETE FROM desktop_logins WHERE digest=$1 OR previous_digest=$1',[digest(secret)]);
}

async function checkLogin(id, subject) {
  const { rows:[row] } = await query(`SELECT least(access_until,expires_at) AS deadline
    FROM desktop_logins WHERE id=$1 AND subject=$2 AND expires_at>now() AND access_until>now()`,[id,subject]);
  if (!row) denied();
  return +row.deadline;
}

async function renew(secret,next) {
  if (!valid(secret) || !valid(next) || secret === next) denied();
  const oldHash = digest(secret), nextHash = digest(next);
  // The client durably stages its replacement before requesting rotation.
  // A lost response can only be recovered with the exact same pair.
  const { rows:[row] } = await query(`SELECT d.*,u.status,u.email FROM desktop_logins d
    LEFT JOIN users u ON u.login_subject=d.subject WHERE d.expires_at>now()
    AND (d.digest=$1 OR (d.previous_digest=$1 AND d.digest=$2))`,[oldHash,nextHash]);
  if (!row) denied();
  let identity = {subject:row.subject,sessionId:row.clerk_session,email:row.email};
  if (row.status && row.status !== 'active') { await revoke(secret); denied(); }
  if (!(process.env.NODE_ENV === 'test' && row.subject.startsWith('test-subject:'))) {
    let session;
    try { session = await getClerkClient().sessions.getSession(row.clerk_session); }
    catch (err) { if (err.status !== 404) throw err; }
    if (session?.status !== 'active' || session.userId !== row.subject) {
      await revoke(secret);
      denied();
    }
    identity = {...identity,...await getClerkUserProfile(row.subject)};
  }
  const result = issue(identity,row.id);
  const updated = await query(`UPDATE desktop_logins SET previous_digest=$1,digest=$2,
    rotated_at=now(),access_until=$3 WHERE id=$4 AND expires_at>now()
    AND (digest=$1 OR (previous_digest=$1 AND digest=$2))`,
    [oldHash,nextHash,new Date(result.expiresAt),row.id]);
  if (!updated.rowCount) denied();
  return result;
}
module.exports = { enroll, renew, revoke, checkLogin };
