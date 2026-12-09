const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { getActiveSubscription, toPublicUser } = require('../users/service');

const router = express.Router();

router.get('/', requireAuth, async (req, res, next) => {
  try {
    const subscription = await getActiveSubscription(req.auth.user.id);
    res.json(toPublicUser(req.auth.user, subscription, req.auth.profile));
  } catch (err) {
    next(err);
  }
});

router.get('/entitlements', requireAuth, async (req, res, next) => {
  try {
    const subscription = await getActiveSubscription(req.auth.user.id);
    const me = toPublicUser(req.auth.user, subscription, req.auth.profile);
    res.json(me.entitlements);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
