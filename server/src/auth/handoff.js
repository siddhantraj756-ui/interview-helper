const { query } = require('../db');

const HANDOFF_TTL_MS = 5 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function createHandoff(accessToken, state) {
  if (!accessToken || typeof accessToken !== 'string') {
    throw Object.assign(new Error('Missing access token'), {
      status: 400,
      code: 'INVALID_TOKEN',
      expose: true,
    });
  }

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
      [state, accessToken.trim(), expiresAt.toISOString()]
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
    [accessToken.trim(), expiresAt.toISOString()]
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
    `UPDATE auth_handoffs
     SET consumed_at = NOW()
     WHERE code = $1::uuid
       AND consumed_at IS NULL
       AND expires_at > NOW()
     RETURNING access_token`,
    [code.trim()]
  );

  if (!result.rows[0]) {
    throw Object.assign(new Error('Handoff code is invalid, expired, or already used'), {
      status: 400,
      code: 'INVALID_CODE',
      expose: true,
    });
  }

  return result.rows[0].access_token;
}

async function pollHandoff(code) {
  if (!code || !UUID_RE.test(String(code))) {
    return { status: 'pending' };
  }

  const existing = await query(
    `SELECT access_token, consumed_at, expires_at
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

module.exports = { createHandoff, consumeHandoff, pollHandoff };
