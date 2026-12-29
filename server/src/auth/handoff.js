const { query } = require('../db');
const { verifyAccessToken, getClerkUserProfile } = require('./clerk');
const {
  signDesktopSession,
  isDesktopSessionToken,
} = require('./desktop-session');

const HANDOFF_TTL_MS = 5 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Clerk session JWTs expire in ~60s. Convert immediately at handoff create
 * time (while the Clerk JWT is still fresh), then store the short-lived
 * desktop session token for Electron to poll.
 */
async function toDesktopSessionToken(storedToken) {
  const raw = String(storedToken || '').trim();
  if (!raw) {
    throw Object.assign(new Error('Missing access token'), {
      status: 400,
      code: 'INVALID_TOKEN',
      expose: true,
    });
  }

  if (isDesktopSessionToken(raw)) return raw;

  // Automated tests use Bearer test:email@… without Clerk.
  if (process.env.NODE_ENV === 'test' && raw.startsWith('test:')) {
    const email = raw.slice(5).trim().toLowerCase();
    if (!email || !email.includes('@')) {
      throw Object.assign(new Error('Invalid test auth token'), {
        status: 401,
        code: 'AUTH_REQUIRED',
        expose: true,
      });
    }
    return signDesktopSession({
      subject: `test-subject:${email}`,
      sessionId: 'test-session',
      email,
      displayName: 'Test User',
    });
  }

  const identity = await verifyAccessToken(raw);
  const profile = await getClerkUserProfile(identity.subject);
  return signDesktopSession({
    subject: identity.subject,
    sessionId: identity.sessionId,
    email: profile.email,
    displayName: profile.displayName,
  });
}

async function createHandoff(accessToken, state) {
  if (!accessToken || typeof accessToken !== 'string') {
    throw Object.assign(new Error('Missing access token'), {
      status: 400,
      code: 'INVALID_TOKEN',
      expose: true,
    });
  }

  // A desktop access credential must never be exchangeable for renewal rights.
  if (isDesktopSessionToken(accessToken.trim())) {
    throw Object.assign(Error('Browser login required'), { status:401, code:'AUTH_REQUIRED' });
  }
  // Mint before insert so a slow Electron poll cannot miss the Clerk JWT TTL.
  const desktopToken = await toDesktopSessionToken(accessToken.trim());
  const expiresAt = new Date(Date.now() + HANDOFF_TTL_MS);

  if (state) {
    if (!UUID_RE.test(String(state))) {
      throw Object.assign(new Error('Invalid login state'), {
        status: 400,
        code: 'INVALID_STATE',
        expose: true,
      });
    }

    const result = await query(
      `INSERT INTO auth_handoffs (code, access_token, expires_at, consumed_at)
       VALUES ($1::uuid, $2, $3, NULL)
       ON CONFLICT (code) DO UPDATE
         SET access_token = EXCLUDED.access_token,
             expires_at = EXCLUDED.expires_at,
             consumed_at = NULL,
             created_at = NOW()
       RETURNING code, expires_at`,
      [state, desktopToken, expiresAt.toISOString()]
    );

    return {
      code: result.rows[0].code,
      expiresAt: result.rows[0].expires_at,
    };
  }

  const result = await query(
    `INSERT INTO auth_handoffs (access_token, expires_at)
     VALUES ($1, $2)
     RETURNING code, expires_at`,
    [desktopToken, expiresAt.toISOString()]
  );

  return {
    code: result.rows[0].code,
    expiresAt: result.rows[0].expires_at,
  };
}

async function consumeHandoff(code) {
  if (!code || typeof code !== 'string') {
    throw Object.assign(new Error('Missing handoff code'), {
      status: 400,
      code: 'INVALID_CODE',
      expose: true,
    });
  }

  const result = await query(
    `WITH pending AS (
       SELECT code, access_token FROM auth_handoffs
       WHERE code=$1::uuid AND consumed_at IS NULL AND expires_at>NOW() FOR UPDATE
     )
     UPDATE auth_handoffs AS h SET consumed_at=NOW(), access_token=''
     FROM pending WHERE h.code=pending.code RETURNING pending.access_token`,
    [code.trim()]
  );

  if (!result.rows[0]) {
    throw Object.assign(new Error('Handoff code is invalid, expired, or already used'), {
      status: 400,
      code: 'INVALID_CODE',
      expose: true,
    });
  }

  // Already a desktop session token (minted in createHandoff).
  return toDesktopSessionToken(result.rows[0].access_token);
}

async function pollHandoff(code) {
  if (!code || !UUID_RE.test(String(code))) {
    return { status: 'pending' };
  }

  const existing = await query(
    `SELECT consumed_at, expires_at
     FROM auth_handoffs
     WHERE code = $1::uuid
     LIMIT 1`,
    [code.trim()]
  );

  if (!existing.rows[0]) return { status: 'pending' };
  if (existing.rows[0].consumed_at) return { status: 'consumed' };
  if (new Date(existing.rows[0].expires_at).getTime() <= Date.now()) {
    return { status: 'expired' };
  }

  const token = await consumeHandoff(code);
  return { status: 'ready', token };
}

module.exports = { createHandoff, consumeHandoff, pollHandoff, toDesktopSessionToken };
