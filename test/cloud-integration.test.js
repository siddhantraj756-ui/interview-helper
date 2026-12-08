const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { NeonAuthService } = require('../src/services/neon-auth.service');
const { BackendApiService, BackendApiError } = require('../src/services/backend-api.service');
const ProviderManager = require('../src/services/provider-manager');
const FirstRunManager = require('../src/core/first-run');

function makeJwt(exp = Math.floor(Date.now() / 1000) + 3600) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none' })}.${encode({ exp })}.signature`;
}

test('Neon Auth saves the session cookie and uses its JWT for API access', async () => {
  const token = makeJwt();
  const saved = {};
  const credentials = {
    get: name => saved[name] || '',
    save: entries => Object.assign(saved, entries)
  };
  const auth = new NeonAuthService({
    authBaseUrl: 'https://auth.example.test',
    credentialStore: credentials,
    fetchImpl: async url => {
      assert.equal(url, 'https://auth.example.test/sign-in/email');
      return new Response(JSON.stringify({ user: { email: 'user@example.test' } }), {
        status: 200,
        headers: {
          'set-auth-jwt': token,
          'set-cookie': 'better-auth.session_token=session-value; Path=/; HttpOnly'
        }
      });
    }
  });

  const result = await auth.signIn('user@example.test', 'password');
  assert.equal(result.authenticated, true);
  assert.equal(saved.neonAuthCookie, 'better-auth.session_token=session-value');
  assert.equal(await auth.getAccessToken(), token);
});

test('Neon Auth clears local session credentials on sign-out', async () => {
  const saved = { neonAuthCookie: 'session=value' };
  const auth = new NeonAuthService({
    authBaseUrl: 'https://auth.example.test',
    credentialStore: {
      get: name => saved[name] || '',
      save: entries => Object.assign(saved, entries)
    },
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://auth.example.test/sign-out');
      assert.equal(options.headers.Cookie, 'session=value');
      return new Response('{}', { status: 200 });
    }
  });

  assert.deepEqual(await auth.signOut(), { authenticated: false });
  assert.equal(saved.neonAuthCookie, null);
});

test('backend API parses streamed LLM deltas and completion metadata', async () => {
  const encoded = new TextEncoder().encode([
    'event: delta\ndata: {"delta":"Hello caf',
    'é"}\n\n',
    'event: complete\ndata: {"provider":"OpenAI","usedFallback":false}\n\n'
  ].join(''));
  const splitAt = encoded.indexOf(0xc3) + 1;
  const api = new BackendApiService({
    baseUrl: 'https://api.example.test',
    fetchImpl: async (_url, options) => {
      assert.equal(options.headers.Authorization, 'Bearer access-token');
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(encoded.slice(0, splitAt));
          controller.enqueue(encoded.slice(splitAt));
          controller.close();
        }
      }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
  });
  api.setAccessTokenProvider(async () => 'access-token');
  const deltas = [];
  const result = await api.streamLlm({ instructions: 'Be concise', input: [{ role: 'user', content: 'Hi' }] }, {
    onDelta: delta => deltas.push(delta)
  });

  assert.equal(result.response, 'Hello café');
  assert.deepEqual(deltas, ['Hello café']);
  assert.equal(result.metadata.provider, 'OpenAI');
});

test('local BYOK fallback never bypasses subscription failures', async () => {
  for (const error of [
    new BackendApiError('Subscription required', 402, 'SUBSCRIPTION_REQUIRED'),
    new BackendApiError('Subscription check failed', 500, 'SUBSCRIPTION_CHECK_FAILED')
  ]) {
    let localCalls = 0;
    const manager = new ProviderManager({
      credentialStore: { get: name => name === 'openai' ? 'local-key' : '' },
      openaiProvider: { generate: async () => { localCalls++; return { response: 'local' }; } },
      backendApi: { streamLlm: async () => { throw error; } },
      isLocalFallbackEnabled: () => true
    });

    await assert.rejects(manager._run({ instructions: '', input: [] }, {}), actual => actual === error);
    assert.equal(localCalls, 0);
  }
});

test('local BYOK fallback can recover from a temporary backend outage when enabled', async () => {
  let localCalls = 0;
  let resetCalls = 0;
  const manager = new ProviderManager({
    credentialStore: { get: name => name === 'openai' ? 'local-key' : '' },
    openaiProvider: {
      generate: async () => {
        localCalls++;
        return { response: 'local result', metadata: { provider: 'OpenAI' } };
      }
    },
    backendApi: { streamLlm: async () => { throw new BackendApiError('Unavailable', 503); } },
    isLocalFallbackEnabled: () => true
  });

  const result = await manager._run({ instructions: '', input: [] }, { onReset: () => resetCalls++ });
  assert.equal(result.response, 'local result');
  assert.equal(localCalls, 1);
  assert.equal(resetCalls, 1);
});

test('completed onboarding does not require desktop provider keys', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'opencluely-first-run-'));
  try {
    fs.writeFileSync(path.join(directory, '.env'), 'LOCAL_BYOK_FALLBACK=false\n');
    fs.writeFileSync(path.join(directory, '.opencluely-firstrun-completed'), 'done\n');
    const firstRun = new FirstRunManager({ cwd: directory });
    assert.equal(firstRun.needsOnboarding(), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
