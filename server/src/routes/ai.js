const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { managedAccess, monitor } = require('../usage/access');
const { assertWithinLimit, incrementUsage } = require('../usage/service');
const { generateManagedText, isPlatformAiConfigured } = require('../providers/platform');

const router = express.Router();

function writeSse(res, event) {
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

router.get('/status', requireAuth, async (req, res, next) => {
  try {
    const me = await managedAccess(req.auth, req.headers);
    res.json({
      platformAiConfigured: isPlatformAiConfigured(),
      entitlements: me.entitlements,
      subscription: me.subscription,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/responses', requireAuth, async (req, res) => {
  const me = await managedAccess(req.auth, req.headers);

  if (!me.entitlements.managedAi) {
    return res.status(403).json({
      error: 'ENTITLEMENT_REQUIRED',
      message: 'An active subscription (or tester access) is required for managed AI.',
    });
  }

  if (!isPlatformAiConfigured()) {
    return res.status(503).json({
      error: 'PROVIDER_UNAVAILABLE',
      message: 'Managed AI is not configured on the server yet. Add OPENAI_API_KEY or GEMINI_API_KEY.',
    });
  }

  let usage;
  try {
    usage = await assertWithinLimit(req.auth.user.id);
  } catch (err) {
    return res.status(err.status || 429).json({
      error: err.code || 'CREDITS_INSUFFICIENT',
      message: err.message,
      usage: err.usage,
    });
  }

  const text = String(req.body?.text || '').trim();
  const imageBase64 = typeof req.body?.imageBase64 === 'string' ? req.body.imageBase64.trim() : '';
  const mimeType = String(req.body?.mimeType || 'image/png').trim() || 'image/png';
  if (!text && !imageBase64) {
    return res.status(400).json({ error: 'INVALID_REQUEST', message: 'text or imageBase64 is required' });
  }

  let release;
  try { release = require('../usage/limits').acquire(req.auth.user.id); }
  catch (err) { return res.status(429).json({ error: err.code, message: err.message }); }
  res.once('close', release);
  const prompt = String(req.body?.prompt || '');
  const history = Array.isArray(req.body?.history) ? req.body.history : [];
  const skill = String(req.body?.skill || 'interview');

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const imageBytes = imageBase64
    ? Buffer.byteLength(imageBase64.replace(/^data:[^;]+;base64,/, ''), 'utf8')
    : 0;
  console.log('[managed-ai] /v1/ai/responses', {
    skill,
    hasImage: !!imageBase64,
    imageChars: imageBytes,
    textChars: text.length,
  });

  writeSse(res, {
    type: 'start',
    skill,
    usage,
    hasImage: !!imageBase64,
  });

  const controller = new AbortController();
  const dispose = monitor(req.auth, req.headers, me, () => { controller.abort(); res.end(); });
  res.once('close', () => { dispose(); controller.abort(); });
  try {
    const result = await generateManagedText(
      {
        account: { userId: req.auth.user.id, lease: me.lease },
        signal: controller.signal, prompt,
        history,
        text: text || (imageBase64
          ? 'An image is attached. Read the interview/technical question from the image and answer it directly. Do not ask the user to re-upload or type the question.'
          : ''),
        imageBase64: imageBase64 || null,
        mimeType,
      },
      (delta) => writeSse(res, { type: 'delta', delta })
    );
    const updatedUsage = await incrementUsage(req.auth.user.id);
    writeSse(res, {
      type: 'done',
      response: result.response,
      metadata: {
        ...result.metadata,
        skill,
        usage: updatedUsage,
        mode: 'managed',
      },
    });
    res.end();
  } catch (err) {
    if (controller.signal.aborted) return;
    writeSse(res, {
      type: 'error',
      error: err.code || 'PROVIDER_ERROR',
      message: err.expose ? err.message : 'Managed AI request failed',
    });
    res.end();
  }
});

module.exports = router;
