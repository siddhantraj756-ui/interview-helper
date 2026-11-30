const test = require('node:test');
const assert = require('node:assert/strict');
const speechService = require('../src/services/speech.service');
const llmService = require('../src/services/llm.service');

test('Gemini speech queues WAV transcription and stop waits for it to finish', async (t) => {
  const original = {
    provider: speechService.provider,
    available: speechService.available,
    whisperCommand: speechService.whisperCommand,
    speechConfig: speechService.speechConfig,
    performanceRequestId: speechService.performanceRequestId,
    transcriptionStartedEmitted: speechService.transcriptionStartedEmitted,
    isProcessingAudio: speechService.isProcessingAudio,
    geminiTranscriptionQueue: speechService.geminiTranscriptionQueue,
    transcribeAudio: llmService.transcribeAudio
  };
  let resolveTranscription;
  let transcriptionCallStarted;
  const transcriptionCall = new Promise((resolve) => {
    transcriptionCallStarted = resolve;
  });
  const emittedTranscriptions = [];
  const onTranscription = (text, timing) => emittedTranscriptions.push({ text, timing });

  llmService.transcribeAudio = (audio, mimeType) => {
    transcriptionCallStarted({ audio, mimeType });
    return new Promise((resolve) => {
      resolveTranscription = resolve;
    });
  };
  speechService.on('transcription', onTranscription);
  t.after(() => {
    speechService.removeListener('transcription', onTranscription);
    speechService._cleanup();
    speechService.provider = original.provider;
    speechService.available = original.available;
    speechService.whisperCommand = original.whisperCommand;
    speechService.speechConfig = original.speechConfig;
    speechService.performanceRequestId = original.performanceRequestId;
    speechService.transcriptionStartedEmitted = original.transcriptionStartedEmitted;
    speechService.isProcessingAudio = original.isProcessingAudio;
    speechService.geminiTranscriptionQueue = original.geminiTranscriptionQueue;
    speechService._resetVadState();
    llmService.transcribeAudio = original.transcribeAudio;
  });

  speechService.provider = 'gemini';
  speechService.available = true;
  speechService._startGeminiRecording();
  speechService.performanceRequestId = 'gemini-speech-test';

  for (let chunk = 0; chunk < 5; chunk += 1) {
    const audio = Buffer.alloc(3200);
    for (let offset = 0; offset < audio.length; offset += 2) {
      audio.writeInt16LE(2500, offset);
    }
    speechService.handleAudioChunkFromRenderer(audio);
  }
  for (let chunk = 0; chunk < 10; chunk += 1) {
    speechService.handleAudioChunkFromRenderer(Buffer.alloc(3200));
  }

  assert.equal(speechService.isAvailable(), true);
  assert.equal(speechService.getStatus().isInitialized, true);
  const stopPromise = speechService.stopRecording();
  assert.equal(speechService.isProcessingAudio, true);

  let timeout;
  const call = await Promise.race([
    transcriptionCall,
    new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('Gemini transcription did not start')), 1000);
    })
  ]);
  clearTimeout(timeout);
  assert.equal(call.mimeType, 'audio/wav');
  assert.equal(call.audio.subarray(0, 4).toString('ascii'), 'RIFF');

  resolveTranscription('  recognized words  ');
  await stopPromise;

  assert.deepEqual(emittedTranscriptions.map(({ text }) => text), ['recognized words']);
  assert.equal(emittedTranscriptions[0].timing.requestId, 'gemini-speech-test');
  assert.equal(speechService.isProcessingAudio, false);
});
