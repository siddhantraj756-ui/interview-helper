// Never load the deployment .env into the test process.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || '';
process.env.RAZORPAY_WEBHOOK_SECRET =
  process.env.RAZORPAY_WEBHOOK_SECRET || 'test_webhook_secret_sprint_b';
process.env.GEMINI_API_KEY = process.env.GEMINI_API_KEY || 'test-gemini-key-not-used';
process.env.AZURE_SPEECH_KEY = process.env.AZURE_SPEECH_KEY || 'test-azure-key';
process.env.AZURE_SPEECH_REGION = process.env.AZURE_SPEECH_REGION || 'eastus';

const http = require('http');
const crypto = require('crypto');
const { createApp } = require('../src/app');
const { close, query } = require('../src/db');

function testToken(email) {
  return `test:${String(email).trim().toLowerCase()}`;
}

function signWebhook(rawBody, secret = process.env.RAZORPAY_WEBHOOK_SECRET) {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

function startTestServer() {
  const app = createApp();
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        server,
        port,
        baseUrl: `http://127.0.0.1:${port}`,
        async close() {
          await new Promise((r) => server.close(r));
        },
      });
    });
  });
}

function request(port, method, path, { headers = {}, body } = {}) {
  const payload = body == null ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        headers: {
          ...(payload
            ? {
                'Content-Type': Buffer.isBuffer(body) ? 'application/json' : 'application/json',
                'Content-Length': payload.length,
              }
            : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = raw ? JSON.parse(raw) : null;
          } catch (_) {
            json = null;
          }
          resolve({ status: res.statusCode, json, raw });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function cleanupTestUser(email) {
  const normalized = String(email).trim().toLowerCase();
  const found = await query(
    `SELECT id FROM users WHERE email = $1 OR login_subject = $2`,
    [normalized, `test-subject:${normalized}`]
  );
  for (const row of found.rows) {
    await query(`DELETE FROM usage_counters WHERE user_id = $1`, [row.id]);
    await query(`DELETE FROM payments WHERE user_id = $1`, [row.id]);
    await query(`DELETE FROM subscriptions WHERE user_id = $1`, [row.id]);
    await query(`DELETE FROM users WHERE id = $1`, [row.id]);
  }
}

async function setUsage(userId, used) {
  const period = `${new Date().getUTCFullYear()}-${String(new Date().getUTCMonth() + 1).padStart(2, '0')}`;
  await query(
    `INSERT INTO usage_counters (user_id, period, request_count, updated_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (user_id, period) DO UPDATE
       SET request_count = EXCLUDED.request_count, updated_at = NOW()`,
    [userId, period, used]
  );
}

module.exports = {
  testToken,
  signWebhook,
  startTestServer,
  request,
  cleanupTestUser,
  setUsage,
  closeDb: close,
  query,
};
