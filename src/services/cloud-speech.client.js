const http = require('http');
const https = require('https');
const { EventEmitter } = require('events');
const { URL } = require('url');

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
          ...(body
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(body),
              }
            : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = {};
          try {
            json = raw ? JSON.parse(raw) : {};
          } catch (_) {
            json = { message: raw };
          }
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, body: json });
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function getWebSocket() {
  if (typeof WebSocket !== 'undefined') return WebSocket;
  try {
    return require('ws');
  } catch (_) {
    throw new Error('WebSocket is not available in this Electron runtime');
  }
}

class CloudSpeechClient extends EventEmitter {
  constructor({ getApiBaseUrl, getAccessToken, onUnauthorized = null }) {
    super();
    this.getApiBaseUrl = getApiBaseUrl;
    this.getAccessToken = getAccessToken;
    this.onUnauthorized = onUnauthorized;
    this.isRecording = false;
    this.sessionId = null;
    this.ws = null;
    this._statusCache = null;
    this._statusAt = 0;
    this._stopInFlight = null;
    this.useRendererCapture = true;
    this.provider = 'cloud-azure';
  }

  _handleUnauthorized(message) {
    try {
      this.onUnauthorized?.(message || 'Session expired. Please log in again.');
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
    const token = this.getAccessToken();
    if (!token) {
      this._statusCache = { available: false, reason: 'AUTH_REQUIRED' };
      this._statusAt = now;
      return this._statusCache;
    }
    try {
      const res = await requestJson('GET', `${this.getApiBaseUrlValue()}/v1/speech/status`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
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

    const token = this.getAccessToken();
    if (!token) {
      throw Object.assign(new Error('Log in to use managed cloud speech'), { code: 'AUTH_REQUIRED' });
    }

    const created = await requestJson('POST', `${this.getApiBaseUrlValue()}/v1/speech/sessions`, {
      headers: { Authorization: `Bearer ${token}` },
      bodyObj: { prompt, history, skill, autoRespond, language },
    });

    if (!created.ok) {
      if (created.status === 401) {
        this._handleUnauthorized(created.body.message);
      }
      throw Object.assign(new Error(created.body.message || 'Could not create speech session'), {
        code: created.body.error || 'SPEECH_SESSION_FAILED',
        status: created.status,
      });
    }

    this.sessionId = created.body.sessionId;
    const wsUrl = `${created.body.wsUrl}?sessionId=${encodeURIComponent(this.sessionId)}&token=${encodeURIComponent(token)}`;
    const WS = getWebSocket();

    await new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WS(wsUrl);
      this.ws = ws;

      const fail = (err) => {
        if (settled) return;
        settled = true;
        this._cleanupSocket();
        reject(err instanceof Error ? err : new Error(String(err)));
      };

      const onMessage = (data) => {
        let raw = data;
        if (data && typeof data === 'object' && data.data !== undefined) raw = data.data;
        let msg;
        try {
          const text = typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8');
          msg = JSON.parse(text);
        } catch (_) {
          return;
        }
        this._handleServerMessage(msg);
        if (!settled && msg.type === 'ready') {
          settled = true;
          this.isRecording = true;
          this.emit(
            'status',
            process.platform === 'win32'
              ? 'Waiting for system audio loopback…'
              : 'Waiting for microphone…'
          );
          this.emit('capture-requested');
          resolve(this.getStatus());
        }
        if (!settled && msg.type === 'error') {
          fail(Object.assign(new Error(msg.message || 'Cloud speech failed'), { code: msg.code }));
        }
      };

      const onError = () => fail(new Error('Cloud speech WebSocket failed'));
      const onClose = () => {
        if (!settled) fail(new Error('Cloud speech WebSocket closed before ready'));
        if (this.isRecording) {
          this.isRecording = false;
          this.emit('recording-stopped');
        }
      };

      if (typeof ws.on === 'function') {
        ws.on('message', onMessage);
        ws.on('error', onError);
        ws.on('close', onClose);
      } else {
        ws.onmessage = onMessage;
        ws.onerror = onError;
        ws.onclose = onClose;
      }

      setTimeout(() => {
        if (!settled) fail(new Error('Timed out waiting for cloud speech session'));
      }, 15000);
    });

    return this.getStatus();
  }

  handleAudioChunkFromRenderer(chunk) {
    const openState = this.ws && (this.ws.readyState === 1 || this.ws.readyState === this.ws.OPEN);
    if (!this.isRecording || !openState) return;
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (!buffer.length) return;
    try {
      this.ws.send(buffer);
    } catch (err) {
      this.emit('error', `Could not send audio to cloud speech: ${err.message}`);
      this.stopSession();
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
    if (!this.isRecording && !this.ws) {
      return this.getStatus();
    }

    const run = async () => {
      const ws = this.ws;
      const openState = ws && (ws.readyState === 1 || ws.readyState === ws.OPEN);

      // Mark stopped immediately so UI / next start are never gated on flush/LLM.
      this.isRecording = false;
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
    if (!this.isRecording) return;
    this.emit('recording-started');
    this.emit(
      'status',
      process.platform === 'win32'
        ? 'Cloud system audio listening'
        : 'Cloud microphone listening'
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
      return;
    }
    if (msg.type === 'stopped') {
      this.isRecording = false;
      this.emit('recording-stopped');
    }
  }
}

module.exports = CloudSpeechClient;
