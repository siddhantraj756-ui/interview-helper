const { verifyAccessToken, getClerkUserProfile } = require('./clerk');
const { upsertUser } = require('../users/service');

async function resolveAuthFromToken(token) {
  const identity = await verifyAccessToken(String(token || '').trim());
  const profile = await getClerkUserProfile(identity.subject);
  const user = await upsertUser({
    loginSubject: profile.subject,
    email: profile.email,
  });

  if (user.status === 'suspended' || user.status === 'deleted') {
    throw Object.assign(new Error('This account cannot use OpenCluely right now.'), {
      status: 403,
      code: 'ACCOUNT_DISABLED',
      expose: true,
    });
  }

  return {
    subject: identity.subject,
    sessionId: identity.sessionId,
    user,
    profile,
  };
}

module.exports = { resolveAuthFromToken };
