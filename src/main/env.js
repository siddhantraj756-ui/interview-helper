const path = require("path");
const fs = require("fs");
const { app } = require("electron");

// ── Resolve a stable .env location ──
// In packaged builds process.cwd() is unstable and frequently read-only
// (NSIS install dir, AppImage mount, .app bundle), so the canonical config
// lives in Electron's userData directory. We still prefer an existing
// project-local .env in development (npm start) so the dev workflow is
// unchanged. Both onboarding (FirstRunManager) and persistEnvUpdates() write
// to this same path so settings survive restarts on every platform.
function resolveEnvPath() {
  try {
    const userDataEnv = path.join(app.getPath("userData"), ".env");
    const projectEnv = path.join(process.cwd(), ".env");
    // Prefer a project .env only when it already exists and userData has none
    // (i.e. a developer running from the repo). Otherwise use userData.
    if (!fs.existsSync(userDataEnv) && fs.existsSync(projectEnv)) {
      return projectEnv;
    }
    return userDataEnv;
  } catch (_) {
    // On packaged macOS builds, process.cwd() may be inside a read-only .app
    // bundle. Fall back to userData so .env writes never fail.
    try {
      return path.join(app.getPath("userData"), ".env");
    } catch (e2) {
      return path.join(process.cwd(), ".env");
    }
  }
}

const ENV_PATH = resolveEnvPath();

// Format a value for a single .env line. Newlines are collapsed to spaces and
// backslashes are kept verbatim (doubling them corrupts Windows paths on the
// next load). Values containing whitespace, a double-quote, or a leading '#'
// are wrapped in single quotes so dotenv parses them as one token — essential
// for Whisper commands like:  "C:\Users\Jane Doe\...\python.exe" -m whisper
function formatEnvValue(raw) {
  const v = String(raw).replace(/[\r\n]+/g, " ").trim();
  if (!/[\s"#]/.test(v)) return v;
  if (!v.includes("'")) return `'${v}'`;
  // Rare: value already contains a single quote — fall back to double quotes.
  return `"${v.replace(/"/g, '\\"')}"`;
}

/**
 * Write key=value pairs to the project's .env file. Existing keys are
 * replaced in-place; new keys are appended. Comments and unrelated lines
 * are preserved. Uses an atomic write (temp file + rename) so a crash
 * mid-write cannot corrupt .env.
 *
 * @param {Object<string, string>} updates - keys to upsert
 * @param {{ logger?: { error: Function, info: Function } }} [opts]
 * @returns {string[]} keys that were actually persisted
 */
function persistEnvUpdates(updates, opts = {}) {
  const logger = opts.logger || console;
  if (!updates || typeof updates !== "object") return [];
  const keys = Object.keys(updates);
  if (keys.length === 0) return [];

  const envPath = ENV_PATH;

  let existing = "";
  try {
    existing = fs.readFileSync(envPath, "utf8");
  } catch (_) {
    existing = "";
  }

  const existingLines = existing.length > 0 ? existing.split(/\r?\n/) : [];
  const updated = new Set();
  const outLines = [];

  for (const line of existingLines) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=/);
    if (m && Object.prototype.hasOwnProperty.call(updates, m[1])) {
      const key = m[1];
      outLines.push(`${key}=${formatEnvValue(updates[key])}`);
      updated.add(key);
    } else {
      outLines.push(line);
    }
  }

  for (const key of keys) {
    if (!updated.has(key)) {
      outLines.push(`${key}=${formatEnvValue(updates[key])}`);
      updated.add(key);
    }
  }

  const newContent = outLines.join("\n");
  try {
    const tmpPath = envPath + ".tmp";
    fs.writeFileSync(tmpPath, newContent, "utf8");
    fs.renameSync(tmpPath, envPath);
  } catch (e) {
    logger.error("Failed to persist .env updates", {
      error: e.message,
      keys,
    });
    return [];
  }

  for (const key of keys) {
    process.env[key] = String(updates[key]);
  }

  logger.info("Persisted .env updates", { keys: Array.from(updated) });
  return Array.from(updated);
}

function clearSavedPersonalContext(persistFn) {
  const keys = ["PERSONAL_DETAILS", "CANDIDATE_RESUME", "JOB_DESCRIPTION"];
  const savedValues = fs.existsSync(ENV_PATH)
    ? require("dotenv").parse(fs.readFileSync(ENV_PATH, "utf8"))
    : {};
  const hasSavedContext = keys.some((key) => savedValues[key]);

  if (hasSavedContext) {
    const persistedKeys = persistFn({
      PERSONAL_DETAILS: "",
      CANDIDATE_RESUME: "",
      JOB_DESCRIPTION: "",
    });
    if (persistedKeys.length !== keys.length) {
      throw new Error("Could not remove saved personal context from the .env file");
    }
  } else {
    keys.forEach((key) => {
      process.env[key] = "";
    });
  }
}

/**
 * Remove keys from the active .env file (and process.env). Used to clear
 * poisoned OPENCLUELY_API_URL=http://127.0.0.1:8787 entries that first-run
 * copied from env.example into packaged userData.
 */
function removeEnvKeys(keys, opts = {}) {
  const logger = opts.logger || console;
  const list = Array.isArray(keys) ? keys.filter(Boolean) : [];
  if (list.length === 0) return [];

  const envPath = ENV_PATH;
  let existing = "";
  try {
    existing = fs.readFileSync(envPath, "utf8");
  } catch (_) {
    for (const key of list) delete process.env[key];
    return list;
  }

  const removeSet = new Set(list);
  const existingLines = existing.length > 0 ? existing.split(/\r?\n/) : [];
  const outLines = [];
  const removed = [];

  for (const line of existingLines) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=/);
    if (m && removeSet.has(m[1])) {
      removed.push(m[1]);
      continue;
    }
    outLines.push(line);
  }

  if (removed.length === 0) {
    for (const key of list) delete process.env[key];
    return [];
  }

  try {
    const tmpPath = envPath + ".tmp";
    fs.writeFileSync(tmpPath, outLines.join("\n"), "utf8");
    fs.renameSync(tmpPath, envPath);
  } catch (e) {
    logger.error("Failed to remove .env keys", { error: e.message, keys: removed });
    return [];
  }

  for (const key of removed) delete process.env[key];
  logger.info("Removed .env keys", { keys: removed });
  return removed;
}

module.exports = {
  resolveEnvPath,
  ENV_PATH,
  formatEnvValue,
  persistEnvUpdates,
  removeEnvKeys,
  clearSavedPersonalContext,
};
