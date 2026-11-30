const test = require('node:test');
const assert = require('node:assert/strict');
const config = require('../src/core/config');
const llmService = require('../src/services/llm.service');

test('Gemini audio transcription falls back to the other request transport', async (t) => {
  const original = {
    isInitialized: llmService.isInitialized,
    requestCount: llmService.requestCount,
    errorCount: llmService.errorCount,
    executeRequest: llmService.executeRequest,
    executeAlternativeRequest: llmService.executeAlternativeRequest
  };
  t.after(() => {
    llmService.isInitialized = original.isInitialized;
    llmService.requestCount = original.requestCount;
    llmService.errorCount = original.errorCount;
    llmService.executeRequest = original.executeRequest;
    llmService.executeAlternativeRequest = original.executeAlternativeRequest;
  });

  llmService.isInitialized = true;
  const requestOrder = [];
  const networkError = Object.assign(new Error('fetch failed'), {
    errorAnalysis: { type: 'NETWORK_ERROR' }
  });
  llmService.executeRequest = async () => {
    requestOrder.push('sdk');
    if (requestOrder.length === 1) {
      throw networkError;
    }
    return 'recognized words';
  };
  llmService.executeAlternativeRequest = async () => {
    requestOrder.push('https');
    if (requestOrder.length === 1) {
      throw networkError;
    }
    return 'recognized words';
  };

  const preferAlternative = !!config.get('llm.gemini.enableFallbackMethod');
  const result = await llmService.transcribeAudio(Buffer.alloc(44), 'audio/wav');

  assert.equal(result, 'recognized words');
  assert.deepEqual(requestOrder, preferAlternative ? ['https', 'sdk'] : ['sdk', 'https']);
});
