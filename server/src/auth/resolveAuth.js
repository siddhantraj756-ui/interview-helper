const { verifyAccessToken, getClerkUserProfile } = require('./clerk');
const { upsertUser } = require('../users/service');
const {
  isDesktopSessionToken,
  verifyDesktopSession,
} = require('./desktop-session');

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

  // Short-lived desktop sessions minted at Clerk handoff (preferred for Electron).
  if (isDesktopSessionToken(raw)) {
    const session = verifyDesktopSession(raw);
    if (session.loginId) session.expiresAt = await require('./renewal').checkLogin(session.loginId,session.subject);
    const user = await upsertUser({
      loginSubject: session.subject,
      email: session.email,
    });
    if (user.status === 'suspended' || user.status === 'deleted') {
      throw Object.assign(new Error('This account cannot use OpenCluely right now.'), {
        status: 403,
        code: 'ACCOUNT_DISABLED',
        expose: true,
      });
    }
    return {
      subject: session.subject,
      loginId: session.loginId,
      expiresAt: session.expiresAt,
      sessionId: session.sessionId,
      user,
      profile: {
        subject: session.subject,
        email: session.email || user.email || null,
        displayName: session.displayName || null,
      },
    };
  }

  // Legacy / short-lived Clerk JWT (browser session tokens ~60s).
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
    expiresAt: identity.expiresAt,
    user,
    profile,
  };
}

module.exports = { resolveAuthFromToken };
