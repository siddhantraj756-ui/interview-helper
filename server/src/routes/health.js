const express = require('express');
const { ping } = require('../db');
const { isRazorpayConfigured } = require('../billing/razorpay');

const router = express.Router();

/**
 * Liveness only — no DB. Desktop login uses this so a cold Neon wake-up
 * does not look like "API not reachable".
 */
router.get('/healthz', (_req, res) => {
  res.json({
    monthlyLimit: require('../usage/service').getMonthlyLimit(),
    testCheckout: isRazorpayConfigured(),
    ok: true,
    service: 'opencluely-api',
    time: new Date().toISOString(),
  });
});

router.get('/health', async (_req, res) => {
  try {
    const db = await ping();
    res.json({
      ok: true,
      service: 'opencluely-api',
      database: 'connected',
      time: db.now,
    });
  } catch (err) {
    // App process is up; database may still be cold-starting (Neon / pooler).
    // Return 200 degraded so clients do not treat this as "server unreachable".
    res.status(200).json({
      ok: true,
      degraded: true,
      service: 'opencluely-api',
      database: null,
      error: 'DB_UNAVAILABLE',
      message: 'Database temporarily unavailable',
      time: new Date().toISOString(),
    });
  }
});

module.exports = router;
