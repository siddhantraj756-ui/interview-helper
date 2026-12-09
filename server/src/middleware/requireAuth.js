const { resolveAuthFromToken } = require('../auth/resolveAuth');

async function requireAuth(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    req.auth = await resolveAuthFromToken(token);
    next();
  } catch (err) {
    const status = err.status || 500;
    res.status(status).json({
      error: err.code || 'AUTH_REQUIRED',
      message: err.expose ? err.message : 'Authentication failed',
    });
  }
}

module.exports = { requireAuth };
