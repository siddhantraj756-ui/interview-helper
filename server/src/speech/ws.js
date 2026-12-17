const { WebSocketServer } = require('ws');
const { resolveAuthFromToken } = require('../auth/resolveAuth');
const { getActiveSubscription, toPublicUser } = require('../users/service');
const { getSpeechSession, destroySpeechSession } = require('./sessions');
const { attachRecognizer, handleControlMessage } = require('./pipeline');
const { isAzureSpeechConfigured } = require('./azure-recognizer');
const { isPlatformAiConfigured } = require('../providers/platform');

function sendJson(ws, payload) {
  if (ws.readyState === 1) {
    ws.send(JSON.stringify(payload));
  }
}

function attachSpeechWebSocket(server) {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', async (req, socket, head) => {
    try {
      const host = req.headers.host || '127.0.0.1';
      const url = new URL(req.url || '/', `http://${host}`);
      if (url.pathname !== '/v1/speech/ws') {
        return;
      }

      if (!isAzureSpeechConfigured()) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const token = String(url.searchParams.get('token') || '').trim();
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

      const subscription = await getActiveSubscription(auth.user.id);
      const me = toPublicUser(auth.user, subscription, auth.profile);
      if (!me.entitlements.managedAi) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const session = getSpeechSession(sessionId);
      if (!session || session.userId !== auth.user.id) {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req, session);
      });
    } catch (err) {
      console.error('[speech-ws] upgrade failed', err.message);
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
        if (isBinary || Buffer.isBuffer(data)) {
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
          message: err.message || 'Speech session error',
          code: err.code || 'SPEECH_ERROR',
        });
      }
    });

    ws.on('close', () => {
      destroySpeechSession(session.id);
    });

    ws.on('error', () => {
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
