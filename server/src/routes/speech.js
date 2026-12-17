const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { getActiveSubscription, toPublicUser } = require('../users/service');
const { isAzureSpeechConfigured } = require('../speech/azure-recognizer');
const { isPlatformAiConfigured } = require('../providers/platform');
const { createSpeechSession, destroySpeechSessionsForUser } = require('../speech/sessions');

const router = express.Router();

router.get('/status', requireAuth, async (req, res, next) => {
  try {
    const subscription = await getActiveSubscription(req.auth.user.id);
    const me = toPublicUser(req.auth.user, subscription, req.auth.profile);
    res.json({
      azureSpeechConfigured: isAzureSpeechConfigured(),
      platformAiConfigured: isPlatformAiConfigured(),
      entitlements: {
        ...me.entitlements,
        managedSpeech: !!me.entitlements.managedAi && isAzureSpeechConfigured(),
      },
      subscription: me.subscription,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/sessions', requireAuth, async (req, res) => {
  const subscription = await getActiveSubscription(req.auth.user.id);
  const me = toPublicUser(req.auth.user, subscription, req.auth.profile);

  if (!me.entitlements.managedAi) {
    return res.status(403).json({
      error: 'ENTITLEMENT_REQUIRED',
      message: 'An active subscription (or tester access) is required for managed speech.',
    });
  }

  if (!isAzureSpeechConfigured()) {
    return res.status(503).json({
      error: 'SPEECH_NOT_CONFIGURED',
      message: 'AZURE_SPEECH_KEY and AZURE_SPEECH_REGION must be set on the server.',
    });
  }

  const prompt = String(req.body?.prompt || '');
  const history = Array.isArray(req.body?.history) ? req.body.history : [];
  const skill = String(req.body?.skill || 'interview');
  // English-only STT — Hindi/multilingual LID mangled technical interview terms.
  const language = String(req.body?.language || 'en-US');
  const autoRespond = req.body?.autoRespond !== false;

  if (autoRespond && !isPlatformAiConfigured()) {
    return res.status(503).json({
      error: 'PROVIDER_UNAVAILABLE',
      message: 'Managed AI is not configured on the server yet. Add OPENAI_API_KEY or GEMINI_API_KEY.',
    });
  }

  // One Azure continuous recognizer per user — closing leftovers avoids 4429.
  await destroySpeechSessionsForUser(req.auth.user.id);

  const session = createSpeechSession({
    userId: req.auth.user.id,
    email: req.auth.user.email,
    prompt,
    history,
    skill,
    autoRespond,
    language,
  });

  const publicBase = String(process.env.PUBLIC_API_URL || `http://127.0.0.1:${process.env.PORT || 8787}`).replace(/\/$/, '');
  const wsBase = publicBase.replace(/^http/, 'ws');

  res.status(201).json({
    sessionId: session.id,
    expiresAt: new Date(session.expiresAt).toISOString(),
    wsUrl: `${wsBase}/v1/speech/ws`,
    autoRespond: session.autoRespond,
    skill: session.skill,
  });
});

module.exports = router;
