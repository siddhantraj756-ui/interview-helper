const fs = require('fs');
const path = require('path');
const os = require('os');

/**
 * First-run detection and onboarding helper.
 *
 * Responsibilities:
 *   - Decide whether this is the user's first launch of OpenCluely
 *   - Auto-create a default `.env` from `env.example` if one is missing
 *   - Report whether an OpenAI or Gemini API key is configured
 *   - Persist a "first-run completed" sentinel so we don't nag on every launch
 *
 * The settings UI is the source of truth for API-key entry. This module
 * only handles the bootstrap so the user has something to edit on first
 * launch.
 */
class FirstRunManager {
  constructor(options = {}) {
    this.cwd = options.cwd || process.cwd();
    this.envPath = options.envPath || path.join(this.cwd, '.env');
    this.sentinelPath = options.sentinelPath || path.join(this.cwd, '.opencluely-firstrun-completed');
    this.logger = options.logger || console;
  }

  /**
   * Returns true if this looks like a fresh install — no .env, no
   * sentinel file, or .env exists but has no LLM provider key.
   */
  needsOnboarding() {
    // Sentinel means the user finished (or skipped) the wizard — including
    // managed-AI-only setups with no local BYOK keys. Do not re-open
    // onboarding every launch just because .env has no Gemini/OpenAI key.
    if (fs.existsSync(this.sentinelPath)) return false;
    if (!fs.existsSync(this.envPath)) return true;
    const content = this._readEnv();
    const gemini = (content.GEMINI_API_KEY || '').trim();
    const openai = (content.OPENAI_API_KEY || '').trim();
    const geminiConfigured = !!gemini && gemini !== 'your_gemini_api_key_here';
    const openaiConfigured = !!openai && openai !== 'your_openai_api_key_here';
    return !geminiConfigured && !openaiConfigured;
  }

  /**
   * Ensures a .env file exists. If not, copies env.example (if available)
   * or writes a minimal template.
   *
   * Packaged builds strip OPENCLUELY_API_URL from the template so userData
   * never overrides the baked production API URL with localhost.
   */
  ensureEnv() {
    if (fs.existsSync(this.envPath)) {
      return { created: false, path: this.envPath };
    }

    let template = this._readTemplate();
    if (this._isPackagedApp()) {
      template = this._stripApiUrlAssignment(template);
    }
    const dir = path.dirname(this.envPath);
    try {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(this.envPath, template, 'utf8');
      try {
        fs.chmodSync(this.envPath, 0o600);
      } catch (_) { /* best effort */ }
      return { created: true, path: this.envPath };
    } catch (e) {
      this.logger.error && this.logger.error('Failed to create .env', { error: e.message });
      return { created: false, path: this.envPath, error: e.message };
    }
  }

  _isPackagedApp() {
    try {
      const { app } = require('electron');
      return !!(app && app.isPackaged);
    } catch (_) {
      return false;
    }
  }

  _stripApiUrlAssignment(template) {
    return String(template || '')
      .split(/\r?\n/)
      .filter((line) => !/^\s*OPENCLUELY_API_URL\s*=/.test(line))
      .join(os.EOL);
  }

  /**
   * Mark the first-run as completed so we don't keep prompting.
   */
  markCompleted() {
    try {
      fs.writeFileSync(this.sentinelPath, new Date().toISOString(), 'utf8');
    } catch (e) {
      this.logger.warn && this.logger.warn('Could not write first-run sentinel', {
        error: e.message
      });
    }
  }

  /**
   * Get a snapshot of the current setup state for UI / logging.
   */
  getStatus() {
    const env = this._readEnv();
    const gemini = (env.GEMINI_API_KEY || '').trim();
    const openai = (env.OPENAI_API_KEY || '').trim();
    return {
      envExists: fs.existsSync(this.envPath),
      sentinelExists: fs.existsSync(this.sentinelPath),
      geminiConfigured: !!gemini && gemini !== 'your_gemini_api_key_here',
      openaiConfigured: !!openai && openai !== 'your_openai_api_key_here',
      azureConfigured: !!(env.AZURE_SPEECH_KEY || '').trim() && !!(env.AZURE_SPEECH_REGION || '').trim(),
      whisperConfigured: !!(env.WHISPER_COMMAND || '').trim(),
      needsOnboarding: this.needsOnboarding()
    };
  }

  _readEnv() {
    try {
      const content = fs.readFileSync(this.envPath, 'utf8');
      const result = {};
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eq = line.indexOf('=');
        if (eq === -1) continue;
        const key = line.slice(0, eq).trim();
        let value = line.slice(eq + 1).trim();

        // If the value is quoted, find the matching closing quote and
        // take everything between. Anything after the closing quote is
        // treated as trailing whitespace/comment.
        if (value.startsWith('"') || value.startsWith("'")) {
          const quote = value[0];
          const closeIdx = value.indexOf(quote, 1);
          if (closeIdx !== -1) {
            value = value.slice(1, closeIdx);
          }
        } else {
          // Unquoted: strip trailing inline comment (a " #" sequence).
          const hashIdx = value.indexOf(' #');
          if (hashIdx !== -1) value = value.slice(0, hashIdx).trim();
        }

        result[key] = value;
      }
      return result;
    } catch (_) {
      return {};
    }
  }

  _readTemplate() {
    // Prefer env.example if it ships in the project; otherwise write a
    // minimal template that the user can extend.
    const candidates = [
      path.join(this.cwd, 'env.example'),
      path.join(__dirname, '..', '..', 'env.example'),
    ];
    for (const candidate of candidates) {
      try {
        return fs.readFileSync(candidate, 'utf8');
      } catch (_) { /* try next */ }
    }
    return [
      '# OpenCluely configuration',
      '# Add your Google Gemini API key below — the app picks it up immediately.',
      '# Get a key from: https://aistudio.google.com/',
      '',
      'GEMINI_API_KEY=your_gemini_api_key_here',
      '',
      '# Speech provider: "whisper" (local) or "azure" (cloud).',
      '# WHISPER_COMMAND is auto-set to the project-local venv when you',
      '# install Whisper through the onboarding wizard, so no PATH change',
      '# or restart is needed.',
      'SPEECH_PROVIDER=whisper',
      'WHISPER_COMMAND=whisper',
      '# WHISPER_MODEL_DIR is optional. Leave it unset and the app stores model',
      '# weights in a stable app-data folder. Set an absolute path to override.',
      '# WHISPER_MODEL_DIR=',
      'WHISPER_MODEL=tiny',
      'WHISPER_LANGUAGE=en',
      'WHISPER_DEVICE=auto',
      'WHISPER_PYTHON=',
      'WHISPER_CAPTURE_MODE=vad',
      'WHISPER_RESPONSE_TARGET=both',
      'WHISPER_MANUAL_MAX_MS=90000',
      'WHISPER_GPU_IDLE_MS=300000',
      'WHISPER_SEGMENT_MS=2000',
      ''
    ].join(os.EOL);
  }
}

module.exports = FirstRunManager;
module.exports.FirstRunManager = FirstRunManager;
