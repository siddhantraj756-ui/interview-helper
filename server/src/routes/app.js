'use strict';

const express = require('express');
const { evaluateClientVersion } = require('../config/app-version');

const router = express.Router();

/**
 * Public desktop update policy.
 * Soft = newer build available. Hard = below MIN_CLIENT_VERSION (API breaking).
 */
router.get('/version', (req, res) => {
  const current =
    req.query.current ||
    req.get('x-opencluely-version') ||
    req.get('x-client-version') ||
    '0.0.0';
  res.json(evaluateClientVersion(current));
});

module.exports = router;
