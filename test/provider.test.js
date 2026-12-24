const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { OpenAIProvider, classifyError } = require('../src/services/openai.provider');
const ProviderManager = require('../src/services/provider-manager');
const CredentialStore = require('../src/services/credential-store');
const { buildInterviewInstructions } = require('../src/services/prompt-builder');
const { sumTranscriptionProcessingMs } = require('../src/services/timing');
const { CODING_LANGUAGES, ACTIVE_SKILLS, SETTING_SELECT_OPTIONS, normalizeCodingLanguage, normalizeActiveSkill, isValidSettingSelection } = require('../src/services/selection-validator');

function sseResponse(events) {
  const body = Readable.from(events.map(event => Buffer.from(`data: ${JSON.stringify(event)}\r\n\r\n`)));
  return { ok: true, status: 200, body };
}

test('OpenAI Responses streaming returns text, model, and first-token timing', async () => {
  let request;
  const provider = new OpenAIProvider({
    model: 'test-model',
    fetchImpl: async (_url, options) => {
      request = options;
      return sseResponse([
        { type: 'response.output_text.delta', delta: 'A direct ' },
        { type: 'response.output_text.delta', delta: 'answer.' },
        { type: 'response.completed', response: { usage: { input_tokens: 8, output_tokens: 3 } } }
      ]);
    }
  });
  const chunks = [];
  const result = await provider.generate({ apiKey: 'test-secret', prompt: 'Be concise.', history: [], text: 'Question?', onDelta: value => chunks.push(value) });
  assert.equal(result.response, 'A direct answer.');
  assert.equal(result.metadata.model, 'test-model');
  assert.ok(result.metadata.timeToFirstTokenMs >= 0);
  assert.equal(chunks.join(''), result.response);
  assert.equal(request.headers.Authorization, 'Bearer test-secret');
  assert.equal(JSON.parse(request.body).store, false);
});

test('OpenAI requests report authentication and quota errors separately', async () => {
  const unauthorized = new OpenAIProvider({ fetchImpl: async () => ({
    ok: false, status: 401, headers: new Headers(), json: async () => ({ error: { message: 'bad key' } })
  }) });
  await assert.rejects(unauthorized.generate({ apiKey: 'bad', text: 'Question' }), error => {
    assert.equal(error.status, 401);
    assert.equal(classifyError(error), 'AUTH_ERROR');
    return true;
  });
  assert.equal(classifyError({ status: 429, code: 'insufficient_quota', message: 'quota exceeded' }), 'QUOTA_ERROR');
  assert.equal(classifyError({ status: 429, code: 'rate_limit_exceeded', message: 'slow down' }), 'RATE_LIMIT_ERROR');
});

test('dropdown selections normalize and reject values outside the UI options', () => {
  assert.equal(normalizeCodingLanguage('Java'), 'java');
  assert.equal(normalizeCodingLanguage('ruby'), null);
  assert.equal(normalizeActiveSkill('Interview'), 'interview');
  assert.equal(normalizeActiveSkill('sales'), null);
  assert.equal(isValidSettingSelection('whisperDevice', 'cuda'), true);
  assert.equal(isValidSettingSelection('whisperDevice', 'gpu'), false);
});

test('every settings and overlay select matches the validated options', () => {
  const settingsHtml = fs.readFileSync(path.join(__dirname, '..', 'settings.html'), 'utf8');
  const overlayHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const remoteSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'remote.service.js'), 'utf8');
  const valuesFor = (source, id) => {
    const block = source.match(new RegExp(`<select[^>]*id=["']${id}["'][^>]*>([\\s\\S]*?)</select>`, 'i'));
    assert.ok(block, `Missing select element ${id}`);
    return [...block[1].matchAll(/<option\s+value=["']([^"']+)["']/gi)].map(match => match[1]).sort();
  };
  const sorted = values => [...values].sort();

  assert.deepEqual(valuesFor(settingsHtml, 'codingLanguage'), sorted(CODING_LANGUAGES));
  assert.deepEqual(valuesFor(overlayHtml, 'codingLanguage'), sorted(CODING_LANGUAGES));
  assert.deepEqual(valuesFor(settingsHtml, 'activeSkill'), sorted(ACTIVE_SKILLS));
  for (const [name, options] of Object.entries(SETTING_SELECT_OPTIONS)) {
    assert.deepEqual(valuesFor(settingsHtml, name), sorted(options));
  }
  assert.deepEqual(valuesFor(remoteSource, 's-language'), sorted(CODING_LANGUAGES));
  assert.deepEqual(valuesFor(remoteSource, 's-speech'), sorted(SETTING_SELECT_OPTIONS.speechProvider));
});

test('provider retries an answer whose code fence ignores the selected language', async () => {
  const requests = [];
  const chunks = [];
  let resets = 0;
  const provider = {
    model: 'test-model',
    async generate(options) {
      requests.push(JSON.parse(JSON.stringify({ prompt: options.prompt, text: options.text })));
      const response = requests.length === 1
        ? '```cpp\n#include <iostream>\n```'
        : '```java\nclass Solution {}\n```';
      options.onDelta?.(response);
      return { response, metadata: { model: 'test-model' } };
    }
  };
  const manager = new ProviderManager({
    geminiService: {
      buildGeminiRequest: (text, skill, history, language) => ({
        systemInstruction: { parts: [{ text: `Implement in ${language}` }] },
        contents: [{ role: 'user', parts: [{ text }] }]
      })
    },
    credentialStore: mapStore({ openai: 'test-key' }),
    openaiProvider: provider
  });

  const result = await manager.processTextWithSkillStream(
    'Given an integer array, return the two indices. Input: [2, 7], target 9. Output: [0, 1].', 'dsa', [], 'java', value => chunks.push(value),
    { onReset: () => { resets++; } }
  );

  assert.match(result.response, /```java/);
  assert.match(requests[0].prompt, /Implement in java/);
  assert.match(requests[1].text, /Draft answer containing code in the wrong language/);
  assert.equal(resets, 1);
  assert.equal(result.metadata.languageCorrectionAttempted, true);
});

test('preferred language does not rewrite code examples for non-coding interview questions', async () => {
  let languageSentToModel = 'unset';
  let requestCount = 0;
  const manager = new ProviderManager({
    geminiService: {
      buildGeminiRequest: (_text, _skill, _history, language) => {
        languageSentToModel = language;
        return { systemInstruction: { parts: [{ text: 'Interview prompt' }] }, contents: [{ role: 'user', parts: [{ text: _text }] }] };
      }
    },
    credentialStore: mapStore({ openai: 'test-key' }),
    openaiProvider: {
      model: 'test-model',
      async generate() {
        requestCount++;
        return { response: 'For a Java service, an example health check could be:\n```java\nif (!healthy) rollback();\n```', metadata: { model: 'test-model' } };
      }
    }
  });

  const result = await manager.processTextWithSkillStream('How would you deploy a Java service with CI/CD?', 'interview', [], 'cpp');
  assert.equal(languageSentToModel, null);
  assert.equal(requestCount, 1);
  assert.match(result.response, /```java/);
  assert.equal(result.metadata.programmingLanguage, null);
});

test('an explicit SQL query stays SQL when Java is the preferred code language', async () => {
  let languageSentToModel = 'unset';
  const manager = new ProviderManager({
    geminiService: {
      buildGeminiRequest: (_text, _skill, _history, language) => {
        languageSentToModel = language;
        return { systemInstruction: { parts: [{ text: `Prompt language: ${language}` }] }, contents: [{ role: 'user', parts: [{ text: _text }] }] };
      }
    },
    credentialStore: mapStore({ openai: 'test-key' }),
    openaiProvider: {
      model: 'test-model',
      async generate() {
        return { response: '```sql\nSELECT id FROM users;\n```', metadata: { model: 'test-model' } };
      }
    }
  });

  const result = await manager.processTextWithSkillStream('Write an SQL query to list user IDs.', 'interview', [], 'java');
  assert.equal(languageSentToModel, 'sql');
  assert.match(result.response, /```sql/);
});

test('an explicit question language overrides the preferred code language', async () => {
  let requestCount = 0;
  let systemPrompt = '';
  const manager = new ProviderManager({
    geminiService: {
      buildGeminiRequest: (_text, _skill, _history, language) => ({
        systemInstruction: { parts: [{ text: `Default language: ${language}` }] },
        contents: [{ role: 'user', parts: [{ text: _text }] }]
      })
    },
    credentialStore: mapStore({ openai: 'test-key' }),
    openaiProvider: {
      model: 'test-model',
      async generate(options) {
        requestCount++;
        systemPrompt = options.prompt;
        return { response: '```cpp\nint main() {}\n```', metadata: { model: 'test-model' } };
      }
    }
  });

  const result = await manager.processTextWithSkillStream('Write the solution in C++.', 'dsa', [], 'java');
  assert.equal(requestCount, 1);
  assert.match(systemPrompt, /Default language: cpp/);
  assert.match(result.response, /```cpp/);
});

test('an explicit OpenAI rate limit gets one bounded retry before success', async () => {
  let count = 0;
  const provider = new OpenAIProvider({ fetchImpl: async () => {
    count++;
    if (count === 1) return {
      ok: false, status: 429, headers: { get: () => '0' },
      json: async () => ({ error: { code: 'rate_limit_exceeded', message: 'Please slow down' } })
    };
    return sseResponse([{ type: 'response.output_text.delta', delta: 'Recovered.' }]);
  } });
  const manager = new ProviderManager({
    geminiService: fakeGemini(async () => ({})),
    credentialStore: mapStore({ openai: 'api-key' }),
    openaiProvider: provider
  });
  const result = await manager.processTextWithSkillStream('Question', 'programming');
  assert.equal(result.response, 'Recovered.');
  assert.equal(count, 2);
  assert.equal(result.metadata.provider, 'OpenAI');
});

test('OpenAI temporary outage falls back to the paid Gemini key and identifies the producer', async () => {
  const gemini = fakeGemini(async (key, _text, _onDelta) => ({
    response: 'Gemini answer', metadata: { processingTime: 14, streamed: true, model: 'gemini-test' }
  }));
  const manager = new ProviderManager({
    geminiService: gemini,
    credentialStore: mapStore({ openai: 'open-key', geminiPaid: 'paid-key' }),
    openaiProvider: { model: 'open-test', generate: async () => { throw Object.assign(new Error('temporarily unavailable'), { status: 503 }); } }
  });
  const result = await manager.processTextWithSkillStream('What is a queue?', 'programming');
  assert.equal(result.response, 'Gemini answer');
  assert.equal(result.metadata.provider, 'Gemini (paid)');
  assert.equal(result.metadata.model, 'gemini-test');
  assert.equal(result.metadata.usedFallback, true);
  assert.equal(gemini.calls.length, 1);
});

test('Gemini quota exhaustion moves to the free key without repeating the paid request', async () => {
  const gemini = fakeGemini(async key => {
    if (key === 'paid-key') throw Object.assign(new Error('Gemini quota exceeded'), { errorAnalysis: { type: 'RATE_LIMIT_ERROR' } });
    return { response: 'Free Gemini answer', metadata: { model: 'gemini-test' } };
  });
  const manager = new ProviderManager({
    geminiService: gemini,
    credentialStore: mapStore({ geminiPaid: 'paid-key', geminiFree: 'free-key' }),
    openaiProvider: { model: 'open-test' }
  });
  const result = await manager.processTextWithSkillStream('Explain indexes.', 'programming');
  assert.equal(result.response, 'Free Gemini answer');
  assert.equal(result.metadata.provider, 'Gemini (free)');
  assert.equal(result.metadata.usedFallback, true);
  assert.deepEqual(gemini.calls, ['paid-key', 'free-key']);
});

test('invalid OpenAI credentials are surfaced as configuration errors without silent fallback', async () => {
  const gemini = fakeGemini(async () => ({ response: 'should not run', metadata: {} }));
  const manager = new ProviderManager({
    geminiService: gemini,
    credentialStore: mapStore({ openai: 'bad-key', geminiPaid: 'paid-key' }),
    openaiProvider: { model: 'open-test', generate: async () => { throw Object.assign(new Error('Unauthorized'), { status: 401 }); } }
  });
  await assert.rejects(manager.processTextWithSkillStream('Question', 'programming'), error => error.errorType === 'AUTH_ERROR');
  assert.deepEqual(gemini.calls, []);
});

test('provider manager reports missing configuration and uses transcription/LLM timers', async () => {
  const emptyManager = new ProviderManager({ geminiService: fakeGemini(async () => ({})), credentialStore: mapStore({}) });
  await assert.rejects(emptyManager.processTextWithSkillStream('Question', 'programming'), /No LLM provider/);

  const openai = { model: 'fast-test', generate: async options => {
    options.onDelta?.('answer');
    return { response: 'answer', metadata: { model: 'fast-test' } };
  } };
  const manager = new ProviderManager({ geminiService: fakeGemini(async () => ({})), credentialStore: mapStore({ openai: 'key' }), openaiProvider: openai });
  const result = await manager.processTextWithSkillStream('Question', 'programming');
  assert.equal(result.metadata.provider, 'OpenAI');
  assert.ok(result.metadata.processingTime >= 0);
  assert.ok(result.metadata.timeToFirstTokenMs >= 0);
});

test('secure credential storage writes encrypted bytes, not plaintext keys', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'opencluely-credentials-'));
  try {
    const fakeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: value => Buffer.from(`enc:${value}`),
      decryptString: value => value.toString().slice(4),
      getSelectedStorageBackend: () => 'test-keychain'
    };
    const filePath = path.join(directory, 'credentials.json');
    const store = new CredentialStore({ filePath, storage: fakeStorage });
    store.save({ openai: 'private-api-key' });
    const onDisk = fs.readFileSync(filePath, 'utf8');
    assert.equal(onDisk.includes('private-api-key'), false);
    assert.equal(store.get('openai'), 'private-api-key');
    assert.equal(store.save({ openai: null }).openai, false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('secure credential storage refuses weak Linux backend', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'opencluely-credentials-'));
  try {
    const store = new CredentialStore({
      filePath: path.join(directory, 'credentials.json'),
      storage: {
        isEncryptionAvailable: () => true,
        getSelectedStorageBackend: () => 'basic_text',
        encryptString: value => Buffer.from(value),
        decryptString: value => value.toString()
      }
    });
    const originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'linux' });
    try { assert.throws(() => store.save({ openai: 'secret' }), /system secret store/i); }
    finally { Object.defineProperty(process, 'platform', { value: originalPlatform }); }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('interview instructions use candidate and role context without inventing facts', () => {
  const prompt = buildInterviewInstructions({ activeSkill: 'interview', candidateContext: 'Built a Go service.', jobDescription: 'Requires PostgreSQL.' });
  assert.match(prompt, /Built a Go service/);
  assert.match(prompt, /Requires PostgreSQL/);
  assert.match(prompt, /Never invent candidate experience/);
  assert.match(prompt, /question type and technical domain/);
  assert.match(prompt, /only a fallback/);
});

test('candidate context is still attached in DSA so self-intro questions can use the resume', () => {
  const prompt = buildInterviewInstructions({
    activeSkill: 'dsa',
    candidateContext: 'Built a Go service.',
    jobDescription: 'Requires PostgreSQL.',
    existingInstructions: 'DSA instructions',
  });
  assert.match(prompt, /Built a Go service/);
  assert.match(prompt, /Requires PostgreSQL/);
  assert.match(prompt, /first person/i);
  assert.match(prompt, /Never invent candidate experience/);
  // Pure DSA solve path is preserved — do not force resume into coding answers.
  assert.match(prompt, /do not force resume details/i);
});

test('skill prompts cover coding, technical, behavioral, and system design answers', () => {
  const dsa = fs.readFileSync(path.join(__dirname, '..', 'prompts', 'dsa.md'), 'utf8');
  const programming = fs.readFileSync(path.join(__dirname, '..', 'prompts', 'programming.md'), 'utf8');
  const interview = fs.readFileSync(path.join(__dirname, '..', 'prompts', 'interview.md'), 'utf8');
  assert.match(dsa, /complexity/i);
  assert.match(programming, /security|scaling/i);
  assert.match(interview, /STAR/);
  assert.match(interview, /Never invent or embellish them/i);
  assert.match(interview, /first person/i);
});

test('transcription timing sums only measured speech-processing segments', () => {
  assert.equal(sumTranscriptionProcessingMs([{ processingTimeMs: 800 }, { processingTimeMs: 1200 }]), 2000);
  assert.equal(sumTranscriptionProcessingMs([{ processingTimeMs: null }, {}]), null);
});

function mapStore(values) {
  return { get: name => values[name] || '' };
}

function fakeGemini(onRequest) {
  const calls = [];
  return {
    calls,
    model: 'gemini-test',
    client: {},
    isInitialized: true,
    buildGeminiRequest: () => ({ systemInstruction: { parts: [{ text: 'technical prompt' }] }, contents: [{ role: 'user', parts: [{ text: 'question' }] }] }),
    initializeClient() { this.model = 'gemini-test'; this.client = {}; this.isInitialized = true; },
    processTextWithSkillStream(text, skill, history, language, onDelta) {
      calls.push(process.env.GEMINI_API_KEY);
      return onRequest(process.env.GEMINI_API_KEY, text, onDelta, skill, history, language);
    }
  };
}




test('prepaid chat and images never fall through to a personal key without consent', async () => {
  let access = {entitled:true}, personal = 0;
  const manager = new ProviderManager({
    credentialStore:{get: key => key === 'openai' ? 'personal-fixture' : ''},
    getManagedAccess: async () => access,
    managedAiClient:{generateText:async ({imageBase64}) => {
      if (!imageBase64) throw Object.assign(Error('denied'),{code:'ENTITLEMENT_REQUIRED'});
      return {response:'managed image'};
    }}
  });
  manager.openai = {generate:async () => {personal++; return {response:'personal'};}};
  assert.equal((await manager._run({imageBase64:'AAAA'},{})).metadata.mode,'managed');
  await assert.rejects(manager._run({text:'chat'},{}),/denied/);
  access = {entitled:false,requiresConsent:true};
  await assert.rejects(manager._run({text:'chat'},{}),/personal keys/);
  assert.equal(personal,0);
  access = {entitled:false};
  await manager._run({text:'chat'},{});
  assert.equal(personal,1);
});
