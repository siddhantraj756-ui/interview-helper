const { performance } = require('perf_hooks');
const { OpenAIProvider, classifyError, friendlyError, DEFAULT_MODEL } = require('./openai.provider');

function usableKey(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  return key && !['your_gemini_api_key_here', 'your_openai_api_key_here', 'your-api-key-here'].includes(key) ? key : '';
}

function normalizeCodeLanguage(value) {
  const aliases = {
    'c++': 'cpp', cpp: 'cpp', c: 'c', py: 'python', python: 'python',
    java: 'java', js: 'javascript', javascript: 'javascript',
    ts: 'typescript', typescript: 'typescript', sql: 'sql', bash: 'bash', sh: 'bash',
    shell: 'bash', yaml: 'yaml', yml: 'yaml', go: 'go', golang: 'go', rust: 'rust',
    ruby: 'ruby', csharp: 'csharp', 'c#': 'csharp', php: 'php', swift: 'swift',
    kotlin: 'kotlin', powershell: 'powershell'
  };
  return aliases[String(value || '').trim().toLowerCase()] || '';
}

function isCodeRequest(text, activeSkill) {
  const input = String(text || '');
  if (/```[\s\S]*?```/.test(input)) return true;
  if (/\b(?:write|provide|give|show|generate)\s+(?:(?:the|a|me)\s+)?(?:code|program|implementation|solution|function|script|command)\b|\bsource code\b|\bcode example\b|\brunnable solution\b|\bimplement\s+(?:(?:the|this|a|an)\s+)?(?:code|solution|function|class|program|implementation)\b|\b(?:write|provide|give|show)\s+(?:an?\s+)?(?:sql\s+)?query\b/i.test(input)) return true;
  if (activeSkill !== 'dsa') return false;

  if (/\b(?:input|output|constraints)\s*:/i.test(input)) return true;
  return /\bgiven\b.{0,120}\b(?:array|string|linked list|tree|graph|matrix|number|integer|sequence)\b.{0,160}\b(?:return|find|compute|determine|count|check)\b/i.test(input)
    || /\b(?:solve|implement)\b.{0,120}\b(?:array|string|linked list|tree|graph|matrix|algorithm|data structure|cache|heap|stack|queue|trie)\b/i.test(input);
}

function resolveCodeLanguage(text, preferredLanguage, activeSkill) {
  if (!isCodeRequest(text, activeSkill)) return null;
  const input = String(text || '');
  const language = '(C\\+\\+|C#|CSharp|Python|JavaScript|TypeScript|PowerShell|Java|Kotlin|Swift|Rust|Ruby|Bash|Shell|SQL|YAML|Go|C)';
  const languageEnd = '(?=\\s|$|[.,;:!?])';
  const explicit = input.match(new RegExp(`\\b(?:use|using|implement(?: it)? in|implemented in|written in|language\\s+is|language:)\\s+${language}${languageEnd}`, 'i'))
    || input.match(new RegExp(`\\b(?:write|provide|give|show)\\s+(?:(?:the|a)\\s+)?(?:code|solution|implementation)\\s+in\\s+${language}${languageEnd}`, 'i'))
    || input.match(new RegExp(`\\bimplement\\s+(?:(?:the|this|a|an)\\s+)?(?:code|solution|function|class|program|implementation)\\s+in\\s+${language}${languageEnd}`, 'i'))
    || input.match(new RegExp(`\\b${language}\\s+(?:solution|implementation|code|query|script|command)\\b|\\b${language}\\s+(?:please|only)\\b`, 'i'));
  if (explicit) return normalizeCodeLanguage(explicit[1]);

  const taggedStarter = input.match(/```\s*(cpp|c\+\+|c|python|py|java|javascript|js|typescript|ts|sql|bash|sh|shell|yaml|yml|go|rust|ruby|csharp|c#|php|swift|kotlin|powershell)(?=\s|$)/i);
  if (taggedStarter) return normalizeCodeLanguage(taggedStarter[1]);
  if (/#include\s*<iostream>|#include\s*<bits\/stdc\+\+\.h>|\bstd::|\b(?:cout|cin)\s*(?:<<|>>)|\busing\s+namespace\s+std/i.test(input)) return 'cpp';
  if (/#include\s*<stdio\.h>|\b(?:printf|scanf)\s*\(/i.test(input)) return 'c';
  if (/\bpublic\s+(?:final\s+)?class\s+\w+|\bSystem\.out\.|\bimport\s+java\./i.test(input)) return 'java';
  if (/^\s*(?:async\s+)?def\s+\w+\s*\(|^\s*print\s*\(/im.test(input)) return 'python';
  if (/\bfunction\s+\w+\s*\(|\bconsole\.log\s*\(/i.test(input)) return 'javascript';
  return normalizeCodeLanguage(preferredLanguage) || null;
}

function hasCodeLanguageMismatch(response, programmingLanguage) {
  const expected = normalizeCodeLanguage(programmingLanguage);
  if (!expected || !response) return false;
  const tags = [...String(response).matchAll(/```\s*([a-zA-Z+#.-]+)/g)].map(match => normalizeCodeLanguage(match[1]));
  return tags.some(tag => tag && tag !== expected);
}

function languageDisplayName(programmingLanguage) {
  return ({ cpp: 'C++', c: 'C', python: 'Python', java: 'Java', javascript: 'JavaScript', typescript: 'TypeScript', sql: 'SQL', bash: 'Bash', yaml: 'YAML', go: 'Go', rust: 'Rust', ruby: 'Ruby', csharp: 'C#', php: 'PHP', swift: 'Swift', kotlin: 'Kotlin', powershell: 'PowerShell' })[normalizeCodeLanguage(programmingLanguage)] || String(programmingLanguage || 'selected');
}

class ProviderManager {
  constructor({
    geminiService,
    credentialStore,
    openaiProvider = new OpenAIProvider(),
    getCandidateContext = () => ({}),
    getManagedAccess = async () => ({ entitled: false, mode: 'byok' }),
    managedAiClient = null,
  } = {}) {
    this.gemini = geminiService;
    this.credentials = credentialStore;
    this.openai = openaiProvider;
    this.getCandidateContext = getCandidateContext;
    this.getManagedAccess = getManagedAccess;
    this.managedAiClient = managedAiClient;
    this.geminiQueue = Promise.resolve();
  }

  getStatus() {
    const paid = !!(usableKey(this.credentials?.get('geminiPaid')) || usableKey(process.env.GEMINI_PAID_API_KEY) || usableKey(process.env.GEMINI_API_KEY));
    const openai = !!(usableKey(this.credentials?.get('openai')) || usableKey(process.env.OPENAI_API_KEY));
    const free = !!(usableKey(this.credentials?.get('geminiFree')) || usableKey(process.env.GEMINI_FREE_API_KEY));
    return { configured: { openai, geminiPaid: paid, geminiFree: free }, preferredProvider: openai ? 'OpenAI' : paid ? 'Gemini (paid)' : free ? 'Gemini (free)' : 'Not configured', model: this.openai.model || DEFAULT_MODEL };
  }

  async _tryManaged(textRequest, options) {
    if (!this.managedAiClient || !this.getManagedAccess) return null;

    const access = await this.getManagedAccess();
    if (!access?.entitled) return null;

    options.onRequestStart?.('OpenCluely Managed');
    const result = await this.managedAiClient.generateText({
      prompt: textRequest.prompt || textRequest.instructions || '',
      history: textRequest.history || [],
      text: textRequest.text,
      skill: options.activeSkill,
      imageBase64: textRequest.imageBase64 || null,
      mimeType: textRequest.mimeType || null,
      onDelta: options.onDelta,
      signal: options.signal,
    });
    options.onFirstToken?.('OpenCluely Managed');
    return {
      ...result,
      metadata: {
        ...result.metadata,
        provider: result.metadata?.provider || 'OpenCluely Managed',
        mode: 'managed',
        requestId: options.requestId,
        hasImage: !!textRequest.imageBase64,
      },
    };
  }

  _geminiKey(tier) {
    if (tier === 'paid') return usableKey(this.credentials?.get('geminiPaid')) || usableKey(process.env.GEMINI_PAID_API_KEY) || usableKey(process.env.GEMINI_API_KEY);
    return usableKey(this.credentials?.get('geminiFree')) || usableKey(process.env.GEMINI_FREE_API_KEY);
  }

  _buildTextRequest(text, activeSkill, sessionHistory, programmingLanguage) {
    const request = this.gemini.buildGeminiRequest(text, activeSkill, sessionHistory, programmingLanguage);
    const prompt = request.systemInstruction?.parts?.map(part => part.text || '').join('\n') || '';
    const turns = (request.contents || []).slice(0, -1).map(item => ({
      role: item.role,
      content: (item.parts || []).map(part => part.text || '').join('\n')
    }));
    const last = turns[turns.length - 1];
    if (last?.role === 'user' && last.content.trim() === String(text || '').trim()) turns.pop();
    return { prompt, history: turns };
  }

  async _geminiWithKey(key, action) {
    const run = this.geminiQueue.then(async () => {
      const originalKey = process.env.GEMINI_API_KEY;
      const originalClient = this.gemini.client;
      const originalModel = this.gemini.model;
      const originalInitialized = this.gemini.isInitialized;
      try {
        process.env.GEMINI_API_KEY = key;
        this.gemini.initializeClient();
        return await action();
      } finally {
        if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = originalKey;
        this.gemini.client = originalClient;
        this.gemini.model = originalModel;
        this.gemini.isInitialized = originalInitialized;
      }
    });
    this.geminiQueue = run.catch(() => {});
    return run;
  }

  async _attempt(request, { activeSkill, programmingLanguage, onDelta, onFirstToken, onRequestStart, apiKey, provider, operation, signal }) {
    if (signal?.aborted) {
      throw Object.assign(new Error('LLM request aborted'), { name: 'AbortError', code: 'ABORT_ERR' });
    }
    if (provider === 'OpenAI') {
      onRequestStart?.(provider);
      return this.openai.generate({ ...request, apiKey, onDelta, onFirstToken, signal });
    }
    return this._geminiWithKey(apiKey, async () => {
      onRequestStart?.(provider);
      const result = await operation(onDelta);
      return { ...result, metadata: { ...result.metadata, provider, model: this.gemini.model } };
    });
  }

  async _run(textRequest, options) {
    try {
      const managed = await this._tryManaged(textRequest, options);
      if (managed) return managed;
    } catch (error) {
      const code = error?.code || '';
      if (error?.name === 'AbortError' || code === 'ABORT_ERR') throw error;
      // Fall through to BYOK only for auth/entitlement problems; provider failures stay visible.
      if (!['AUTH_REQUIRED', 'ENTITLEMENT_REQUIRED'].includes(code)) throw error;
    }

    const providers = [];
    const openaiKey = usableKey(this.credentials?.get('openai')) || usableKey(process.env.OPENAI_API_KEY);
    const paidKey = this._geminiKey('paid');
    const freeKey = this._geminiKey('free');
    if (openaiKey) providers.push({ name: 'OpenAI', apiKey: openaiKey });
    if (paidKey) providers.push({ name: 'Gemini (paid)', apiKey: paidKey });
    if (freeKey && freeKey !== paidKey) providers.push({ name: 'Gemini (free)', apiKey: freeKey });
    if (!providers.length) {
      throw new Error(
        'No LLM provider is configured. Log in with managed access (or Sign out + Log in again to refresh a short-lived session), or add an OpenAI/Gemini API key in Settings.'
      );
    }

    const startedAt = performance.now();
    const attempts = [];
    let firstTokenTimeMs = null;
    let lastError;
    for (let i = 0; i < providers.length; i++) {
      const provider = providers[i];
      let emitted = false;
      const markFirstToken = () => {
        if (firstTokenTimeMs !== null) return;
        firstTokenTimeMs = performance.now() - startedAt;
        options.onFirstToken?.(provider.name);
      };
      const onProviderDelta = delta => {
        emitted = true;
        markFirstToken();
        options.onDelta?.(delta);
      };
      try {
        if (options.signal?.aborted) {
          throw Object.assign(new Error('LLM request aborted'), { name: 'AbortError', code: 'ABORT_ERR' });
        }
        const attemptOptions = {
          ...options,
          provider: provider.name,
          apiKey: provider.apiKey,
          onDelta: onProviderDelta,
          onRequestStart: () => options.onRequestStart?.(provider.name),
          onFirstToken: markFirstToken,
          operation: options.geminiOperation,
          signal: options.signal,
        };
        let result;
        try {
          result = await this._attempt(textRequest, attemptOptions);
        } catch (error) {
          const type = classifyError(error);
          const retryAfterMs = Number(error.retryAfter) * 1000;
          const retryableStatus = provider.name === 'OpenAI'
            && !emitted
            && [429, 503].includes(error.status)
            && ['RATE_LIMIT_ERROR', 'TEMPORARY_ERROR'].includes(type)
            && (!Number.isFinite(retryAfterMs) || retryAfterMs <= 2000);
          if (!retryableStatus) throw error;
          await new Promise(resolve => setTimeout(resolve, Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? retryAfterMs : 250));
          result = await this._attempt(textRequest, attemptOptions);
        }
        return {
          ...result,
          metadata: {
            ...result.metadata,
            provider: provider.name,
            model: result.metadata?.model || (provider.name === 'OpenAI' ? this.openai.model : this.gemini.model),
            timeToFirstTokenMs: firstTokenTimeMs,
            processingTime: performance.now() - startedAt,
            usedFallback: i > 0,
            fallbackProviders: attempts,
            requestId: options.requestId,
            mode: 'byok',
          }
        };
      } catch (error) {
        lastError = error;
        const type = classifyError(error);
        attempts.push({ provider: provider.name, errorType: type });
        const canFallback = i < providers.length - 1 && ['TEMPORARY_ERROR', 'RATE_LIMIT_ERROR', 'QUOTA_ERROR'].includes(type);
        if (!canFallback || (type === 'TEMPORARY_ERROR' && emitted && error.status == null)) {
          const message = friendlyError(error);
          throw Object.assign(new Error(message), { provider: provider.name, errorType: type, cause: error });
        }
        if (emitted) options.onReset?.();
      }
    }
    throw lastError || new Error('All configured LLM providers failed.');
  }

  async processTextWithSkillStream(text, activeSkill, sessionHistory = [], programmingLanguage = null, onDelta = null, timing = {}) {
    const responseLanguage = resolveCodeLanguage(text, programmingLanguage, activeSkill);
    const request = this._buildTextRequest(text, activeSkill, sessionHistory, responseLanguage);
    const context = this.getCandidateContext();
    const prompt = [request.prompt, require('./prompt-builder').buildInterviewInstructions({ ...context, activeSkill, hasSpeechTranscript: timing.hasSpeechTranscript, existingInstructions: request.prompt })]
      .filter(Boolean).join('\n\n');
    const run = requestToRun => this._run(requestToRun, {
      requestId: timing.requestId,
      signal: timing.signal,
      activeSkill,
      programmingLanguage: responseLanguage,
      onDelta,
      onRequestStart: timing.onRequestStart,
      onFirstToken: timing.onFirstToken,
      onReset: timing.onReset,
      geminiOperation: onProviderDelta => this.gemini.processTextWithSkillStream(requestToRun.text, activeSkill, sessionHistory, responseLanguage, onProviderDelta, requestToRun.prompt)
    });
    const result = await run({ ...request, prompt, text });

    if (!hasCodeLanguageMismatch(result.response, responseLanguage)) {
      return { ...result, metadata: { ...result.metadata, programmingLanguage: responseLanguage || null } };
    }

    const languageName = languageDisplayName(responseLanguage);
    console.warn('Model returned code in a different language; requesting a correction', {
      skill: activeSkill,
      selectedLanguage: languageName,
      requestId: timing.requestId
    });
    timing.onReset?.();

    const correctionText = `Original user request:\n${text}\n\nDraft answer containing code in the wrong language:\n${result.response}\n\nRewrite the answer to the original request. Keep all code valid in ${languageName}, replace the implementation rather than merely changing its code-fence label, and preserve useful explanation. Return only the corrected answer.`;
    const corrected = await run({
      ...request,
      prompt: `${prompt}\n\nSELECTED IMPLEMENTATION LANGUAGE: ${languageName}. The code must actually use this language; matching only the code-fence label is insufficient.`,
      history: request.history,
      text: correctionText
    });

    if (hasCodeLanguageMismatch(corrected.response, responseLanguage)) {
      console.error('Corrected response still uses the wrong programming language', {
        skill: activeSkill,
        selectedLanguage: languageName,
        requestId: timing.requestId
      });
      return {
        ...corrected,
        response: `I couldn't produce code in the selected ${languageName} language. Please retry the request.`,
        metadata: { ...corrected.metadata, languageValidationFailed: true, languageCorrectionAttempted: true }
      };
    }

    return { ...corrected, metadata: { ...corrected.metadata, programmingLanguage: responseLanguage, languageCorrectionAttempted: true } };
  }

  async processImageWithSkillStream(imageBuffer, mimeType, activeSkill, sessionHistory = [], programmingLanguage = null, onDelta = null, timing = {}) {
    const context = this.getCandidateContext();
    const skillPrompt = require('../../prompt-loader').promptLoader.getSkillPrompt(activeSkill, programmingLanguage) || '';
    const instructions = [skillPrompt, require('./prompt-builder').buildInterviewInstructions({ ...context, activeSkill, existingInstructions: skillPrompt })]
      .filter(Boolean).join('\n\n');
    const safeMime = mimeType || 'image/png';
    const imageBase64 = Buffer.from(imageBuffer).toString('base64');
    const dataUrl = `data:${safeMime};base64,${imageBase64}`;
    const history = (sessionHistory || []).filter(turn => turn?.content).map(turn => ({ role: turn.role, content: turn.content }));
    const text = 'An image is attached. Read the interview/technical question from the image and answer it directly and accurately. Do not ask the user to re-upload or type the question.';
    const input = history.map(turn => ({ role: turn.role === 'model' ? 'assistant' : 'user', content: turn.content }));
    input.push({ role: 'user', content: [{ type: 'input_text', text }, { type: 'input_image', image_url: dataUrl }] });
    // Include prompt + image fields so managed AI can handle screenshots (not BYOK-only).
    const request = {
      prompt: instructions,
      instructions,
      history,
      input,
      text,
      imageBase64,
      mimeType: safeMime,
    };
    return this._run(request, {
      requestId: timing.requestId,
      signal: timing.signal,
      activeSkill,
      programmingLanguage,
      onDelta,
      onFirstToken: timing.onFirstToken,
      onReset: timing.onReset,
      geminiOperation: onProviderDelta => this.gemini.processImageWithSkillStream(imageBuffer, mimeType, activeSkill, sessionHistory, programmingLanguage, onProviderDelta, instructions)
    });
  }
}

module.exports = ProviderManager;
