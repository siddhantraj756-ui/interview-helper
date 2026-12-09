const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { getActiveSubscription, toPublicUser } = require('../users/service');
const { assertWithinLimit, incrementUsage } = require('../usage/service');
const { generateManagedText, isPlatformAiConfigured } = require('../providers/platform');

const router = express.Router();

function writeSse(res, event) {
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

router.get('/status', requireAuth, async (req, res, next) => {
  try {
    const subscription = await getActiveSubscription(req.auth.user.id);
    const me = toPublicUser(req.auth.user, subscription, req.auth.profile);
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
  const subscription = await getActiveSubscription(req.auth.user.id);
  const me = toPublicUser(req.auth.user, subscription, req.auth.profile);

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
  if (!text) {
    return res.status(400).json({ error: 'INVALID_REQUEST', message: 'text is required' });
  }

  const prompt = String(req.body?.prompt || '');
  const history = Array.isArray(req.body?.history) ? req.body.history : [];
  const skill = String(req.body?.skill || 'interview');

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  writeSse(res, {
    type: 'start',
    skill,
    usage,
  });

  try {
    const result = await generateManagedText(
      { prompt, history, text },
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
    writeSse(res, {
      type: 'error',
      error: err.code || 'PROVIDER_ERROR',
      message: err.expose ? err.message : 'Managed AI request failed',
    });
    res.end();
  }
});

module.exports = router;
