'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { createCreditService } = require('../credits/service');

const router = express.Router();
const credits = createCreditService();

router.use(requireAuth, (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.get('/', async (req, res, next) => {
  try {
    res.json(await credits.balance(req.auth.user.id));
  } catch (err) { next(err); }
});

router.get('/ledger', async (req, res, next) => {
  const { before, limit = '25' } = req.query;
  if (typeof limit !== 'string' || !/^(?:[1-9]\d?|100)$/.test(limit) ||
      (before !== undefined && (typeof before !== 'string' || !/^[1-9]\d{0,18}$/.test(before)
        || BigInt(before) > 9223372036854775807n))) {
    return res.status(400).json({ error: 'INVALID_PAGINATION' });
  }
  try {
    res.json(await credits.ledger(req.auth.user.id, { before, limit: Number(limit) }));
  } catch (err) { next(err); }
});

module.exports = router;
