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

module.exports = { parseSemver, compareSemver };
