const { WebSocketServer } = require('ws');
const { resolveAuthFromToken } = require('../auth/resolveAuth');
const { compareSemver, evaluateClientVersion } = require('../config/app-version');
const { requiredUpdateBody } = require('../middleware/require-min-client');
const { managedAccess, monitor } = require('../usage/access');
const { getSpeechSession, destroySpeechSession } = require('./sessions');
const { attachRecognizer, handleControlMessage } = require('./pipeline');
const { isAzureSpeechConfigured } = require('./azure-recognizer');
const { isPlatformAiConfigured } = require('../providers/platform');

const SPEECH_HEADER_VERSION = '1.0.31';

function sendJson(ws, payload) {
  if (ws.readyState === 1) {
    ws.send(JSON.stringify(payload));
  }
}

function attachSpeechWebSocket(server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

  server.on('upgrade', async (req, socket, head) => {
    try {
      const host = req.headers.host || '127.0.0.1';
      const url = new URL(req.url || '/', `http://${host}`);
      if (url.pathname !== '/v1/speech/ws') {
        return;
      }

      // Upgrades bypass Express. Older desktops only versioned the preceding
      // POST /sessions, so keep their handshake until the minimum retires them.
      const version = req.headers['x-opencluely-version'] || req.headers['x-client-version'];
      const policy = evaluateClientVersion(version);
      const hasQueryToken = url.searchParams.has('token');
      const legacy = !version && hasQueryToken && !req.headers.authorization
        && compareSemver(policy.minimumVersion, SPEECH_HEADER_VERSION) < 0;
      if (!legacy && policy.updateRequired === 'hard') {
        const body = JSON.stringify(requiredUpdateBody(policy));
        socket.end('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\n'
          + 'Content-Type: application/json\r\n'
          + `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
        return;
      }

      if (!isAzureSpeechConfigured()) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const bearer = /^Bearer (.+)$/i.exec(req.headers.authorization || '');
      let token = '';
      if (legacy) token = url.searchParams.get('token').trim();
      else if (!hasQueryToken && bearer) token = bearer[1].trim();
      const sessionId = String(url.searchParams.get('sessionId') || '').trim();
      if (!token || !sessionId) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      let auth;
      try {
        auth = await resolveAuthFromToken(token);
      } catch (_) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const me = await managedAccess(auth, req.headers);
      if (!me.entitlements.managedAi) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const session = getSpeechSession(sessionId);
      if (!session || session.connected || session.lease !== me.lease || session.userId !== auth.user.id) {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        session.checkAccess = async () => {
          const current = await managedAccess(auth, req.headers);
          return current.entitlements.managedAi && current.lease === session.lease;
        };
        session.connected = true;
        session.dispose = monitor(auth, req.headers, me, () => { void destroySpeechSession(session.id); }, () => session.renew());
        session.disconnect = () => ws.terminate();
        wss.emit('connection', ws, req, session);
      });
    } catch (err) {
      console.error('[speech-ws] upgrade failed');
      try {
        socket.write('HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n');
      } catch (_) {}
      socket.destroy();
    }
  });

  wss.on('connection', async (ws, _req, session) => {
    session.send = (data) => {
      if (ws.readyState === 1) ws.send(data);
    };

    // Queue early audio/control while Azure recognizer is still connecting.
    const earlyBinary = [];
    let earlyBinaryBytes = 0;
    const maxEarlyBytes = 16000 * 2 * 4;
    let acceptMessages = false;

    const flushEarlyBinary = () => {
      if (!session.recognizer) return;
      for (const buf of earlyBinary) {
        session.recognizer.write(buf);
      }
      earlyBinary.length = 0;
      earlyBinaryBytes = 0;
    };

    ws.on('message', async (data, isBinary) => {
      try {
        if (session.closed) return;
        if (isBinary) {
          const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
          if (acceptMessages && session.recognizer) {
            session.recognizer.write(buf);
            return;
          }
          while (earlyBinary.length && earlyBinaryBytes + buf.length > maxEarlyBytes) {
            earlyBinaryBytes -= earlyBinary.shift().length;
          }
          if (earlyBinaryBytes + buf.length <= maxEarlyBytes) {
            earlyBinary.push(buf);
            earlyBinaryBytes += buf.length;
          }
          return;
        }
        if (!acceptMessages) return;
        const text = Buffer.from(data).toString('utf8');
        let msg;
        try {
          msg = JSON.parse(text);
        } catch (_) {
          return;
        }
        await handleControlMessage(session, msg);
        if (msg.type === 'stop') {
          ws.close();
        }
      } catch (err) {
        sendJson(ws, {
          type: 'error',
          message: 'Speech session error',
          code: err.code || 'SPEECH_ERROR',
        });
      }
    });

    ws.on('close', () => {
      destroySpeechSession(session.id);
    });

    ws.on('error', () => {
      // Let ws deliver its protocol close frame (including 1009 for oversized input).
      if (ws.readyState === ws.CLOSING) session.disconnect = null;
      destroySpeechSession(session.id);
    });

    sendJson(ws, {
      type: 'hello',
      sessionId: session.id,
      platformAiConfigured: isPlatformAiConfigured(),
      autoRespond: session.autoRespond,
    });

    try {
      await attachRecognizer(session);
      acceptMessages = true;
      flushEarlyBinary();
    } catch (err) {
      sendJson(ws, {
        type: 'error',
        message: err.expose ? err.message : 'Could not start Azure speech recognition',
        code: err.code || 'SPEECH_START_FAILED',
      });
      ws.close();
      destroySpeechSession(session.id);
    }
  });

  return wss;
}

module.exports = { attachSpeechWebSocket };
