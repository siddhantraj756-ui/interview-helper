const crypto = require('crypto');

const SESSION_TTL_MS = Number(process.env.SPEECH_SESSION_TTL_MS || 15 * 60 * 1000);
const sessions = new Map();

function createSpeechSession({ userId, email, prompt = '', history = [], skill = 'interview', autoRespond = true, language = 'en-US' }) {
  const id = crypto.randomBytes(16).toString('hex');
  const session = {
    id,
    userId,
    email,
    prompt: String(prompt || ''),
    history: Array.isArray(history) ? history.slice(-20) : [],
    skill: String(skill || 'interview'),
    autoRespond: autoRespond !== false,
    language: language || 'en-US',
    createdAt: Date.now(),
    expiresAt: Date.now() + SESSION_TTL_MS,
    renew() {
      if (!this.closed && Date.now() < this.expiresAt) this.expiresAt = Date.now() + SESSION_TTL_MS;
    },
    lastTranscript: '',
    pendingUtterance: '',
    utteranceTimer: null,
    llmBusy: false,
    closed: false,
    controller: new AbortController(),
    recognizer: null,
    send: null,
  };
  sessions.set(id, session);
  return session;
}

function getSpeechSession(id) {
  const session = sessions.get(id);
  if (!session) return null;
  if (session.closed || Date.now() > session.expiresAt) {
    void destroySpeechSession(id);
    return null;
  }
  return session;
}

async function destroySpeechSession(id) {
  const session = sessions.get(id);
  if (!session) return;
  session.closed = true;
  session.dispose?.();
  session.controller?.abort();
  session.disconnect?.();
  if (session.utteranceTimer) {
    clearTimeout(session.utteranceTimer);
    session.utteranceTimer = null;
  }
  session.pendingUtterance = '';
  const recognizer = session.recognizer;
  session.recognizer = null;
  session.send = null;
  sessions.delete(id);
  if (recognizer) {
    try {
      await recognizer.stop();
    } catch (_) { /* ignore */ }
  }
}

/**
 * Azure free/standard tiers reject parallel continuous recognizers (websocket 4429).
 * Close any prior sessions for this user before opening a new one.
 */
async function destroySpeechSessionsForUser(userId) {
  const ids = [];
  for (const [id, session] of sessions.entries()) {
    if (session.userId === userId) ids.push(id);
  }
  for (const id of ids) {
    await destroySpeechSession(id);
  }
  return ids.length;
}

function pruneSpeechSessions() {
  const now = Date.now();
  for (const [id, session] of sessions.entries()) {
    if (session.closed || now > session.expiresAt) {
      void destroySpeechSession(id);
    }
  }
}

setInterval(pruneSpeechSessions, 60_000).unref?.();

module.exports = {
  createSpeechSession,
  getSpeechSession,
  destroySpeechSession,
  destroySpeechSessionsForUser,
};
