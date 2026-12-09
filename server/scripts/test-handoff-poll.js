require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const crypto = require('crypto');
const http = require('http');

function request(method, path, bodyObj) {
  const body = bodyObj ? JSON.stringify(bodyObj) : null;
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: Number(process.env.PORT || 8787),
        path,
        method,
        headers: body
          ? {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(body),
              Accept: 'application/json',
            }
          : { Accept: 'application/json' },
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          let json = {};
          try {
            json = raw ? JSON.parse(raw) : {};
          } catch (_) {
            json = { raw };
          }
          resolve({ status: res.statusCode, json });
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function main() {
  const state = crypto.randomUUID();
  const fakeToken = `test-token-${state}`;

  console.log('[1] health');
  const health = await request('GET', '/health');
  console.log(health);

  console.log('[2] poll before handoff (expect pending)');
  const pending = await request('GET', `/auth/desktop/poll/${state}`);
  console.log(pending);

  console.log('[3] create handoff with state');
  const created = await request('POST', '/auth/desktop/handoff', {
    token: fakeToken,
    state,
  });
  console.log(created);

  console.log('[4] poll after handoff (expect ready + token)');
  const ready = await request('GET', `/auth/desktop/poll/${state}`);
  console.log(ready);

  console.log('[5] poll again (expect consumed/pending)');
  const again = await request('GET', `/auth/desktop/poll/${state}`);
  console.log(again);

  const ok =
    health.status === 200 &&
    pending.json.status === 'pending' &&
    created.status === 200 &&
    ready.json.status === 'ready' &&
    ready.json.token === fakeToken;

  if (!ok) {
    console.error('HANDOFF POLL TEST FAILED');
    process.exit(1);
  }
  console.log('HANDOFF POLL TEST PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
