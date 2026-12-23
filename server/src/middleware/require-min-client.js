'use strict';

const { evaluateClientVersion } = require('../config/app-version');

/**
 * Reject managed API calls from clients below MIN_CLIENT_VERSION.
 * Desktop also hard-blocks locally; this is the server-side backstop.
 */
function requireMinClient(req, res, next) {
  // Pre-updater builds send no version. Treat them as 0.0.0 so a positive
  // minimum blocks them, while an unset minimum keeps old installs working.
  const current = req.get('x-opencluely-version') || req.get('x-client-version');
  const policy = evaluateClientVersion(current);
  if (policy.updateRequired !== 'hard') {
    return next();
  }
  return res.status(426).json(requiredUpdateBody(policy));
}

function requiredUpdateBody(policy) {
  return {
    error: 'CLIENT_UPDATE_REQUIRED',
    message: policy.message,
    updateRequired: 'hard',
    minimumVersion: policy.minimumVersion,
    latestVersion: policy.latestVersion,
    releaseUrl: policy.releaseUrl,
    currentVersion: policy.currentVersion,
  };
}

module.exports = { requireMinClient, requiredUpdateBody };
