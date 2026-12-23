'use strict';

// Only the macOS release jobs use this config. Keep local builds unsigned.
const base = require('../package.json').build;

function releaseConfig(env) {
  if (env.MAC_SIGNING_ENABLED !== 'true') return base;
  for (const name of ['CSC_LINK', 'CSC_KEY_PASSWORD', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID']) {
    if (!env[name]) throw new Error('Missing Mac signing secret ' + name);
  }
  const mac = { ...base.mac, hardenedRuntime: true, notarize: { teamId: env.APPLE_TEAM_ID } };
  delete mac.identity; // Allow electron-builder to select the imported Developer ID.
  return {
    ...base,
    mac,
    forceCodeSigning: true,
    extraMetadata: { ...base.extraMetadata, macNativeUpdates: true },
  };
}

module.exports = releaseConfig(process.env);
