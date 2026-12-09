const express = require('express');
const { ping } = require('../db');

const router = express.Router();

router.get('/health', async (_req, res) => {
  try {
    const db = await ping();
    res.json({
      ok: true,
      service: 'opencluely-api',
      database: db.database,
      time: db.now,
    });
  } catch (err) {
    res.status(503).json({
      ok: false,
      error: 'DB_UNAVAILABLE',
      message: err.message,
    });
  }
});

module.exports = router;
