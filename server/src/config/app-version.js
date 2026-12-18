'use strict';

function parseSemver(version) {
  const cleaned = String(version || '')
    .trim()
    .replace(/^v/i, '')
    .split(/[-+]/)[0];
  const parts = cleaned.split('.').map((part) => {
    const n = Number.parseInt(part, 10);
    return Number.isFinite(n) ? n : 0;
  });
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

function compareSemver(a, b) {
  const left = parseSemver(a);
  const right = parseSemver(b);
  for (let i = 0; i < 3; i += 1) {
    if (left[i] < right[i]) return -1;
    if (left[i] > right[i]) return 1;
  }
  return 0;
}

function getMinimumClientVersion() {
  return String(process.env.MIN_CLIENT_VERSION || '0.0.0').trim() || '0.0.0';
}

function getLatestClientVersion() {
  const value = String(process.env.APP_LATEST_VERSION || '').trim();
  return value || null;
}

function getReleaseUrl() {
  return (
    String(process.env.APP_RELEASE_URL || '').trim() ||
    'https://github.com/siddhantraj756-ui/interview-helper/releases/latest'
  );
}

/**
 * Soft vs hard update policy for a desktop client version.
 *
 * - hard: current < MIN_CLIENT_VERSION (set this when the API is incompatible)
 * - soft: current < APP_LATEST_VERSION (optional; UI also uses GitHub updater)
 * - none: otherwise
 */
function evaluateClientVersion(currentVersion) {
  const supplied = String(currentVersion || '').trim();
  const current = /^v?\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/i.test(supplied) ? supplied : '0.0.0';
  const minimumVersion = getMinimumClientVersion();
  const latestVersion = getLatestClientVersion();
  const releaseUrl = getReleaseUrl();

  let updateRequired = 'none';
  if (compareSemver(current, minimumVersion) < 0) {
    updateRequired = 'hard';
  } else if (latestVersion && compareSemver(current, latestVersion) < 0) {
    updateRequired = 'soft';
  }

  return {
    ok: true,
    currentVersion: current,
    minimumVersion,
    latestVersion,
    updateRequired,
    releaseUrl,
    message:
      updateRequired === 'hard'
        ? 'This app version is no longer supported. Update to continue.'
        : updateRequired === 'soft'
          ? 'A newer OpenCluely release is available.'
          : null,
  };
}

module.exports = {
  parseSemver,
  compareSemver,
  getMinimumClientVersion,
  getLatestClientVersion,
  getReleaseUrl,
  evaluateClientVersion,
};
