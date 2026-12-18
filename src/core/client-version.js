'use strict';

function getClientVersion() {
  try {
    // eslint-disable-next-line global-require
    const { app } = require('electron');
    if (app?.getVersion) return String(app.getVersion());
  } catch (_) { /* ignore */ }
  try {
    // eslint-disable-next-line global-require
    return String(require('../../package.json').version || '');
  } catch (_) {
    return '';
  }
}

function clientVersionHeaders() {
  const version = getClientVersion();
  return version ? { 'X-OpenCluely-Version': version } : {};
}

module.exports = { getClientVersion, clientVersionHeaders };
