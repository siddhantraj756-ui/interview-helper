const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const speechService = require('../src/services/speech.service');

test('speech initialization preserves the native URL parser for update feeds', () => {
  assert.equal(global.URL, require('node:url').URL);
  const feed = new URL('latest.yml', 'http://127.0.0.1:18937/feed/');
  assert.equal(feed.pathname, '/feed/latest.yml');
  assert.equal(feed.host, '127.0.0.1:18937');
});

function createService() {
  const service = Object.create(Object.getPrototypeOf(speechService));
  EventEmitter.call(service);
  Object.assign(service, {
    provider: 'whisper',
    isRecording: true,
    performanceRequestId: 'rolling-transcription-test',
    transcriptionQueue: Promise.resolve(),
    transcriptionInFlight: false,
    interimTranscriptionInFlight: false,
    interimTranscriptionIntervalMs: 1200,
    interimLastScheduledSpeechMs: 0,
    whisperUtteranceSequence: 1,
    activeWhisperUtteranceId: 1,
    vadSpeaking: true,
    vadSpeechMs: 1200,
    segmentBuffers: [Buffer.from('audio')],
    segmentBytes: 5,
    _emitTranscriptionStarted() {},
    _isHallucinatedTranscript: () => false
  });
  return service;
}

test('rolling Whisper partial is followed by the reconciled final transcript', async () => {
  const service = createService();
  const events = [];
  let activeTranscriptions = 0;
  let maxActiveTranscriptions = 0;
  let transcriptionCount = 0;
  service._transcribeWhisperBuffer = async audio => {
    transcriptionCount++;
    activeTranscriptions++;
    maxActiveTranscriptions = Math.max(maxActiveTranscriptions, activeTranscriptions);
    await new Promise(resolve => setTimeout(resolve, 5));
    activeTranscriptions--;
    return transcriptionCount === 1 ? 'partial words' : 'final words';
  };
  service.on('interim-transcription', (text, details) => events.push(['interim', text, details]));
  service.on('transcription', (text, details) => events.push(['final', text, details]));

  service._maybeScheduleWhisperInterim();
  const finalTask = service._flushWhisperSegment({ final: true, utteranceId: 1 });
  assert.equal(service.segmentBytes, 0);
  await finalTask;

  assert.deepEqual(events.map(([type, text]) => [type, text]), [
    ['interim', 'partial words'],
    ['final', 'final words'],
    ['interim', '']
  ]);
  assert.equal(maxActiveTranscriptions, 1);
});

test('queued partials are suppressed after recording stops', async () => {
  const service = createService();
  const events = [];
  let releasePartial;
  let partialStarted;
  let transcriptionCount = 0;
  const started = new Promise(resolve => { partialStarted = resolve; });
  const partialGate = new Promise(resolve => { releasePartial = resolve; });
  service._transcribeWhisperBuffer = async audio => {
    transcriptionCount++;
    if (transcriptionCount === 1) {
      partialStarted();
      await partialGate;
      return 'stale partial';
    }
    return 'final words';
  };
  service.on('interim-transcription', (text, details) => events.push(['interim', text, details]));
  service.on('transcription', (text, details) => events.push(['final', text, details]));

  service._maybeScheduleWhisperInterim();
  await started;
  const finalTask = service._flushWhisperSegment({ final: true, utteranceId: 1 });
  service.isRecording = false;
  releasePartial();
  await finalTask;

  assert.deepEqual(events.map(([type, text]) => [type, text]), [
    ['final', 'final words'],
    ['interim', '']
  ]);
});

test('submit boundary waits for the stopped transcription to finish', async () => {
  const service = createService();
  service.isRecording = false;
  service.segmentBytes = 0;
  let finishStop;
  service._stopPromise = new Promise(resolve => { finishStop = resolve; });

  let finalized = false;
  const flush = service.flushCurrentAudioForSubmit().then(() => {
    finalized = true;
  });
  await Promise.resolve();
  assert.equal(finalized, false);

  finishStop();
  await flush;
  assert.equal(finalized, true);
});
