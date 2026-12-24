const http = require('http');
const https = require('https');
const { URL } = require('url');
const { clientVersionHeaders } = require('../core/client-version');

function isTransientNetworkError(err) {
  const code = err?.code || '';
  const message = String(err?.message || '');
  return (
    code === 'ECONNRESET'
    || code === 'ECONNREFUSED'
    || code === 'ETIMEDOUT'
    || code === 'EPIPE'
    || /ECONNRESET|ECONNREFUSED|socket hang up/i.test(message)
  );
}

function requestSseOnce(method, urlString, { headers = {}, bodyObj, onEvent, signal } = {}) {
  const body = bodyObj === undefined ? null : JSON.stringify(bodyObj);
  const url = new URL(urlString);
  const lib = url.protocol === 'https:' ? https : http;

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = Object.assign(new Error('Managed AI request aborted'), { name: 'AbortError', code: 'ABORT_ERR' });
      reject(err);
      return;
    }

    const req = lib.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method,
        headers: {
          Accept: 'text/event-stream',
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
      (res) => {
        if (res.statusCode && res.statusCode >= 400) {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            let json = {};
            try { json = JSON.parse(raw); } catch (_) { json = { message: raw }; }
            const err = Object.assign(new Error(json.message || `Managed AI HTTP ${res.statusCode}`), {
              status: res.statusCode,
              code: json.error || 'MANAGED_AI_ERROR',
              updatePolicy: res.statusCode === 426 ? json : undefined,
            });
            reject(err);
          });
          return;
        }

        let buffer = '';
        let finalPayload = null;
        let settled = false;
        const fail = (err) => {
          if (settled) return;
          settled = true;
          reject(err);
        };
        const succeed = (payload) => {
          if (settled) return;
          settled = true;
          resolve(payload);
        };

        res.on('data', (chunk) => {
          if (signal?.aborted) {
            res.destroy();
            fail(Object.assign(new Error('Managed AI request aborted'), { name: 'AbortError', code: 'ABORT_ERR' }));
            return;
          }
          buffer += chunk.toString('utf8');
          let boundary;
          while ((boundary = /\r?\n\r?\n/.exec(buffer)) !== null) {
            const block = buffer.slice(0, boundary.index);
            buffer = buffer.slice(boundary.index + boundary[0].length);
            const data = block
              .split(/\r?\n/)
              .filter((line) => line.startsWith('data:'))
              .map((line) => line.slice(5).trim())
              .join('\n');
            if (!data) continue;
            let event;
            try { event = JSON.parse(data); } catch (_) { continue; }
            onEvent?.(event);
            if (event.type === 'done') finalPayload = event;
            if (event.type === 'error') {
              fail(Object.assign(new Error(event.message || 'Managed AI failed'), {
                code: event.error || 'MANAGED_AI_ERROR',
              }));
            }
          }
        });
        res.on('end', () => {
          if (!finalPayload?.response) {
            fail(new Error('Managed AI stream ended without a response'));
            return;
          }
          succeed(finalPayload);
        });
        res.on('error', fail);
      }
    );

    const onAbort = () => {
      try { req.destroy(Object.assign(new Error('Managed AI request aborted'), { name: 'AbortError', code: 'ABORT_ERR' })); } catch (_) {}
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    req.setTimeout(90000, () => req.destroy(new Error('Managed AI request timed out')));
    req.on('error', (err) => {
      if (signal?.aborted) {
        reject(Object.assign(new Error('Managed AI request aborted'), { name: 'AbortError', code: 'ABORT_ERR' }));
        return;
      }
      reject(err);
    });
    if (body) req.write(body);
    req.end();
  });
}

async function requestSse(method, urlString, options = {}) {
  try {
    return await requestSseOnce(method, urlString, options);
  } catch (err) {
    // Do not retry user cancellations.
    if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR' || options.signal?.aborted) throw err;
    // One retry for brief API restarts / proxy blips (common "read ECONNRESET").
    if (!isTransientNetworkError(err)) throw err;
    await new Promise((r) => setTimeout(r, 400));
    if (options.signal?.aborted) {
      throw Object.assign(new Error('Managed AI request aborted'), { name: 'AbortError', code: 'ABORT_ERR' });
    }
    return requestSseOnce(method, urlString, options);
  }
}

class ManagedAiClient {
  constructor({ getApiBaseUrl, getAccessToken, getSessionHeaders = () => ({}), onUnauthorized = null, onUpdateRequired }) {
    this.getApiBaseUrl = getApiBaseUrl;
    this.getAccessToken = getAccessToken;
    this.getSessionHeaders = getSessionHeaders;
    this.onUnauthorized = onUnauthorized;
    this.onUpdateRequired = onUpdateRequired;
  }

  get baseUrl() {
    return String(this.getApiBaseUrl() || 'http://127.0.0.1:8787')
      .replace(/\/$/, '')
      .replace('://localhost', '://127.0.0.1');
  }

  async generateText({ prompt, history, text, skill, imageBase64 = null, mimeType = null, onDelta, signal } = {}) {
    const token = await this.getAccessToken();
    if (!token) {
      throw Object.assign(new Error('Not signed in for managed AI'), {
        code: 'AUTH_REQUIRED',
      });
    }

    const startedAt = performance.now();
    let firstTokenMs = null;
    let result;
    try {
      const bodyObj = { prompt, history, text, skill };
      if (imageBase64) {
        bodyObj.imageBase64 = imageBase64;
        bodyObj.mimeType = mimeType || 'image/png';
      }
      result = await requestSse('POST', `${this.baseUrl}/v1/ai/responses`, {
        headers: { ...this.getSessionHeaders(), Authorization: `Bearer ${token}` },
        bodyObj,
        signal,
        onEvent: (event) => {
          if (signal?.aborted) return;
          if (event.type === 'delta' && event.delta) {
            if (firstTokenMs === null) firstTokenMs = performance.now() - startedAt;
            onDelta?.(event.delta);
          }
        },
      });
    } catch (err) {
      if (err.updatePolicy) this.onUpdateRequired?.(err.updatePolicy);
      if (err.status === 401 || err.code === 'AUTH_REQUIRED') {
        try {
          this.onUnauthorized?.(err.message || 'Session expired. Please log in again.', token);
        } catch (_) {}
        throw err;
      }
      if (
        isTransientNetworkError(err)
        || err?.code === 'ENOTFOUND'
        || err?.code === 'EAI_AGAIN'
        || /timed out|unreachable|ENOTFOUND/i.test(String(err?.message || ''))
      ) {
        throw Object.assign(
          new Error(
            'Managed AI API is unreachable. Check your network, or wait ~30s for the hosted server to wake up, then try again.'
          ),
          { code: 'API_UNREACHABLE', cause: err }
        );
      }
      throw err;
    }

    return {
      response: result.response,
      metadata: {
        ...(result.metadata || {}),
        streamed: true,
        timeToFirstTokenMs: firstTokenMs,
        processingTime: performance.now() - startedAt,
        mode: 'managed',
      },
    };
  }
}

module.exports = ManagedAiClient;
