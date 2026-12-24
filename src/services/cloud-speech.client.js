const http = require('http');
const https = require('https');
const { EventEmitter } = require('events');
const { URL } = require('url');
// The browser WebSocket constructor cannot send authorization headers.
const WebSocket = require('ws');
const { clientVersionHeaders } = require('../core/client-version');

async function readJsonResponse(res) {
  const chunks = [];
  for await (const chunk of res) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  let body;
  try {
    body = raw ? JSON.parse(raw) : {};
  } catch (_) {
    body = { message: raw };
  }
  return { ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, body };
}

function requestJson(method, urlString, { headers = {}, bodyObj } = {}) {
  const body = bodyObj === undefined ? null : JSON.stringify(bodyObj);
  const url = new URL(urlString);
  const lib = url.protocol === 'https:' ? https : http;

  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method,
        headers: {
          Accept: 'application/json',
          ...clientVersionHeaders(),
          ...(body
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(body),
              }
            : {}),
          ...headers,
        },
      },
      (res) => resolve(readJsonResponse(res))
    );
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('Timed out connecting to cloud speech')));
    if (body) req.write(body);
    req.end();
  });
}

class CloudSpeechClient extends EventEmitter {
  constructor({ getApiBaseUrl, getAccessToken, getSessionHeaders = () => ({}), onUnauthorized = null, onUpdateRequired }) {
    super();
    this.getApiBaseUrl = getApiBaseUrl;
    this.getAccessToken = getAccessToken;
    this.getSessionHeaders = getSessionHeaders;
    this.onUnauthorized = onUnauthorized;
    this.onUpdateRequired = onUpdateRequired;
    this.isRecording = false;
    this.sessionId = null;
    this.ws = null;
    this._statusCache = null;
    this._statusAt = 0;
    this._stopInFlight = null;
    this._starting = false;
    this._startAudioBuffer = [];
    this._startAudioBytes = 0;
    this._maxStartAudioBytes = 16000 * 2 * 4; // ~4s PCM16 mono
    this._captureReadyPending = false;
    this.useRendererCapture = true;
    this.provider = 'cloud-azure';
  }

  _handleUnauthorized(message, token) {
    try {
      this.onUnauthorized?.(message || 'Session expired. Please log in again.', token);
    } catch (_) {}
  }

  getApiBaseUrlValue() {
    return String(this.getApiBaseUrl() || 'http://127.0.0.1:8787')
      .replace(/\/$/, '')
      .replace('://localhost', '://127.0.0.1');
  }

  async fetchStatus({ force = false } = {}) {
    const now = Date.now();
    if (!force && this._statusCache && now - this._statusAt < 30_000) {
      return this._statusCache;
    }
    let token;
    try { token = await this.getAccessToken(); }
    catch { return {available:false,reason:'API_UNREACHABLE'}; }
    if (!token) {
      this._statusCache = { available: false, reason: 'AUTH_REQUIRED' };
      this._statusAt = now;
      return this._statusCache;
    }
    try {
      const res = await requestJson('GET', `${this.getApiBaseUrlValue()}/v1/speech/status`, {
        headers: { ...this.getSessionHeaders(), Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        if (res.status === 426) this.onUpdateRequired?.(res.body);
        // Status polls must not wipe the desktop session on 401 (expired
        // legacy Clerk JWT / brief API mismatch). Only session start/use does.
        this._statusCache = {
          available: false,
          reason: res.body.error || 'SPEECH_STATUS_FAILED',
          message: res.body.message,
          status: res.status,
        };
      } else {
        this._statusCache = {
          available: !!res.body.entitlements?.managedSpeech,
          azureSpeechConfigured: !!res.body.azureSpeechConfigured,
          platformAiConfigured: !!res.body.platformAiConfigured,
          entitlements: res.body.entitlements,
        };
      }
    } catch (err) {
      this._statusCache = { available: false, reason: 'API_UNREACHABLE', message: err.message };
    }
    this._statusAt = now;
    return this._statusCache;
  }

  async isAvailable() {
    const status = await this.fetchStatus();
    return !!status.available;
  }

  getStatus() {
    return {
      isRecording: this.isRecording,
      provider: this.provider,
      available: !!this._statusCache?.available,
      sessionId: this.sessionId,
      mode: 'managed-cloud',
    };
  }

  clearStatusCache() {
    this._statusCache = null;
    this._statusAt = 0;
  }

  _clearStartAudioBuffer() {
    this._startAudioBuffer = [];
    this._startAudioBytes = 0;
  }

  _queueStartAudio(buffer) {
    while (this._startAudioBuffer.length && this._startAudioBytes + buffer.length > this._maxStartAudioBytes) {
      this._startAudioBytes -= this._startAudioBuffer.shift().length;
    }
    if (this._startAudioBytes + buffer.length > this._maxStartAudioBytes) return;
    this._startAudioBuffer.push(buffer);
    this._startAudioBytes += buffer.length;
  }

  _flushStartAudioBuffer() {
    const openState = this.ws && (this.ws.readyState === 1 || this.ws.readyState === this.ws.OPEN);
    if (!openState || !this._startAudioBuffer.length) {
      this._clearStartAudioBuffer();
      return;
    }
    for (const chunk of this._startAudioBuffer) {
      try {
        this.ws.send(chunk);
      } catch (_) {
        break;
      }
    }
    this._clearStartAudioBuffer();
  }

  /** Begin accepting/buffering renderer PCM before the WS session is fully ready. */
  armAudioPipeline() {
    this._starting = true;
    this._captureReadyPending = false;
    this._clearStartAudioBuffer();
  }

  /** True while a cloud session is connecting or already live (for display-media trust). */
  isAudioPipelineArmed() {
    return !!(this._starting || this.isRecording);
  }

  async startSession({ prompt = '', history = [], skill = 'interview', autoRespond = true, language = 'en-US' } = {}) {
    if (this._stopInFlight) {
      try {
        await this._stopInFlight;
      } catch (_) { /* previous stop best-effort */ }
      this._stopInFlight = null;
    }

    if (this.isRecording) {
      const openState = this.ws && (this.ws.readyState === 1 || this.ws.readyState === this.ws.OPEN);
      if (openState) {
        return this.getStatus();
      }
      // Stale session flag after a bad stop — clear and continue with a fresh start.
      this._cleanupSocket();
      this.isRecording = false;
    }

    const captureAlreadyRequested = this._starting;
    if (!captureAlreadyRequested) this.armAudioPipeline();

    let token;
    try { token = await this.getAccessToken(); }
    catch (err) {
      this._starting = false;
      this._clearStartAudioBuffer();
      throw err;
    }
    if (!token) {
      this._starting = false;
      this._clearStartAudioBuffer();
      throw Object.assign(new Error('Log in to use managed cloud speech'), { code: 'AUTH_REQUIRED' });
    }

    const apiBase = this.getApiBaseUrlValue();
    let created;
    try {
      created = await requestJson('POST', `${apiBase}/v1/speech/sessions`, {
        headers: { ...this.getSessionHeaders(), Authorization: `Bearer ${token}` },
        bodyObj: { prompt, history, skill, autoRespond, language },
      });
    } catch (err) {
      this._starting = false;
      this._clearStartAudioBuffer();
      throw err;
    }

    if (!created.ok) {
      this._starting = false;
      this._clearStartAudioBuffer();
      if (created.status === 426) this.onUpdateRequired?.(created.body);
      if (created.status === 401) {
        this._handleUnauthorized(created.body.message, token);
      }
      throw Object.assign(new Error(created.body.message || 'Could not create speech session'), {
        code: created.body.error || 'SPEECH_SESSION_FAILED',
        status: created.status,
      });
    }

    this.sessionId = created.body.sessionId;
    // Only send the bearer token to the API that created the session.
    const wsUrl = new URL(`${apiBase}/v1/speech/ws`.replace(/^http/, 'ws'));
    wsUrl.searchParams.set('sessionId', this.sessionId);

    try {
      await new Promise((resolve, reject) => {
        let settled = false;
        const ws = new WebSocket(wsUrl, {
          headers: { ...clientVersionHeaders(), ...this.getSessionHeaders(), Authorization: `Bearer ${token}` },
        });
        this.ws = ws;

        const fail = (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this._starting = false;
          this._clearStartAudioBuffer();
          this._cleanupSocket();
          reject(err instanceof Error ? err : new Error(String(err)));
        };
        const timer = setTimeout(() => fail(new Error('Timed out waiting for cloud speech session')), 15000);

        const onMessage = (data) => {
          if (this.ws !== ws) return;
          let raw = data;
          if (data && typeof data === 'object' && data.data !== undefined) raw = data.data;
          let msg;
          try {
            const text = typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8');
            msg = JSON.parse(text);
          } catch (_) {
            return;
          }
          // A startup failure is handled by the controller's local fallback.
          if (!settled && msg.type === 'error') {
            return fail(Object.assign(new Error(msg.message || 'Cloud speech failed'), { code: msg.code }));
          }
          this._handleServerMessage(msg);
          if (!settled && msg.type === 'ready') {
            settled = true;
            clearTimeout(timer);
            this.isRecording = true;
            this._starting = false;
            this._flushStartAudioBuffer();
            if (this._captureReadyPending) {
              this.markSystemAudioCaptureReady();
            } else {
              this.emit('status', process.platform === 'linux'
                ? 'Waiting for microphone…' : 'Waiting for system audio loopback…');
              if (!captureAlreadyRequested) this.emit('capture-requested');
            }
            resolve(this.getStatus());
          }
        };

        const onError = () => fail(new Error('Cloud speech WebSocket failed'));
        const onClose = () => {
          if (this.ws !== ws) return;
          if (!settled) fail(new Error('Cloud speech WebSocket closed before ready'));
          if (this.isRecording) {
            this.isRecording = false;
            this.emit('recording-stopped');
          }
        };

        ws.on('message', onMessage);
        ws.on('error', onError);
        ws.on('close', onClose);
        // The minimum can change between session creation and the upgrade.
        ws.once('unexpected-response', async (_request, res) => {
          if (res.statusCode !== 426) {
            res.resume();
            return fail(new Error(`Cloud speech WebSocket failed (HTTP ${res.statusCode})`));
          }
          try {
            const { body } = await readJsonResponse(res);
            this.onUpdateRequired?.(body);
            fail(Object.assign(new Error(body.message || 'Update required'), {
              code: 'CLIENT_UPDATE_REQUIRED', status: 426,
            }));
          } catch (err) {
            fail(err);
          }
        });
      });
    } catch (err) {
      this._starting = false;
      this._clearStartAudioBuffer();
      throw err;
    }

    return this.getStatus();
  }

  handleAudioChunkFromRenderer(chunk) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (!buffer.length) return;

    const openState = this.ws && (this.ws.readyState === 1 || this.ws.readyState === this.ws.OPEN);
    if (this.isRecording && openState) {
      try {
        this.ws.send(buffer);
      } catch (err) {
        this.emit('error', `Could not send audio to cloud speech: ${err.message}`);
        this.stopSession();
      }
      return;
    }

    // Parallel start: keep early PCM until the cloud session is ready.
    if (this._starting) {
      this._queueStartAudio(buffer);
    }
  }

  async stopSession({ flush = true, waitMs = 3000 } = {}) {
    if (this._stopInFlight) {
      try {
        return await this._stopInFlight;
      } catch (_) {
        return this.getStatus();
      }
    }

    // Already idle — do not emit another recording-stopped (would race a new start).
    if (!this.isRecording && !this.ws && !this._starting) {
      return this.getStatus();
    }

    const run = async () => {
      const ws = this.ws;
      const openState = ws && (ws.readyState === 1 || ws.readyState === ws.OPEN);

      // Mark stopped immediately so UI / next start are never gated on flush/LLM.
      this.isRecording = false;
      this._starting = false;
      this._captureReadyPending = false;
      this._clearStartAudioBuffer();
      this.emit('recording-stopped');
      this.emit('status', 'Cloud speech stopped');

      if (openState && flush) {
        // Cap wait so restart is never blocked for a full LLM response.
        await new Promise((resolve) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            this.off('cloud-flush-done', onFlushDone);
            this.off('llm-done', onLlmSettle);
            this.off('llm-error', onLlmSettle);
            clearTimeout(timer);
            resolve();
          };
          const onFlushDone = () => finish();
          const onLlmSettle = () => setTimeout(finish, 30);
          this.once('cloud-flush-done', onFlushDone);
          this.once('llm-done', onLlmSettle);
          this.once('llm-error', onLlmSettle);
          const timer = setTimeout(
            finish,
            Math.min(8000, Math.max(500, Number(waitMs) || 3000))
          );
          try {
            ws.send(JSON.stringify({ type: 'stop', flush: true }));
          } catch (_) {
            finish();
          }
        });
      } else if (openState) {
        try {
          ws.send(JSON.stringify({ type: 'stop', flush: false }));
        } catch (_) {}
      }

      this._cleanupSocket();
      return this.getStatus();
    };

    const stopPromise = run();
    this._stopInFlight = stopPromise;
    try {
      return await stopPromise;
    } finally {
      if (this._stopInFlight === stopPromise) this._stopInFlight = null;
    }
  }

  markSystemAudioCaptureReady() {
    // Capture can finish before the WS `ready` message on parallel start.
    if (!this.isRecording) {
      if (this._starting) this._captureReadyPending = true;
      return;
    }
    this._captureReadyPending = false;
    this.emit('recording-started');
    this.emit(
      'status',
      process.platform === 'linux'
        ? 'Cloud microphone listening'
        : 'Cloud system audio listening'
    );
  }

  async flushCurrentAudioForSubmit() {
    // Server continuously recognizes; nothing to flush locally.
    return { success: true };
  }

  _cleanupSocket() {
    const ws = this.ws;
    this.ws = null;
    this.sessionId = null;
    if (!ws) return;
    try {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      if (ws.readyState === 0 || ws.readyState === 1) ws.close();
    } catch (_) {}
  }

  _handleServerMessage(msg) {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'interim') {
      this.emit('interim-transcription', msg.text || '', { provider: this.provider });
      return;
    }
    if (msg.type === 'final') {
      this.emit('transcription', msg.text || '', {
        provider: this.provider,
        timingKind: 'cloud-recognition-final',
      });
      return;
    }
    if (msg.type === 'llm_start') {
      this.emit('llm-start', msg);
      return;
    }
    if (msg.type === 'llm_delta') {
      this.emit('llm-delta', msg.delta);
      return;
    }
    if (msg.type === 'llm_done') {
      this.emit('llm-done', msg);
      return;
    }
    if (msg.type === 'llm_error') {
      this.emit('llm-error', msg);
      return;
    }
    if (msg.type === 'llm_skipped') {
      this.emit('status', `Cloud LLM skipped (${msg.reason || 'busy'})`);
      return;
    }
    if (msg.type === 'utterance_skipped') {
      this.emit('status', `Cloud speech skipped (${msg.reason || 'noise'})`);
      this.emit('cloud-flush-done', msg);
      return;
    }
    if (msg.type === 'flush_done') {
      this.emit('cloud-flush-done', msg);
      return;
    }
    if (msg.type === 'error') {
      this.emit('error', msg.message || 'Cloud speech error');
      if (this.isRecording) void this.stopSession({ flush: false });
      return;
    }
    if (msg.type === 'stopped') {
      this.isRecording = false;
      this.emit('recording-stopped');
    }
  }
}

module.exports = CloudSpeechClient;
