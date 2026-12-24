'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { requireMinClient } = require('../middleware/require-min-client');
const { hasFreeAccess, getActiveSubscription } = require('../users/service');
const { isRazorpayConfigured } = require('../billing/razorpay');
const { createUsageService } = require('../usage/sessions');

const router = express.Router();
const usage = createUsageService();

router.use(requireAuth, (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!isRazorpayConfigured()) return res.status(404).json({ error: 'TEST_SESSIONS_DISABLED' });
  next();
});

function handle(action) {
  return async (req, res, next) => {
    try {
      const user = req.auth.user;
      if (['start','resume','heartbeat'].includes(action)) {
        const sub = await getActiveSubscription(user.id);
        if (hasFreeAccess(user.email) || sub?.status === 'active') {
          return res.status(403).json({ error: 'ALREADY_COVERED' });
        }
      }
      const result = await usage.run(user.id, action, {
        deviceId: req.get('x-session-device'),
        id: req.params.id || req.body?.id,
        revision: req.body?.revision,
      });
      res.json(result);
    } catch (err) {
      if (err.expose) return res.status(err.status).json({ error: err.code });
      next(err);
    }
  };
}

router.get('/current', handle('current'));
router.post('/', requireMinClient, handle('start'));
for (const action of ['heartbeat','resume','pause','end']) {
  router.post('/:id/' + action, ...(['heartbeat','resume'].includes(action) ? [requireMinClient] : []), handle(action));
}

module.exports = { router, usage };
