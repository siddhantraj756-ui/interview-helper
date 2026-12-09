/**
 * Unauthenticated contract smoke test for Phase 2 API.
 * Usage: node scripts/smoke-phase2.js
 */
const http = require('http');

const PORT = Number(process.env.PORT || 8787);

function request(method, path, body) {
  const data = body == null ? null : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: PORT,
        path,
        method,
        headers: data
          ? {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(data),
            }
          : {},
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let json = null;
          try { json = raw ? JSON.parse(raw) : null; } catch (_) {}
          resolve({ status: res.statusCode, json, raw });
        });
      }
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function main() {
  const root = await request('GET', '/');
  assert(root.status === 200, `GET / => ${root.status}`);
  assert(root.json?.phase === 2, 'root.phase !== 2');
  assert('azureSpeechConfigured' in root.json, 'missing azureSpeechConfigured');
  assert('platformAiConfigured' in root.json, 'missing platformAiConfigured');

  const health = await request('GET', '/health');
  assert(health.status === 200 && health.json?.ok === true, 'health not ok');

  const protectedPaths = [
    ['GET', '/v1/me'],
    ['GET', '/v1/ai/status'],
    ['GET', '/v1/speech/status'],
    ['POST', '/v1/ai/responses', { text: 'hi' }],
    ['POST', '/v1/speech/sessions', { skill: 'interview', autoRespond: false }],
    ['POST', '/v1/billing/checkout', {}],
  ];

  for (const [method, path, body] of protectedPaths) {
    const res = await request(method, path, body || null);
    assert(res.status === 401, `${method} ${path} expected 401, got ${res.status}`);
    assert(res.json?.error === 'AUTH_REQUIRED', `${path} error shape`);
  }

  console.log(JSON.stringify({
    ok: true,
    port: PORT,
    platformAiConfigured: root.json.platformAiConfigured,
    azureSpeechConfigured: root.json.azureSpeechConfigured,
    billingConfigured: root.json.billingConfigured,
    authConfigured: root.json.authConfigured,
  }, null, 2));
}

main().catch((err) => {
  console.error('[smoke-phase2] FAILED', err.message);
  process.exit(1);
});
