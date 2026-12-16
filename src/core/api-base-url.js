const fs = require("fs");
const path = require("path");

const DEFAULT_LOCAL_API_URL = "http://127.0.0.1:8787";
const BAKED_RELATIVE = path.join("config", "opencluely-api-url.json");

function normalizeApiUrl(raw) {
  if (raw == null) return "";
  return String(raw).trim().replace(/\/$/, "");
}

function isLoopbackApiUrl(url) {
  const value = normalizeApiUrl(url);
  if (!value) return false;
  try {
    const parsed = new URL(value);
    const host = String(parsed.hostname || "").toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1";
  } catch (_) {
    return /127\.0\.0\.1|localhost|::1/i.test(value);
  }
}

function readBakedApiUrl(appRoot) {
  const roots = [];
  if (appRoot) roots.push(appRoot);
  // Packaged asar / project root relative to this file: src/core → ../../
  roots.push(path.join(__dirname, "..", ".."));

  for (const root of roots) {
    const filePath = path.join(root, BAKED_RELATIVE);
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      const url = normalizeApiUrl(parsed && parsed.apiUrl);
      if (url) return url;
    } catch (_) { /* try next */ }
  }

  try {
    const baked = require("../../config/opencluely-api-url.json");
    const url = normalizeApiUrl(baked && baked.apiUrl);
    if (url) return url;
  } catch (_) { /* no baked config */ }

  return "";
}

/**
 * Resolve the API base URL for the desktop app.
 *
 * Packaged builds: prefer the baked production URL. Ignore loopback values from
 * userData `.env` (first-run used to copy env.example with 127.0.0.1:8787, which
 * overrode the baked Railway URL after the first successful launch).
 *
 * Development: env wins, then baked, then localhost.
 */
function resolveApiBaseUrl(options = {}) {
  const fromEnv = normalizeApiUrl(options.envUrl != null ? options.envUrl : process.env.OPENCLUELY_API_URL);
  const baked = normalizeApiUrl(options.bakedUrl != null ? options.bakedUrl : readBakedApiUrl(options.appRoot));
  const isPackaged = options.isPackaged === true;

  if (isPackaged) {
    if (baked) return baked;
    if (fromEnv && !isLoopbackApiUrl(fromEnv)) return fromEnv;
    return fromEnv || DEFAULT_LOCAL_API_URL;
  }

  if (fromEnv) return fromEnv;
  if (baked) return baked;
  return DEFAULT_LOCAL_API_URL;
}

module.exports = {
  DEFAULT_LOCAL_API_URL,
  normalizeApiUrl,
  isLoopbackApiUrl,
  readBakedApiUrl,
  resolveApiBaseUrl,
};
