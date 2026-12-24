const crypto = require('crypto');

const TOKEN_PREFIX = 'ocd1';
const DEFAULT_TTL_SECONDS = 60 * 60; // Renewable desktop access lifetime.

function getSessionSecret() {
  const explicit = String(process.env.DESKTOP_SESSION_SECRET || '').trim();
  if (explicit) return explicit;
  const clerk = String(process.env.CLERK_SECRET_KEY || '').trim();
  if (clerk) {
    // Stable derived secret so local/dev works without a new env var.
    return crypto.createHash('sha256').update(`opencluely-desktop:${clerk}`).digest('hex');
  }
  throw Object.assign(new Error('DESKTOP_SESSION_SECRET or CLERK_SECRET_KEY is required for desktop sessions'), {
    status: 503,
    code: 'AUTH_NOT_CONFIGURED',
    expose: true,
  });
}

function getTtlSeconds() {
  const raw = Number(process.env.DESKTOP_SESSION_TTL_SECONDS || DEFAULT_TTL_SECONDS);
  if (!Number.isFinite(raw) || raw < 60) return DEFAULT_TTL_SECONDS;
  return Math.min(DEFAULT_TTL_SECONDS, Math.floor(raw));
}

function b64url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function fromB64url(value) {
  const padded = String(value).replace(/-/g, '+').replace(/_/g, '/');
  const pad = padded.length % 4 === 0 ? '' : '='.repeat(4 - (padded.length % 4));
  return Buffer.from(padded + pad, 'base64');
}

function signDesktopSession({ subject, sessionId = null, email = null, displayName = null, loginId } = {}) {
  if (!subject) {
    throw Object.assign(new Error('Missing subject for desktop session'), {
      status: 500,
      code: 'SESSION_MINT_FAILED',
      expose: false,
    });
  }

  const now = Math.floor(Date.now() / 1000);
  const payload = {
    typ: 'opencluely.desktop',
    sub: subject,
    sid: sessionId || null,
    loginId,
    email: email || null,
    name: displayName || null,
    iat: now,
    exp: now + getTtlSeconds(),
  };

  const body = b64url(JSON.stringify(payload));
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(`${TOKEN_PREFIX}.${body}`)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

  return `${TOKEN_PREFIX}.${body}.${sig}`;
}

function isDesktopSessionToken(token) {
  return String(token || '').startsWith(`${TOKEN_PREFIX}.`);
}

function verifyDesktopSession(token) {
  const raw = String(token || '').trim();
  if (!isDesktopSessionToken(raw)) {
    throw Object.assign(new Error('Not a desktop session token'), {
      status: 401,
      code: 'AUTH_REQUIRED',
      expose: true,
    });
  }

  const parts = raw.split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) {
    throw Object.assign(new Error('Malformed desktop session token'), {
      status: 401,
      code: 'AUTH_REQUIRED',
      expose: true,
    });
  }

  const [, body, sig] = parts;
  const expected = crypto
    .createHmac('sha256', getSessionSecret())
    .update(`${TOKEN_PREFIX}.${body}`)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expected);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    throw Object.assign(new Error('Invalid desktop session signature'), {
      status: 401,
      code: 'AUTH_REQUIRED',
      expose: true,
    });
  }

  let payload;
  try {
    payload = JSON.parse(fromB64url(body).toString('utf8'));
  } catch (_) {
    throw Object.assign(new Error('Invalid desktop session payload'), {
      status: 401,
      code: 'AUTH_REQUIRED',
      expose: true,
    });
  }

  if (payload.typ !== 'opencluely.desktop' || !payload.sub) {
    throw Object.assign(new Error('Invalid desktop session claims'), {
      status: 401,
      code: 'AUTH_REQUIRED',
      expose: true,
    });
  }

  const now = Math.floor(Date.now() / 1000);
  const expires = Math.min(payload.exp, payload.iat + getTtlSeconds());
  if (!Number.isFinite(expires) || now >= expires) {
    throw Object.assign(new Error('Desktop session expired. Please log in again.'), {
      status: 401,
      code: 'AUTH_REQUIRED',
      expose: true,
    });
  }

  return {
    subject: payload.sub,
    loginId: payload.loginId,
    sessionId: payload.sid || null,
    email: payload.email || null,
    displayName: payload.name || null,
    expiresAt: expires * 1000,
  };
}

module.exports = {
  TOKEN_PREFIX,
  signDesktopSession,
  verifyDesktopSession,
  isDesktopSessionToken,
};
