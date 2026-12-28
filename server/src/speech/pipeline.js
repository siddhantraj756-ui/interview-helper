const { createAzureRecognizer } = require('./azure-recognizer');
const { generateManagedText } = require('../providers/platform');
const { assertWithinLimit, incrementUsage } = require('../usage/service');
const { destroySpeechSession } = require('./sessions');
const {
  getUtteranceGapMs,
  mergeTranscripts,
  shouldAutoAnswer,
  wrapSpeechTranscriptForLlm,
  buildSpeechAwarePrompt,
  normalizeTranscript,
} = require('./utterance');

function send(session, payload) {
  try {
    session.send?.(JSON.stringify(payload));
  } catch (_) {
    // socket already closed
  }
}

function clearPendingUtterance(session) {
  if (session.utteranceTimer) {
    clearTimeout(session.utteranceTimer);
    session.utteranceTimer = null;
  }
  session.pendingUtterance = '';
}

function scheduleAutoAnswer(session) {
  if (!session.autoRespond) return;
  if (session.utteranceTimer) {
    clearTimeout(session.utteranceTimer);
  }
  const gapMs = getUtteranceGapMs();
  session.utteranceTimer = setTimeout(() => {
    session.utteranceTimer = null;
    flushPendingUtterance(session).catch((err) => {
      send(session, {
        type: 'llm_error',
        error: err.code || 'PROVIDER_ERROR',
        message: err.message || 'Managed AI request failed',
      });
    });
  }, gapMs);
  if (typeof session.utteranceTimer.unref === 'function') {
    session.utteranceTimer.unref();
  }
}

async function flushPendingUtterance(session) {
  if (session.closed) return;
  const text = normalizeTranscript(session.pendingUtterance);
  session.pendingUtterance = '';
  session.utteranceTimer = null;
  if (!text) return;

  session.lastTranscript = text;
  if (!shouldAutoAnswer(text)) {
    send(session, {
      type: 'utterance_skipped',
      reason: 'noise_or_incomplete',
      text,
    });
    return;
  }

  await runManagedLlm(session, text);
}

async function runManagedLlm(session, text) {
  const raw = normalizeTranscript(text);
  if (!raw || session.closed) return;
  if (session.llmBusy) {
    send(session, { type: 'llm_skipped', reason: 'busy', text: raw });
    return;
  }

  let release;
  session.llmBusy = true;
  if (!session.closed) {
    send(session, { type: 'llm_start', text: raw, skill: session.skill });
  }

  try {
    if (session.closed) return;
    if (session.checkAccess && !await session.checkAccess()) {
      throw Object.assign(Error('Managed access ended'), {code: 'ENTITLEMENT_REQUIRED', expose: true});
    }
    release = require('../usage/limits').acquire(session.userId);
    await assertWithinLimit(session.userId);
    if (session.closed) return;
    const prompt = buildSpeechAwarePrompt(session.prompt);
    const result = await generateManagedText(
      {
        account: { userId: session.userId, lease: session.lease },
        signal: session.controller?.signal, prompt,
        history: session.history,
        text: wrapSpeechTranscriptForLlm(raw),
      },
      (delta) => {
        if (!session.closed) send(session, { type: 'llm_delta', delta });
      }
    );
    if (session.closed) return;
    const usage = await incrementUsage(session.userId);
    session.history.push({ role: 'user', content: raw });
    session.history.push({ role: 'assistant', content: result.response });
    if (session.history.length > 20) {
      session.history = session.history.slice(-20);
    }
    send(session, {
      type: 'llm_done',
      response: result.response,
      metadata: {
        ...result.metadata,
        skill: session.skill,
        usage,
        mode: 'managed',
        source: 'cloud-speech',
      },
    });
  } catch (err) {
    if (!session.closed) {
      send(session, {
        type: 'llm_error',
        error: err.code || 'PROVIDER_ERROR',
        message: err.expose ? err.message : 'Managed AI request failed',
        usage: err.usage,
      });
    }
  } finally {
    release?.();
    session.llmBusy = false;
    // A follow-up fragment may have arrived while answering; flush after a gap.
    if (!session.closed && session.autoRespond && normalizeTranscript(session.pendingUtterance)) {
      scheduleAutoAnswer(session);
    }
  }
}

function onSpeechFinal(session, text) {
  const fragment = normalizeTranscript(text);
  if (!fragment) return;

  session.pendingUtterance = mergeTranscripts(session.pendingUtterance, fragment);
  session.lastTranscript = session.pendingUtterance;
  send(session, { type: 'final', text: fragment, pending: session.pendingUtterance });

  if (session.autoRespond) {
    scheduleAutoAnswer(session);
  }
}

function onSpeechInterim(session, text) {
  send(session, { type: 'interim', text });
  // Speaker continued after a final — keep holding the buffered question.
  if (session.autoRespond && session.pendingUtterance) {
    scheduleAutoAnswer(session);
  }
}

async function attachRecognizer(session) {
  if (session.recognizer) return session.recognizer;

  const pendingAudio = [];
  let pendingBytes = 0;
  const maxPendingBytes = 16000 * 2 * 4; // ~4s of PCM16 mono @ 16kHz
  let azureReady = false;

  require('../usage/limits').counts.azure++;
  const usage = require('../usage/meter').meter(session, 'azure', 'speech');
  void usage.start();
  let recognizer, failed = false;
  try {
    recognizer = createAzureRecognizer({
      language: session.language,
      onInterim: (text) => onSpeechInterim(session, text),
      onFinal: (text) => onSpeechFinal(session, text),
      onError: (message) => {
        failed = true;
        send(session, { type: 'error', message: String(message || 'Speech recognition error') });
      },
    });
  } catch (error) {
    await usage.finish('failed');
    throw error;
  }
  function writeAudio(chunk) {
    try {
      recognizer.write(chunk);
      usage.audio(chunk.byteLength);
    } catch (error) {
      failed = true;
      throw error;
    }
  }

  // Accept audio immediately while Azure continuous recognition connects.
  const wrapped = {
    languages: recognizer.languages,
    write(pcmBuffer) {
      if (!pcmBuffer || !pcmBuffer.length) return;
      if (azureReady) {
        writeAudio(pcmBuffer);
        return;
      }
      while (pendingAudio.length && pendingBytes + pcmBuffer.length > maxPendingBytes) {
        pendingBytes -= pendingAudio.shift().length;
      }
      if (pendingBytes + pcmBuffer.length <= maxPendingBytes) {
        pendingAudio.push(pcmBuffer);
        pendingBytes += pcmBuffer.length;
      }
    },
    async start() {
      return recognizer.start();
    },
    async stop() {
      try { await recognizer.stop(); }
      catch (error) { failed = true; throw error; }
      finally { await usage.finish(failed ? 'failed' : 'completed'); }
    },
  };

  session.recognizer = wrapped;
  // Tell the desktop to start capturing before Azure handshake finishes.
  send(session, { type: 'ready', sessionId: session.id, autoRespond: session.autoRespond });

  try { await recognizer.start(); }
  catch (error) {
    await usage.finish('failed');
    throw error;
  }
  if (session.closed) return wrapped;
  azureReady = true;
  for (const chunk of pendingAudio) {
    writeAudio(chunk);
  }
  pendingAudio.length = 0;
  pendingBytes = 0;
  return wrapped;
}

async function handleControlMessage(session, msg) {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'config') {
    if (typeof msg.prompt === 'string') session.prompt = msg.prompt;
    if (Array.isArray(msg.history)) session.history = msg.history.slice(-20);
    if (typeof msg.skill === 'string') session.skill = msg.skill;
    if (typeof msg.autoRespond === 'boolean') session.autoRespond = msg.autoRespond;
    send(session, { type: 'config_ack', skill: session.skill, autoRespond: session.autoRespond });
    return;
  }

  if (msg.type === 'ask') {
    clearPendingUtterance(session);
    const text = String(msg.text || session.lastTranscript || '').trim();
    if (!text) {
      send(session, { type: 'llm_error', error: 'INVALID_REQUEST', message: 'No transcript available to answer' });
      return;
    }
    await runManagedLlm(session, text);
    return;
  }

  if (msg.type === 'flush') {
    // Mic stopped: answer whatever was buffered instead of dropping it.
    if (session.utteranceTimer) {
      clearTimeout(session.utteranceTimer);
      session.utteranceTimer = null;
    }
    await flushPendingUtterance(session);
    send(session, { type: 'flush_done' });
    return;
  }

  if (msg.type === 'stop') {
    if (session.utteranceTimer) {
      clearTimeout(session.utteranceTimer);
      session.utteranceTimer = null;
    }
    // Tell the client listening ended immediately so mic toggle can restart.
    // Flush/answer may still run briefly before the session is destroyed.
    send(session, { type: 'stopped' });
    if (msg.flush !== false) {
      try {
        await flushPendingUtterance(session);
      } catch (err) {
        send(session, {
          type: 'llm_error',
          error: err.code || 'PROVIDER_ERROR',
          message: err.message || 'Managed AI request failed',
        });
      }
      send(session, { type: 'flush_done' });
    } else {
      clearPendingUtterance(session);
      send(session, { type: 'flush_done' });
    }
    destroySpeechSession(session.id);
  }
}

module.exports = {
  attachRecognizer,
  handleControlMessage,
  runManagedLlm,
  // exported for tests
  onSpeechFinal,
  flushPendingUtterance,
  clearPendingUtterance,
};
