const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const WebSocket = require('ws');
const CloudSpeechClient = require('../src/services/cloud-speech.client');
const { whisperEnv, whisperCommand } = require('../src/core/whisper-env');

function renderer(t, platform, getDisplayMedia) {
  const source = fs.readFileSync(require.resolve('../src/ui/main-window'), 'utf8');
  const electronAPI = {
    platform,
    sendAudioChunk: t.mock.fn(),
    reportAudioCaptureError: t.mock.fn(),
    reportSystemAudioCaptureReady: t.mock.fn(),
    stopSpeechRecognition: t.mock.fn(async () => {}),
  };
  const mediaDevices = { getDisplayMedia: t.mock.fn(getDisplayMedia), getUserMedia: t.mock.fn() };
  const UI = vm.runInNewContext(source + '\nMainWindowUI', {
    window: {
      electronAPI,
      AudioContext: class {
        state = 'running';
        sampleRate = 16000;
        createMediaStreamSource() { return { connect() {} }; }
        createScriptProcessor() { return { connect() {}, disconnect() {} }; }
        createGain() { return { gain: {}, connect() {} }; }
        async close() {}
      },
    },
    MediaStream: class {}, navigator: { mediaDevices }, setTimeout, clearTimeout,
    console: { info() {}, log() {}, warn() {}, error() {} },
  });
  const ui = Object.assign(Object.create(UI.prototype), { _captureGeneration: 0 });
  return { ui, mediaDevices, electronAPI };
}

for (const platform of ['darwin', 'win32']) {
  test(platform + ' stops video immediately and reuses live audio for local fallback', async t => {
    const video = { stop: t.mock.fn() };
    const audio = { readyState: 'live', stop: t.mock.fn(), addEventListener() {} };
    const { ui, mediaDevices, electronAPI } = renderer(t, platform, async () => ({
      getTracks: () => [audio, video], getAudioTracks: () => [audio], getVideoTracks: () => [video],
    }));
    await ui._startRendererAudioCapture('listen');
    await ui._startRendererAudioCapture('listen');
    assert.equal(mediaDevices.getDisplayMedia.mock.callCount(), 1);
    assert.equal(mediaDevices.getUserMedia.mock.callCount(), 0);
    assert.equal(video.stop.mock.callCount(), 1);
    assert.equal(audio.stop.mock.callCount(), 0);
    assert.equal(electronAPI.reportSystemAudioCaptureReady.mock.callCount(), 2);
    const [details] = electronAPI.reportSystemAudioCaptureReady.mock.calls[0].arguments;
    assert.equal(details.microphoneRequested, false);
    assert.equal(details.requestId, 'listen');
    ui._scriptNode.onaudioprocess({ inputBuffer: { getChannelData: () => [-1, 0, 1] } });
    const [pcm] = electronAPI.sendAudioChunk.mock.calls[0].arguments;
    assert.deepEqual([...new Int16Array(pcm)], [-32768, 0, 32767]);
    ui._stopRendererAudioCapture();
    assert.equal(audio.stop.mock.callCount(), 1);
  });

  test(platform + ' uses display audio only and never falls back to a microphone', async t => {
    const video = { stop: t.mock.fn() };
    const stream = { getTracks: () => [video], getAudioTracks: () => [] };
    const { ui, mediaDevices, electronAPI } = renderer(t, platform, async () => stream);
    await ui._startRendererAudioCapture('listen');
    const [options] = mediaDevices.getDisplayMedia.mock.calls[0].arguments;
    assert.deepEqual({ ...options }, { audio: true, video: true });
    assert.equal(mediaDevices.getUserMedia.mock.callCount(), 0);
    assert.equal(video.stop.mock.callCount(), 1);
    assert.equal(electronAPI.reportSystemAudioCaptureReady.mock.callCount(), 0);
    assert.equal(electronAPI.stopSpeechRecognition.mock.callCount(), 1);
    const [message, id] = electronAPI.reportAudioCaptureError.mock.calls[0].arguments;
    assert.equal(id, 'listen');
    assert.match(message, platform === 'darwin' ? /Screen & System Audio Recording/ : /Windows/);
  });
}

test('a macOS desktop capture denial does not terminate the app before the UI can recover', () => {
  const { logger } = require('../src/core/logger');
  assert.equal(logger.exitOnError('Failed to get sources.'), process.platform !== 'darwin');
  assert.equal(logger.exitOnError(new Error('Failed to get sources.')), process.platform !== 'darwin');
  assert.equal(logger.exitOnError(new Error('Unexpected failure')), true);
});

test('macOS reports a denied capture and discards late streams after stop', async t => {
  let grant;
  const { ui, mediaDevices, electronAPI } = renderer(t, 'darwin', async () => {
    if (!grant) return new Promise(resolve => { grant = resolve; });
    throw Object.assign(new Error('Error starting capture'), { name: 'AbortError' });
  });
  const pending = ui._startRendererAudioCapture('one');
  await ui._startRendererAudioCapture('one');
  assert.equal(mediaDevices.getDisplayMedia.mock.callCount(), 1);
  ui._stopRendererAudioCapture();
  const track = { stop: t.mock.fn() };
  grant({ getTracks: () => [track] });
  await pending;
  assert.equal(track.stop.mock.callCount(), 1);
  assert.equal(electronAPI.reportAudioCaptureError.mock.callCount(), 0);
  await ui._startRendererAudioCapture('two');
  assert.equal(electronAPI.reportAudioCaptureError.mock.calls[0].arguments[1], 'two');
  assert.equal(electronAPI.stopSpeechRecognition.mock.callCount(), 1);
  assert.equal(mediaDevices.getUserMedia.mock.callCount(), 0);
});

test('cloud speech accepts early readiness and PCM only from the armed hub', { timeout: 5000 }, async t => {
  const server = http.createServer((_req, res) => res.end(JSON.stringify({ sessionId: 'test' })));
  const sockets = new WebSocket.Server({ server });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = new CloudSpeechClient({
    getApiBaseUrl: () => 'http://127.0.0.1:' + server.address().port,
    getAccessToken: () => 'test',
  });
  t.after(async () => {
    await client.stopSession({ flush: false });
    for (const ws of sockets.clients) ws.terminate();
    sockets.close();
    server.close();
  });

  // Exercise the actual IPC gates without starting a GUI in the Node test runner.
  const ipcMain = Object.assign(new EventEmitter(), { handle() {} });
  const electron = require.resolve('electron');
  const handlers = require.resolve('../src/main/ipc-handlers');
  const original = require.cache[electron];
  const originalHandlers = require.cache[handlers];
  t.after(() => {
    if (original) require.cache[electron] = original;
    else delete require.cache[electron];
    if (originalHandlers) require.cache[handlers] = originalHandlers;
    else delete require.cache[handlers];
  });
  require.cache[electron] = { loaded: true, exports: { ipcMain } };
  delete require.cache[handlers];
  const { registerIpcHandlers } = require(handlers);
  const sender = {};
  const ctrl = {
    _usingCloudSpeech: true, _systemAudioCaptureArmed: true, _activeAudioRequestId: 'current',
    _audioChunkDiagnostic: { chunks: 0, bytes: 0, peakRms: 0, startedAt: Date.now() },
  };
  registerIpcHandlers(ctrl, {
    cloudSpeechClient: client, logger: { info() {}, warn() {} },
    windowManager: { getWindow: () => ({ webContents: sender, isDestroyed: () => false }) },
  });
  const started = t.mock.fn();
  const requested = t.mock.fn();
  client.on('recording-started', started);
  client.on('capture-requested', requested);
  client.armAudioPipeline();
  const connected = once(sockets, 'connection');
  const session = client.startSession();
  const [ws] = await connected;
  const received = once(ws, 'message');
  const ready = (contents, requestId) => ipcMain.emit('system-audio-capture-ready', { sender: contents }, { requestId });
  ready({}, 'current');
  ready(sender, 'old');
  assert.equal(client._captureReadyPending, false);
  ready(sender, 'current');
  const buffer = Buffer.from([12, 34]);
  ipcMain.emit('audio-chunk', { sender: {} }, { buffer });
  ipcMain.emit('audio-chunk', { sender }, { buffer });
  assert.equal(ctrl._audioChunkDiagnostic.chunks, 1);
  assert.equal(started.mock.callCount(), 0);
  ws.send(JSON.stringify({ type: 'ready' }));
  await session;
  assert.equal(started.mock.callCount(), 1);
  assert.equal(requested.mock.callCount(), 0);
  assert.deepEqual((await received)[0], buffer);
  const stopped = new Promise(resolve => client.once('recording-stopped', resolve));
  const errors = t.mock.fn();
  client.on('error', errors);
  ws.send(JSON.stringify({ type: 'error', message: 'Recognizer stopped' }));
  await stopped;
  assert.equal(errors.mock.callCount(), 1);
  assert.equal(client.isAudioPipelineArmed(), false);
});

test('Whisper uses the Mac certificate bundle without overriding user or Windows settings', () => {
  const env = {};
  assert.equal(whisperEnv(env, 'win32'), env);
  for (const custom of [{ SSL_CERT_FILE: 'custom.pem' }, { SSL_CERT_DIR: 'custom' }]) {
    assert.equal(whisperEnv(custom, 'darwin'), custom);
  }
  if (fs.existsSync('/etc/ssl/cert.pem')) {
    assert.equal(whisperEnv(env, 'darwin').SSL_CERT_FILE, '/etc/ssl/cert.pem');
    assert.deepEqual(env, {});
  }
});

test('Mac Whisper runs a shared virtual environment with its installed PyTorch architecture', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'whisper test '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const venv = path.join(root, '.venv-whisper');
  const wheel = path.join(venv, 'lib', 'python3.12', 'site-packages', 'torch-2.2.2.dist-info', 'WHEEL');
  fs.mkdirSync(path.dirname(wheel), { recursive: true });
  const python = path.join(venv, 'bin', 'python');
  const args = ['-m', 'whisper'];
  fs.writeFileSync(wheel, 'Tag: cp312-cp312-macosx_11_0_x86_64\n');
  assert.deepEqual(whisperCommand(python, args, 'win32', 'x64'), [python, args]);
  assert.deepEqual(whisperCommand('python3', args, 'darwin', 'arm64'), ['python3', args]);
  if (process.platform !== 'darwin') return;
  assert.deepEqual(whisperCommand(python, args, 'darwin', 'arm64'),
    ['/usr/bin/arch', ['-x86_64', python, ...args]]);
  fs.writeFileSync(wheel, 'Tag: cp312-cp312-macosx_11_0_arm64\n');
  assert.deepEqual(whisperCommand(python, args, 'darwin', 'arm64'), [python, args]);
});
