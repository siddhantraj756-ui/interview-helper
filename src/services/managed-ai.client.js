const http = require('http');
const https = require('https');
const { URL } = require('url');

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

function requestSseOnce(method, urlString, { headers = {}, bodyObj, onEvent } = {}) {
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
          Accept: 'text/event-stream',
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
            });
            reject(err);
          });
          return;
        }

        let buffer = '';
        let finalPayload = null;
        res.on('data', (chunk) => {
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
              reject(Object.assign(new Error(event.message || 'Managed AI failed'), {
                code: event.error || 'MANAGED_AI_ERROR',
              }));
            }
          }
        });
        res.on('end', () => {
          if (!finalPayload?.response) {
            reject(new Error('Managed AI stream ended without a response'));
            return;
          }
          resolve(finalPayload);
        });
        res.on('error', reject);
      }
    );

    req.setTimeout(90000, () => req.destroy(new Error('Managed AI request timed out')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function requestSse(method, urlString, options = {}) {
  try {
    return await requestSseOnce(method, urlString, options);
  } catch (err) {
    // One retry for brief API restarts / proxy blips (common "read ECONNRESET").
    if (!isTransientNetworkError(err)) throw err;
    await new Promise((r) => setTimeout(r, 400));
    return requestSseOnce(method, urlString, options);
  }
}

class ManagedAiClient {
  constructor({ getApiBaseUrl, getAccessToken, onUnauthorized = null }) {
    this.getApiBaseUrl = getApiBaseUrl;
    this.getAccessToken = getAccessToken;
    this.onUnauthorized = onUnauthorized;
  }

  get baseUrl() {
    return String(this.getApiBaseUrl() || 'http://127.0.0.1:8787')
      .replace(/\/$/, '')
      .replace('://localhost', '://127.0.0.1');
  }

  async generateText({ prompt, history, text, skill, imageBase64 = null, mimeType = null, onDelta }) {
    const token = this.getAccessToken();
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
        headers: { Authorization: `Bearer ${token}` },
        bodyObj,
        onEvent: (event) => {
          if (event.type === 'delta' && event.delta) {
            if (firstTokenMs === null) firstTokenMs = performance.now() - startedAt;
            onDelta?.(event.delta);
          }
        },
      });
    } catch (err) {
      if (err.status === 401 || err.code === 'AUTH_REQUIRED') {
        try {
          this.onUnauthorized?.(err.message || 'Session expired. Please log in again.');
        } catch (_) {}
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
