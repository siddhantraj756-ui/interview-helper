'use strict';

// Only this listener should be shared with zrok. The desktop API stays private.
const express = require('express');
const { isRazorpayConfigured } = require('../src/billing/razorpay');
const { getPool, close } = require('../src/db');
const { verifyTarget } = require('./migrate');
const webhooks = require('../src/routes/webhooks');

function createWebhookApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    if (req.method !== 'POST' || req.path !== '/v1/webhooks/razorpay') {
      return res.sendStatus(404);
    }
    next();
  });
  app.use('/v1/webhooks', express.raw({ type: 'application/json', inflate: false }), webhooks);
  app.use((err, _req, res, _next) => {
    res.sendStatus(err.status === 413 ? 413 : 400);
  });
  return app;
}

async function start() {
  require('dotenv').config({ path: require('node:path').join(__dirname, '..', '.env') });
  if (!isRazorpayConfigured()) throw Error('Test credentials required');
  const pool = getPool();
  const { rows: [target] } = await pool.query("SELECT current_setting('neon.branch_id', true) AS branch");
  if (verifyTarget(target.branch, pool.options.connectionString) !== 'Neon Dev') {
    throw Error('Requires Neon Dev');
  }
  const server = createWebhookApp().listen(8788, '127.0.0.1', () => {
    console.log('Neon Dev ready for POST /v1/webhooks/razorpay on 127.0.0.1:8788');
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => server.close(() => close()));
  }
}

if (require.main === module) start().catch(async () => {
  console.error('Webhook listener stopped. Check Git dev, Neon Dev and test credentials.');
  process.exitCode = 1;
  await close();
});

module.exports = { createWebhookApp };
