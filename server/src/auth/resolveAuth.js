const { verifyAccessToken, getClerkUserProfile } = require('./clerk');
const { upsertUser } = require('../users/service');

async function resolveAuthFromToken(token) {
  const raw = String(token || '').trim();

  // Sprint B / automated tests only — never accepted outside NODE_ENV=test.
  if (process.env.NODE_ENV === 'test' && raw.startsWith('test:')) {
    const email = raw.slice(5).trim().toLowerCase();
    if (!email || !email.includes('@')) {
      throw Object.assign(new Error('Invalid test auth token'), {
        status: 401,
        code: 'AUTH_REQUIRED',
        expose: true,
      });
    }
    const user = await upsertUser({
      loginSubject: `test-subject:${email}`,
      email,
    });
    if (user.status === 'suspended' || user.status === 'deleted') {
      throw Object.assign(new Error('This account cannot use OpenCluely right now.'), {
        status: 403,
        code: 'ACCOUNT_DISABLED',
        expose: true,
      });
    }
    return {
      subject: `test-subject:${email}`,
      sessionId: 'test-session',
      user,
      profile: { subject: `test-subject:${email}`, email, displayName: 'Test User' },
    };
  }

  const identity = await verifyAccessToken(raw);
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
