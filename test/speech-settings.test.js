const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const speechService = require('../src/services/speech.service');

test('Whisper probe rejects missing script errors that mention Whisper', () => {
  const service = Object.create(Object.getPrototypeOf(speechService));
  const missingScript = path.join(os.tmpdir(), `missing-whisper-script-${process.pid}.py`);

  assert.equal(service._probeWhisperCandidate({
    command: process.execPath,
    baseArgs: [missingScript]
  }), null);
});

test('Whisper settings use configured values and manual capture defaults', () => {
  const service = Object.create(Object.getPrototypeOf(speechService));
  service.runtimeSettings = {
    whisperModel: 'tiny',
    whisperLanguage: 'fr',
    whisperDevice: 'cpu',
    whisperCaptureMode: 'vad',
    whisperSegmentMs: '5000'
  };

  const envKeys = [
    'WHISPER_MODEL',
    'WHISPER_LANGUAGE',
    'WHISPER_DEVICE',
    'WHISPER_CAPTURE_MODE',
    'WHISPER_SEGMENT_MS'
  ];
  const originalEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));

  try {
    process.env.WHISPER_MODEL = 'tiny';
    process.env.WHISPER_LANGUAGE = 'fr';
    process.env.WHISPER_DEVICE = 'cpu';
    process.env.WHISPER_CAPTURE_MODE = 'vad';
    process.env.WHISPER_SEGMENT_MS = '5000';

    assert.equal(service._getWhisperModel(), 'tiny');
    assert.equal(service._getWhisperLanguage(), 'fr');
    assert.equal(service._getWhisperDevice(), 'cpu');
    assert.equal(service._getWhisperCaptureMode(), 'manual');
    assert.equal(service._isManualCaptureMode(), true);
    assert.equal(service._isVadEnabled(), true);
    assert.equal(service._getWhisperSegmentMs(), 5000);
    assert.equal(service._getMaxUtteranceMs(), 8000);
  } finally {
    for (const key of envKeys) {
      if (originalEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = originalEnv[key];
      }
    }
  }
});

test('Manual Whisper capture buffers audio until submit', async () => {
  const service = Object.create(Object.getPrototypeOf(speechService));
  Object.assign(service, {
    provider: 'whisper',
    isRecording: true,
    runtimeSettings: {},
    interimTranscriptionIntervalMs: 10000,
    interimLastScheduledSpeechMs: 0,
    segmentBuffers: [],
    segmentBytes: 0,
    whisperUtteranceSequence: 0
  });
  service._resetVadState();

  const flushes = [];
  service._flushWhisperSegment = ({ final, utteranceId }) => {
    flushes.push({ final, utteranceId });
    service.segmentBuffers = [];
    service.segmentBytes = 0;
    return Promise.resolve();
  };
  const speechChunk = Buffer.alloc(3200);
  for (let offset = 0; offset < speechChunk.length; offset += 2) {
    speechChunk.writeInt16LE(5000, offset);
  }
  const silenceChunk = Buffer.alloc(3200);

  for (let i = 0; i < 3; i++) service._ingestWhisperAudio(speechChunk);
  for (let i = 0; i < 3; i++) service._ingestWhisperAudio(silenceChunk);

  assert.deepEqual(flushes, []);
  assert.equal(service.segmentBytes, speechChunk.length * 3 + silenceChunk.length * 3);

  await service.flushCurrentAudioForSubmit();

  assert.deepEqual(flushes, [{ final: true, utteranceId: 1 }]);
  assert.equal(service.segmentBytes, 0);
});
