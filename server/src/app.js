const express = require('express');
const cors = require('cors');
const { isClerkConfigured } = require('./auth/clerk');
const { isRazorpayConfigured } = require('./billing/razorpay');
const healthRouter = require('./routes/health');
const authRouter = require('./routes/auth');
const meRouter = require('./routes/me');
const billingRouter = require('./routes/billing');
const creditsRouter = require('./routes/credits');
const webhooksRouter = require('./routes/webhooks');
const aiRouter = require('./routes/ai');
const speechRouter = require('./routes/speech');
const appRouter = require('./routes/app');
const { requireMinClient } = require('./middleware/require-min-client');
const { isPlatformAiConfigured } = require('./providers/platform');
const { isAzureSpeechConfigured } = require('./speech/azure-recognizer');

function createApp() {
  const app = express();

  app.use(cors({ origin: true }));

  // Razorpay needs the raw body for signature verification.
  app.use('/v1/webhooks', express.raw({ type: '*/*' }), webhooksRouter);

  // Screenshot managed AI sends base64 images — keep headroom above 1mb.
  app.use(express.json({ limit: '12mb' }));

  app.get('/', (req, res) => {
    const accept = String(req.headers.accept || '');
    if (accept.includes('text/html')) {
      return res.redirect(302, '/auth/desktop');
    }
    res.json({
      name: 'opencluely-api',
      version: '0.1.0',
      phase: 2,
      authConfigured: isClerkConfigured(),
      billingConfigured: isRazorpayConfigured(),
      platformAiConfigured: isPlatformAiConfigured(),
      azureSpeechConfigured: isAzureSpeechConfigured(),
      loginUrl: '/auth/desktop',
      docs: 'See PHASE2.md in the repo root',
    });
  });

  app.use(healthRouter);
  app.use('/auth', authRouter);
  app.use('/v1/app', appRouter);
  app.use('/v1/me', meRouter);
  app.use('/v1/billing', billingRouter);
  app.use('/v1/credits', creditsRouter);
  app.use('/v1/usage/sessions', require('./routes/usage').router);
  app.use('/v1/admin', require('./routes/admin'));
  app.use('/admin', require('./routes/admin-page'));
  app.use('/v1/ai', requireMinClient, aiRouter);
  app.use('/v1/speech', requireMinClient, speechRouter);
  // Hosted checkout page
  app.use('/billing', billingRouter);

  app.use((err, _req, res, _next) => {
    // Body parser errors can contain the original request, including uploaded content.
    if (err.type?.startsWith('entity.') || err.type === 'encoding.unsupported' ||
        err.type === 'charset.unsupported' || err.type?.startsWith('request.')) {
      return res.status(err.status || 400).json({ error: 'INVALID_REQUEST', message: 'Invalid request body' });
    }
    console.error('[api] request failed', err.status || 500);
    res.status(err.status || 500).json({
      error: (err.expose && err.code) || 'INTERNAL_ERROR',
      message: err.expose ? err.message : 'Something went wrong',
    });
  });

  return app;
}

module.exports = { createApp };
