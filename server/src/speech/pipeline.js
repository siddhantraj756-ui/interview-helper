const { createAzureRecognizer } = require('./azure-recognizer');
const { generateManagedText } = require('../providers/platform');
const { assertWithinLimit, incrementUsage } = require('../usage/service');
const { destroySpeechSession } = require('./sessions');

function send(session, payload) {
  try {
    session.send?.(JSON.stringify(payload));
  } catch (_) {
    // socket already closed
  }
}

async function runManagedLlm(session, text) {
  if (!text?.trim()) return;
  if (session.llmBusy) {
    send(session, { type: 'llm_skipped', reason: 'busy', text });
    return;
  }

  session.llmBusy = true;
  send(session, { type: 'llm_start', text, skill: session.skill });

  try {
    await assertWithinLimit(session.userId);
    const result = await generateManagedText(
      {
        prompt: session.prompt,
        history: session.history,
        text,
      },
      (delta) => send(session, { type: 'llm_delta', delta })
    );
    const usage = await incrementUsage(session.userId);
    session.history.push({ role: 'user', content: text });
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
    send(session, {
      type: 'llm_error',
      error: err.code || 'PROVIDER_ERROR',
      message: err.expose ? err.message : 'Managed AI request failed',
      usage: err.usage,
    });
  } finally {
    session.llmBusy = false;
  }
}

async function attachRecognizer(session) {
  if (session.recognizer) return session.recognizer;

  const recognizer = createAzureRecognizer({
    language: session.language,
    onInterim: (text) => send(session, { type: 'interim', text }),
    onFinal: (text) => {
      session.lastTranscript = text;
      send(session, { type: 'final', text });
      if (session.autoRespond) {
        runManagedLlm(session, text).catch((err) => {
          send(session, {
            type: 'llm_error',
            error: err.code || 'PROVIDER_ERROR',
            message: err.message || 'Managed AI request failed',
          });
        });
      }
    },
    onError: (message) => send(session, { type: 'error', message: String(message || 'Speech recognition error') }),
  });

  session.recognizer = recognizer;
  await recognizer.start();
  send(session, { type: 'ready', sessionId: session.id, autoRespond: session.autoRespond });
  return recognizer;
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
    const text = String(msg.text || session.lastTranscript || '').trim();
    if (!text) {
      send(session, { type: 'llm_error', error: 'INVALID_REQUEST', message: 'No transcript available to answer' });
      return;
    }
    await runManagedLlm(session, text);
    return;
  }

  if (msg.type === 'stop') {
    send(session, { type: 'stopped' });
    destroySpeechSession(session.id);
  }
}

module.exports = {
  attachRecognizer,
  handleControlMessage,
  runManagedLlm,
};
