const { resolveAuthFromToken } = require('../auth/resolveAuth');
const { upsertUser } = require('../users/service');

async function resolveTestAuth(token) {
  // Sprint B: `Authorization: Bearer test:user@example.com` when NODE_ENV=test
  if (process.env.NODE_ENV !== 'test') return null;
  if (!token || !token.startsWith('test:')) return null;
  const email = token.slice(5).trim().toLowerCase();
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

async function requireAuth(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    req.auth = (await resolveTestAuth(token)) || (await resolveAuthFromToken(token));
    next();
  } catch (err) {
    const status = err.status || 500;
    res.status(status).json({
      error: err.code || 'AUTH_REQUIRED',
      message: err.expose ? err.message : 'Authentication failed',
    });
  }
}

module.exports = { requireAuth, resolveTestAuth };
