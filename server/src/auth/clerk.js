const { createClerkClient, verifyToken } = require('@clerk/backend');

let clerkClient;

function getClerkClient() {
  const secretKey = process.env.CLERK_SECRET_KEY;
  if (!secretKey) {
    throw Object.assign(new Error('CLERK_SECRET_KEY is not set'), {
      status: 503,
      code: 'AUTH_NOT_CONFIGURED',
      expose: true,
    });
  }
  if (!clerkClient) {
    clerkClient = createClerkClient({ secretKey });
  }
  return clerkClient;
}

function isClerkConfigured() {
  return !!(process.env.CLERK_SECRET_KEY && process.env.CLERK_PUBLISHABLE_KEY);
}

async function verifyAccessToken(token) {
  if (!token) {
    throw Object.assign(new Error('Missing access token'), {
      status: 401,
      code: 'AUTH_REQUIRED',
      expose: true,
    });
  }

  try {
    const payload = await verifyToken(token, {
      secretKey: process.env.CLERK_SECRET_KEY,
      // Windows clocks / brief delays during desktop handoff
      clockSkewInMs: 60_000,
    });
    return {
      subject: payload.sub,
      sessionId: payload.sid || null,
      expiresAt: payload.exp * 1000,
    };
  } catch (err) {
    console.error('[auth] verifyToken failed:', err?.message || err);
    throw Object.assign(new Error(`Invalid or expired access token (${err?.reason || err?.message || 'verify failed'})`), {
      status: 401,
      code: 'AUTH_REQUIRED',
      expose: true,
      cause: err,
    });
  }
}

async function getClerkUserProfile(subject) {
  const client = getClerkClient();
  const user = await client.users.getUser(subject);
  const email =
    user.emailAddresses?.find((item) => item.id === user.primaryEmailAddressId)?.emailAddress
    || user.emailAddresses?.[0]?.emailAddress
    || null;

  return {
    subject: user.id,
    email,
    displayName: [user.firstName, user.lastName].filter(Boolean).join(' ') || null,
  };
}

module.exports = {
  getClerkClient,
  isClerkConfigured,
  verifyAccessToken,
  getClerkUserProfile,
};
