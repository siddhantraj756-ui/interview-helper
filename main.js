const path = require("path");
const fs = require("fs");
const { fileURLToPath } = require("url");
const { app, BrowserWindow, globalShortcut, session, ipcMain } = require("electron");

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
require("dotenv").config({ path: ENV_PATH });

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

// ── Linux GPU process crash workaround ──
// On many Linux setups (Wayland, X11 without GPU drivers, Docker, headless,
// or systems with broken Mesa/NVIDIA stacks), Chromium's GPU process crashes
// on startup with:
//   FATAL:gpu_data_manager_impl_private.cc(448)] GPU process isn't usable.
// This kills the entire app and can leave orphan helper processes that
// exhaust the X11 client limit, producing "Maximum number of clients reached".
//
// Disabling hardware acceleration and the GPU subprocess forces Chromium to
// render via the CPU (SwiftShader). OpenCluely's UI is light enough that
// this is imperceptible, and it eliminates the GPU crash entirely.
if (process.platform === "linux") {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("disable-gpu");
  app.commandLine.appendSwitch("disable-gpu-compositing");
  app.commandLine.appendSwitch("disable-software-rasterizer");
  app.commandLine.appendSwitch("disable-gpu-sandbox");
  // On X11 only; harmless on Wayland. Prevents Chromium from spawning a
  // compositor process that adds another X11 client.
  app.commandLine.appendSwitch("in-process-gpu");
}

// Keep Chromium network noise out of the terminal; app-level logs still go through Winston.
app.commandLine.appendSwitch("log-level", "3");
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-component-update");
app.commandLine.appendSwitch("disable-domain-reliability");
app.commandLine.appendSwitch("no-pings");

const logger = require("./src/core/logger").createServiceLogger("MAIN");
const config = require("./src/core/config");
const FirstRunManager = require("./src/core/first-run");

// ── Global crash guard ──
// Speech may spawn the local Whisper CLI. Keep subprocess failures from
// becoming uncaught exceptions that terminate the app; the speech service
// reports capture and recognition errors through its UI events.
process.on("uncaughtException", (err) => {
  logger.error("Uncaught exception (kept alive)", {
    error: err && err.message,
    stack: err && err.stack,
  });
});
process.on("unhandledRejection", (reason) => {
  logger.error("Unhandled rejection (kept alive)", {
    reason: String((reason && reason.message) || reason),
  });
});

// Services
// Screen capture (image-based)
const captureService = require("./src/services/capture.service");
const speechService = require("./src/services/speech.service");
const llmService = require("./src/services/llm.service");
const CredentialStore = require("./src/services/credential-store");
const ProviderManager = require("./src/services/provider-manager");
const AuthService = require("./src/services/auth.service");
const ManagedAiClient = require("./src/services/managed-ai.client");
const CloudSpeechClient = require("./src/services/cloud-speech.client");
const { normalizeCodingLanguage, normalizeActiveSkill, SETTING_SELECT_OPTIONS, isValidSettingSelection } = require("./src/services/selection-validator");
const { sumTranscriptionProcessingMs } = require("./src/services/timing");
const { AudioPerformanceTracker } = require("./src/services/audio-performance");
const credentialStore = new CredentialStore();
const authService = new AuthService({
  credentialStore,
  getApiBaseUrl: () => {
    if (process.env.OPENCLUELY_API_URL) {
      return String(process.env.OPENCLUELY_API_URL).trim().replace(/\/$/, "");
    }
    // Packaged releases bake the URL via `npm run build:*:prod` → config/opencluely-api-url.json
    try {
      const baked = require("./config/opencluely-api-url.json");
      if (baked && baked.apiUrl) {
        return String(baked.apiUrl).trim().replace(/\/$/, "");
      }
    } catch (_) { /* use localhost default */ }
    return "http://127.0.0.1:8787";
  },
});
function handleManagedAuthExpired(message) {
  authService.clearSession();
  authService.clearEntitlementCache();
  try {
    windowManager.broadcastToAllWindows("auth-changed", {
      success: false,
      user: null,
      error: message || "Session expired. Please log in again.",
    });
  } catch (_) {}
  logger.warn("Cleared expired managed auth session", { message });
}

const managedAiClient = new ManagedAiClient({
  getApiBaseUrl: () => authService.getApiBaseUrlValue(),
  getAccessToken: () => authService.getAccessToken(),
  onUnauthorized: handleManagedAuthExpired,
});
const cloudSpeechClient = new CloudSpeechClient({
  getApiBaseUrl: () => authService.getApiBaseUrlValue(),
  getAccessToken: () => authService.getAccessToken(),
  onUnauthorized: handleManagedAuthExpired,
});
const providerManager = new ProviderManager({
  geminiService: llmService,
  credentialStore,
  getCandidateContext: () => ({
    candidateContext: process.env.PERSONAL_DETAILS || '',
    resume: process.env.CANDIDATE_RESUME || '',
    jobDescription: process.env.JOB_DESCRIPTION || ''
  }),
  getManagedAccess: () => authService.getManagedAccess(),
  managedAiClient,
});

// Managers
const windowManager = require("./src/managers/window.manager");
const sessionManager = require("./src/managers/session.manager");

class ApplicationController {
  constructor() {
    this.isReady = false;
    this.starting = false;
    this.activeSkill = normalizeActiveSkill(process.env.ACTIVE_SKILL) || "dsa";
    this.performanceTracker = new AudioPerformanceTracker({ logger });
    // Default to C++ so language is enforced from first run
    this.codingLanguage = normalizeCodingLanguage(process.env.CODING_LANGUAGE) || "cpp";
    sessionManager.setActiveSkill(this.activeSkill);
    this.speechAvailable = false;
    this._systemAudioCaptureArmed = false;
    this._usingCloudSpeech = false;
    this._cloudSpeechAutoRespond = false;
    this._cloudLlmMessageId = null;
    this._audioChunkDiagnostic = { startedAt: 0, chunks: 0, bytes: 0, peakRms: 0 };
    this._speechTranscriptSequence = 0;
    this._pendingSpeechTranscripts = [];


    // First-run onboarding: detects missing .env / API key and triggers
    // a settings-window prompt on first launch so users don't have to
    // dig through docs to figure out they need a Gemini API key.
    this.firstRunManager = new FirstRunManager({
      logger: logger,
      // .env and the sentinel both live in userData so they survive cwd
      // changes and read-only install dirs (the app may be launched from
      // any directory). ENV_PATH is the same file dotenv loaded at startup
      // and that persistEnvUpdates() writes to.
      envPath: ENV_PATH,
      sentinelPath: path.join(app.getPath("userData"), ".opencluely-firstrun-completed"),
    });
    // Lazily-initialised in getWhisperInstaller() so tests can mock
    // the constructor without polluting main-process startup.
    this._whisperInstaller = null;
    this.isFirstRun = false;

    // Window configurations for reference
    this.windowConfigs = {
      main: { title: "OpenCluely" },
      chat: { title: "Conversation" },
      llmResponse: { title: "Conversation" },
      settings: { title: "Settings" },
    };

    this.setupStealth();
    this.setupEventHandlers();

    // Remote control service instance (Linux headless mode only)
    this.remoteService = null;
  }

  setupStealth() {
    if (config.get("stealth.disguiseProcess")) {
      process.title = config.get("app.processTitle");
    }

    // Set default stealth app name early
    if (app && typeof app.setName === 'function') {
      app.setName("Terminal ");
    }
    process.title = "Terminal ";

    if (
      process.platform === "darwin" &&
      config.get("stealth.noAttachConsole")
    ) {
      process.env.ELECTRON_NO_ATTACH_CONSOLE = "1";
      process.env.ELECTRON_NO_ASAR = "1";
    }
  }

  setupEventHandlers() {
    app.whenReady().then(() => this.onAppReady());
    app.on("window-all-closed", () => this.onWindowAllClosed());
    app.on("activate", () => this.onActivate());
    app.on("will-quit", () => this.onWillQuit());
    app.on("open-url", (event, url) => {
      event.preventDefault();
      this.handleAuthCallbackUrl(url).catch((error) => {
        logger.warn("Failed to handle open-url auth callback", { error: error.message });
      });
    });

    this.setupIPCHandlers();
    this.setupServiceEventHandlers();
  }

  handleSecondInstance(argv = []) {
    logger.info("Second instance launch detected; focusing existing windows");
    const deepLink = (argv || []).find((arg) => typeof arg === "string" && arg.startsWith("opencluely://"));
    if (deepLink) {
      this.handleAuthCallbackUrl(deepLink).catch((error) => {
        logger.warn("Failed to handle auth deep link from second instance", { error: error.message });
      });
    }

    const focusExistingWindows = () => {
      try {
        const mainWindow = windowManager.getWindow("main");
        if (mainWindow) {
          if (mainWindow.isMinimized && mainWindow.isMinimized()) {
            mainWindow.restore();
          }
          windowManager.showAllWindows();
          windowManager.showOnCurrentDesktop(mainWindow);
          mainWindow.focus();
          return;
        }

        if (this.isReady) {
          windowManager.showAllWindows();
        }
      } catch (error) {
        logger.error("Failed to focus existing instance", {
          error: error.message,
        });
      }
    };

    if (app.isReady()) {
      focusExistingWindows();
    } else {
      app.whenReady().then(focusExistingWindows);
    }
  }

  broadcastAuthChanged(payload) {
    BrowserWindow.getAllWindows().forEach((win) => {
      if (!win.isDestroyed()) {
        win.webContents.send("auth-changed", payload);
      }
    });
  }

  async handleAuthCallbackUrl(rawUrl) {
    try {
      const params = authService.extractCallbackParams(rawUrl);
      logger.info("Auth callback received", {
        url: String(rawUrl || "").split("?")[0],
        hasCode: !!params.code,
        hasToken: !!params.token,
      });
      const me = await authService.completeCallback(rawUrl);
      const payload = {
        success: !!me.ok,
        user: me.ok ? me.user : null,
        error: me.ok ? null : me.message,
      };
      this.broadcastAuthChanged(payload);
      if (me.ok) {
        try {
          windowManager.showSettings();
        } catch (_) {
          // Settings focus is best-effort after login.
        }
      }
      logger.info("Auth callback stored session", {
        loggedIn: !!me.ok,
        email: me.user?.email || null,
        error: me.ok ? null : me.message,
      });
      return payload;
    } catch (error) {
      logger.error("Auth callback failed", { error: error.message });
      this.broadcastAuthChanged({ success: false, user: null, error: error.message });
      return { success: false, error: error.message };
    }
  }

  registerAuthProtocol() {
    try {
      if (process.defaultApp) {
        if (process.argv.length >= 2) {
          app.setAsDefaultProtocolClient("opencluely", process.execPath, [path.resolve(process.argv[1])]);
        }
      } else {
        app.setAsDefaultProtocolClient("opencluely");
      }
    } catch (error) {
      logger.warn("Failed to register opencluely:// protocol", { error: error.message });
    }
  }

  async onAppReady() {
    if (this.starting || this.isReady) {
      logger.debug("onAppReady skipped: already starting or ready");
      return;
    }
    this.starting = true;
    this.registerAuthProtocol();

    // Force stealth mode IMMEDIATELY when app is ready
    app.setName("Terminal ");
    process.title = "Terminal ";

    const startupDeepLink = process.argv.find((arg) => typeof arg === "string" && arg.startsWith("opencluely://"));
    if (startupDeepLink) {
      this.handleAuthCallbackUrl(startupDeepLink).catch((error) => {
        logger.warn("Failed to handle startup auth deep link", { error: error.message });
      });
    }

    logger.info("Application starting", {
      version: config.get("app.version"),
      environment: config.get("app.isDevelopment")
        ? "development"
        : "production",
      platform: process.platform,
    });

    try {
      // Older versions saved personal context to .env. Remove those values
      // before any window or AI request can use them; new values stay in RAM.
      this.clearSavedPersonalContext();

      // ── Linux headless mode ──────────────────────────────────────────────
      // On Linux, setContentProtection is a no-op so the overlay is always
      // visible in screen shares. Instead of showing any windows, we run
      // fully headless and start a local HTTP + WebSocket server so any
      // device on the same network can control the app from a browser.
      if (process.platform === 'linux') {
        await this.startRemoteControlMode();
        return;
      }
      // ────────────────────────────────────────────────────────────────────

      this.setupPermissions();
      this.setupNetworkConfiguration();

      // Small delay to ensure desktop/space detection is accurate
      await new Promise((resolve) => setTimeout(resolve, 200));

      // First-run onboarding: ensure .env exists and read status once
      // so we can decide whether to defer showing the main overlay.
      let status;
      try {
        this.firstRunManager.ensureEnv();
        status = this.firstRunManager.getStatus();
        this.isFirstRun = status.needsOnboarding;
        logger.info("First-run status", status);
      } catch (e) {
        logger.warn("First-run check failed", { error: e.message });
        status = { needsOnboarding: false };
        this.isFirstRun = false;
      }
      const isFirstRun = status.needsOnboarding;

      await windowManager.initializeWindows({ showMainWindow: !isFirstRun });
      this.setupGlobalShortcuts();

      // Initialize default stealth mode with terminal icon
      this.updateAppIcon("terminal");

      this.starting = false;
      this.isReady = true;

      // Launch the onboarding wizard if this is the first run.
      if (this.isFirstRun) {
        // Defer slightly so all windows finish loading before we pop
        // the wizard on top of them.
        setTimeout(() => {
          try {
            windowManager.showOnboarding();
            windowManager.broadcastToAllWindows("first-run", status);
            logger.info("First-run onboarding: wizard opened");
          } catch (e) {
            logger.warn("Could not open first-run onboarding window", {
              error: e.message
            });
            // Fallback to legacy settings prompt
            try { this.showSettings(); } catch (_) { /* ignore */ }
          }
        }, 800);
      } else {
        // Already configured — mark completed so we never nag again.
        this.firstRunManager.markCompleted();
      }

      logger.info("Application initialized successfully", {
        windowCount: Object.keys(windowManager.getWindowStats().windows).length,
        currentDesktop: "detected",
      });

      sessionManager.addEvent("Application started");
    } catch (error) {
      this.starting = false;
      logger.error("Application initialization failed", {
        error: error.message,
      });
      app.quit();
    }
  }

  // ── Linux headless remote-control mode ──────────────────────────────────────

  async startRemoteControlMode() {
    logger.info('Starting Linux headless remote-control mode');

    // Still initialize speech so the remote client can toggle it
    try {
      this.speechAvailable = speechService.isAvailable
        ? speechService.isAvailable()
        : false;
    } catch (e) {
      logger.warn('Speech init skipped in remote mode', { error: e.message });
    }

    const RemoteControlService = require('./src/services/remote.service');
    this.remoteService = new RemoteControlService({
      appController:  this,
      captureService,
      llmService,
      providerManager,
      speechService,
      sessionManager,
      logger,
    });

    // Wire speech transcript events to remote clients
    speechService.on('transcription', (text, timing) => {
      this.handleTranscriptionFragment(text, timing);
    });
    speechService.on('interim-transcription', () => { /* ignored in headless mode */ });
    speechService.on('status', (status) => {
      this.speechAvailable = speechService.isAvailable
        ? speechService.isAvailable()
        : false;
    });
    speechService.on('error', () => {
      this.speechAvailable = speechService.isAvailable
        ? speechService.isAvailable()
        : false;
    });

    await this.remoteService.start();

    this.starting = false;
    this.isReady  = true;
    sessionManager.addEvent('Application started (remote-control mode)');
  }

  setupNetworkConfiguration() {
    // Configure session to handle network requests better
    const ses = session.defaultSession;
    
    // Allow HTTPS requests to Google APIs
    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      if (details.url.includes('generativelanguage.googleapis.com')) {
        const platformUA = process.platform === 'darwin'
          ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.6261.156 Safari/537.36'
          : 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.6261.156 Safari/537.36';
        details.requestHeaders['User-Agent'] = platformUA;
      }
      callback({ requestHeaders: details.requestHeaders });
    });
    
    // Handle certificate errors for Google APIs
    ses.setCertificateVerifyProc((request, callback) => {
      if (request.hostname === 'generativelanguage.googleapis.com') {
        callback(0); // Trust Google's certificates
      } else {
        callback(-2); // Use default verification
      }
    });
    
    logger.debug('Network configuration applied for Gemini API');
  }

  getApplicationWindowType(webContents) {
    for (const type of ["main", "chat", "llmResponse", "settings", "onboarding"]) {
      const window = windowManager.getWindow(type);
      if (window && !window.isDestroyed() && window.webContents === webContents) {
        return type;
      }
    }
    return null;
  }

  isTrustedAppContents(webContents) {
    if (!webContents || webContents.isDestroyed() || !this.getApplicationWindowType(webContents)) {
      return false;
    }
    try {
      const pagePath = path.resolve(fileURLToPath(webContents.getURL()));
      const appRoot = path.resolve(__dirname);
      const normalizeForComparison = (value) => process.platform === "win32"
        ? value.toLowerCase()
        : value;
      return normalizeForComparison(pagePath).startsWith(
        normalizeForComparison(appRoot + path.sep)
      );
    } catch (_) {
      return false;
    }
  }

  setupPermissions() {
    const appSession = session.defaultSession;

    // Electron exposes camera/microphone access as the single `media`
    // permission. The requested device type is provided separately in details.
    // Windows speech uses display-media loopback (no mic). macOS/Linux speech
    // uses getUserMedia microphone only while capture is armed.
    appSession.setPermissionCheckHandler(
      (webContents, permission, _requestingOrigin, details = {}) => {
        if (!this.isTrustedAppContents(webContents)) {
          return false;
        }
        // Electron 29 reports getDisplayMedia permission checks as `media`.
        // Its mediaType can be `unknown` or omitted for this legacy request;
        // physical mic/camera checks identify themselves as audio/video.
        const isLegacyDisplayCaptureCheck = permission === "media"
          && details.mediaType !== "audio"
          && details.mediaType !== "video";
        const isArmedMicCheck = permission === "media"
          && details.mediaType === "audio"
          && process.platform !== "win32"
          && !!this._systemAudioCaptureArmed;
        const granted = permission === "display-capture"
          || isLegacyDisplayCaptureCheck
          || isArmedMicCheck;
        logger.info("Permission check", {
          permission,
          mediaType: details.mediaType || "not provided",
          captureArmed: !!this._systemAudioCaptureArmed,
          granted
        });
        return granted;
      }
    );

    appSession.setPermissionRequestHandler(
      (webContents, permission, callback, details = {}) => {
        let granted = false;
        if (this.isTrustedAppContents(webContents)) {
          // Before Electron 42, getDisplayMedia was reported as a `media`
          // request with no mediaTypes. Keep that narrowly scoped legacy case
          // working on Windows. On macOS/Linux, allow microphone only while
          // speech capture is armed.
          const isLegacyDisplayCapture = permission === "media"
            && Array.isArray(details.mediaTypes)
            && details.mediaTypes.length === 0;
          const mediaTypes = Array.isArray(details.mediaTypes) ? details.mediaTypes : [];
          const isArmedMicRequest = permission === "media"
            && mediaTypes.includes("audio")
            && !mediaTypes.includes("video")
            && process.platform !== "win32"
            && !!this._systemAudioCaptureArmed;
          granted = permission === "display-capture"
            || isLegacyDisplayCapture
            || isArmedMicRequest;
        }

        logger.info("Permission request", {
          permission,
          mediaTypes: details.mediaTypes || [],
          captureArmed: !!this._systemAudioCaptureArmed,
          granted
        });
        callback(granted);
      }
    );

    appSession.setDisplayMediaRequestHandler(async (request, callback) => {
      // Electron 29 exposes system-wide loopback audio on Windows only.
      // Never grant a microphone or a window-specific audio source.
      const mainWindow = windowManager.getWindow("main");
      const mainContents = mainWindow && !mainWindow.isDestroyed()
        ? mainWindow.webContents
        : null;
      const mainFrame = mainContents && mainContents.mainFrame;
      const requestFrame = request.frame || null;
      let topRequestFrame = requestFrame;
      let requestFrameUrl = "";
      let requestFrameOrigin = "";
      try {
        if (requestFrame) {
          topRequestFrame = requestFrame.top || requestFrame;
          requestFrameUrl = topRequestFrame.url || requestFrame.url || "";
          requestFrameOrigin = topRequestFrame.origin || requestFrame.origin || "";
        }
      } catch (_) {
        topRequestFrame = null;
      }

      // Electron supplies a WebFrameMain, not a WebContents. Resolve it by
      // identity against actual BrowserWindows; this is the supported mapping
      // and avoids relying on a nonexistent frame.hostWebContents property.
      const matchedWindow = topRequestFrame
        ? BrowserWindow.getAllWindows().find((window) => {
          if (window.isDestroyed()) return false;
          return window.webContents.mainFrame === topRequestFrame
            || window.webContents.mainFrame === requestFrame;
        })
        : null;
      const matchedContents = matchedWindow && !matchedWindow.isDestroyed()
        ? matchedWindow.webContents
        : null;
      const isMainAppWindowTrusted = this.isTrustedAppContents(mainContents);
      const expectedOrigin = mainFrame && mainFrame.origin;
      const requestOrigin = request.securityOrigin || requestFrameOrigin;
      const mainUsesFileOrigin = !!mainContents && mainContents.getURL().startsWith("file:");
      const localFileOrigins = new Set(["null", "file://", "file:///"]);
      const originsMatch = (left, right) => left === right
        || (mainUsesFileOrigin
          && [left, right].every((origin) => localFileOrigins.has(origin)));
      const originMatches = !!expectedOrigin
        && originsMatch(requestOrigin, expectedOrigin)
        && (!requestFrameOrigin || originsMatch(requestFrameOrigin, expectedOrigin));
      let framePathMatchesMain = false;
      try {
        if (requestFrameUrl && mainContents) {
          const requestedPath = path.resolve(fileURLToPath(requestFrameUrl));
          const mainPath = path.resolve(fileURLToPath(mainContents.getURL()));
          const normalize = (value) => process.platform === "win32" ? value.toLowerCase() : value;
          framePathMatchesMain = normalize(requestedPath) === normalize(mainPath);
        }
      } catch (_) {
        framePathMatchesMain = false;
      }
      const speechCaptureActive = this._usingCloudSpeech
        ? cloudSpeechClient.getStatus().isRecording
        : speechService.getStatus().isRecording;
      const captureRequestActive = this._systemAudioCaptureArmed && speechCaptureActive;
      const frameIdentityFallbackAllowed = (!requestFrame || !requestFrameUrl)
        && captureRequestActive
        && originMatches;
      const frameMatchesMain = matchedContents
        ? matchedContents === mainContents
        : (framePathMatchesMain || frameIdentityFallbackAllowed) && captureRequestActive;
      const isTrustedRequester = isMainAppWindowTrusted
        && this._systemAudioCaptureArmed
        && speechCaptureActive
        && originMatches
        && frameMatchesMain;

      logger.info("Display media request", {
        platform: process.platform,
        trusted: isTrustedRequester,
        expectedWindow: "main",
        matchedWindow: matchedWindow
          ? Array.from(windowManager.windows.entries()).find(([, win]) => win === matchedWindow)?.[0] || "unknown"
          : "unavailable",
        requestFrameUrl: requestFrameUrl || "unavailable",
        frameOrigin: requestFrameOrigin || "unavailable",
        securityOrigin: request.securityOrigin || "unavailable",
        requestOrigin,
        expectedOrigin,
        userGesture: request.userGesture,
        captureArmed: this._systemAudioCaptureArmed,
        audioRequested: request.audioRequested,
        videoRequested: request.videoRequested
      });
      if (!isTrustedRequester || process.platform !== "win32" || !request.audioRequested || !request.videoRequested) {
        callback(null);
        return;
      }
      let sources;
      try {
        const { desktopCapturer } = require("electron");
        sources = await desktopCapturer.getSources({
          types: ["screen"],
          thumbnailSize: { width: 1, height: 1 }
        });
      } catch (error) {
        logger.error("System audio loopback unavailable", { error: error.message });
        callback(null);
        return;
      }
      if (!sources.length) {
        logger.error("No desktop source available for system audio loopback");
        callback(null);
        return;
      }
      logger.info("Selected Windows system audio source", {
        sourceId: sources[0].id,
        sourceName: sources[0].name,
        audioRoute: "loopback"
      });
      try {
        callback({ video: sources[0], audio: "loopback" });
      } catch (error) {
        logger.error("Electron could not deliver the selected system audio source", {
          sourceId: sources[0].id,
          error: error.message
        });
      }
    });
  }

  setupGlobalShortcuts() {
    const shortcuts = {
      "CommandOrControl+Shift+S": () => this.triggerScreenshotOCR(),
      "CommandOrControl+Shift+V": () => windowManager.toggleVisibility(),
      "CommandOrControl+Shift+I": () => windowManager.toggleInteraction(),
      "CommandOrControl+Shift+C": () => windowManager.switchToWindow("chat"),
      "CommandOrControl+Shift+M": () => this.navigateSkill(1),
      "CommandOrControl+Shift+\\": () => this.clearSessionMemory(),
      "CommandOrControl+,": () => windowManager.showSettings(),
      "Alt+A": () => windowManager.toggleInteraction(),
      "Alt+R": () => this.toggleSpeechRecognition(),
      "CommandOrControl+Shift+T": () => windowManager.forceAlwaysOnTopForAllWindows(),
      "CommandOrControl+Shift+Alt+T": () => {
        const results = windowManager.testAlwaysOnTopForAllWindows();
        logger.info('Always-on-top test triggered via shortcut', results);
      },
      // Context-sensitive shortcuts based on interaction mode
      "CommandOrControl+Up": () => this.handleUpArrow(),
      "CommandOrControl+Down": () => this.handleDownArrow(),
      "CommandOrControl+Left": () => this.handleLeftArrow(),
      "CommandOrControl+Right": () => this.handleRightArrow(),
    };

    Object.entries(shortcuts).forEach(([accelerator, handler]) => {
      const success = globalShortcut.register(accelerator, handler);
      logger.debug("Global shortcut registered", { accelerator, success });
    });

    // Fallback for Linux/Wayland where global shortcuts are blocked:
    // If a window is focused, capture the key sequence locally.
    app.on("browser-window-created", (event, win) => {
      win.webContents.on("before-input-event", (event, input) => {
        if (input.type === "keyDown" && input.shift && (input.control || input.meta)) {
          const key = input.key.toLowerCase();
          if (key === "s") {
            this.triggerScreenshotOCR();
            event.preventDefault();
          } else if (key === "v") {
            windowManager.toggleVisibility();
            event.preventDefault();
          } else if (key === "i") {
            windowManager.toggleInteraction();
            event.preventDefault();
          }
        }
      });
    });
  }

  setupServiceEventHandlers() {
    const onCaptureRequested = () => {
      const mainWindow = windowManager.getWindow("main");
      if (!mainWindow || mainWindow.isDestroyed() || !this.isTrustedAppContents(mainWindow.webContents)) {
        this._systemAudioCaptureArmed = false;
        logger.error("Cannot start system audio capture: trusted main window is unavailable");
        if (this._usingCloudSpeech) {
          cloudSpeechClient.stopSession().catch(() => {});
        } else {
          speechService.stopRecording();
        }
        return;
      }
      logger.info("Requesting speech audio capture in trusted main window", {
        platform: process.platform,
        route: process.platform === "win32" ? "display-media-loopback" : "microphone",
        webContentsId: mainWindow.webContents.id,
        frameUrl: mainWindow.webContents.getURL(),
        origin: mainWindow.webContents.mainFrame.origin,
        mode: this._usingCloudSpeech ? "cloud" : "local"
      });
      mainWindow.webContents.send("system-audio-capture-requested");
    };

    speechService.on("recording-started", () => {
      windowManager.handleRecordingStarted();
    });

    speechService.on("capture-requested", onCaptureRequested);

    speechService.on("recording-stopped", () => {
      this._systemAudioCaptureArmed = false;
      // The toggle IPC stops the renderer capture synchronously. If the
      // speech backend stops itself, reflect that once here as a fallback.
      if (windowManager.isRecording) {
        windowManager.handleRecordingStopped();
      }
    });

    speechService.on("transcription", (text) => {
      this.handleTranscriptionFragment(text);
    });

    speechService.on("interim-transcription", (text, details = {}) => {
      BrowserWindow.getAllWindows().forEach((window) => {
        window.webContents.send("interim-transcription", { text, ...details });
      });
    });

    speechService.on("status", (status) => {
      this.refreshSpeechAvailability().then((available) => {
        BrowserWindow.getAllWindows().forEach((window) => {
          window.webContents.send("speech-status", { status, available });
          window.webContents.send("speech-availability", { available });
        });
      });
    });

    speechService.on("error", (error) => {
      this.refreshSpeechAvailability().then((available) => {
        BrowserWindow.getAllWindows().forEach((window) => {
          window.webContents.send("speech-error", { error, available });
        });
      });
    });

    cloudSpeechClient.on("capture-requested", onCaptureRequested);
    cloudSpeechClient.on("recording-started", () => {
      windowManager.handleRecordingStarted();
    });
    cloudSpeechClient.on("recording-stopped", () => {
      this._systemAudioCaptureArmed = false;
      this._usingCloudSpeech = false;
      if (windowManager.isRecording) {
        windowManager.handleRecordingStopped();
      }
    });
    cloudSpeechClient.on("transcription", (text) => {
      this.handleTranscriptionFragment(text);
    });
    cloudSpeechClient.on("interim-transcription", (text, details = {}) => {
      BrowserWindow.getAllWindows().forEach((window) => {
        window.webContents.send("interim-transcription", { text, ...details, mode: "cloud" });
      });
    });
    cloudSpeechClient.on("status", (status) => {
      this.refreshSpeechAvailability().then((available) => {
        BrowserWindow.getAllWindows().forEach((window) => {
          window.webContents.send("speech-status", { status, available, mode: "cloud" });
          window.webContents.send("speech-availability", { available });
        });
      });
    });
    cloudSpeechClient.on("error", (error) => {
      this.refreshSpeechAvailability().then((available) => {
        BrowserWindow.getAllWindows().forEach((window) => {
          window.webContents.send("speech-error", { error, available, mode: "cloud" });
        });
      });
    });
    cloudSpeechClient.on("llm-start", (msg) => this.handleCloudLlmStart(msg));
    cloudSpeechClient.on("llm-delta", (delta) => this.handleCloudLlmDelta(delta));
    cloudSpeechClient.on("llm-done", (msg) => this.handleCloudLlmDone(msg));
    cloudSpeechClient.on("llm-error", (msg) => this.handleCloudLlmError(msg));
  }

  async refreshSpeechAvailability() {
    const localAvailable = speechService.isAvailable ? speechService.isAvailable() : false;
    let cloudAvailable = false;
    try {
      cloudAvailable = await cloudSpeechClient.isAvailable();
    } catch (_) {
      cloudAvailable = false;
    }
    this.speechAvailable = !!(localAvailable || cloudAvailable);
    return this.speechAvailable;
  }

  async shouldUseCloudSpeech() {
    if (process.env.OPENCLUELY_CLOUD_SPEECH === "0") return false;
    const access = await authService.getManagedAccess();
    if (!access.entitled) return false;
    const status = await cloudSpeechClient.fetchStatus({ force: true });
    return !!status.available;
  }

  buildCloudSpeechPrompt() {
    try {
      const { promptLoader } = require("./prompt-loader");
      const skillPrompt = promptLoader.getSkillPrompt(this.activeSkill, this.codingLanguage) || "";
      const context = providerManager.getCandidateContext?.() || {};
      const extras = [
        context.candidateContext ? `CANDIDATE CONTEXT:\n${context.candidateContext}` : "",
        context.resume ? `RESUME:\n${context.resume}` : "",
        context.jobDescription ? `JOB DESCRIPTION:\n${context.jobDescription}` : "",
      ].filter(Boolean);
      return [skillPrompt, ...extras].filter(Boolean).join("\n\n");
    } catch (err) {
      logger.warn("Could not build cloud speech prompt", { error: err.message });
      return "";
    }
  }

  async startSpeechCapture() {
    const useCloud = await this.shouldUseCloudSpeech();
    this._systemAudioCaptureArmed = true;
    this._audioChunkDiagnostic = { startedAt: Date.now(), chunks: 0, bytes: 0, peakRms: 0 };

    if (useCloud) {
      try {
        this._usingCloudSpeech = true;
        this._cloudSpeechAutoRespond = process.env.OPENCLUELY_CLOUD_SPEECH_AUTO_LLM !== "0";
        const history = sessionManager.getConversationHistory(15).map((entry) => ({
          role: entry.role === "model" || entry.role === "assistant" ? "assistant" : "user",
          content: entry.content,
        }));
        const status = await cloudSpeechClient.startSession({
          prompt: this.buildCloudSpeechPrompt(),
          history,
          skill: this.activeSkill,
          autoRespond: this._cloudSpeechAutoRespond,
        });
        logger.info("Cloud speech session started", {
          sessionId: status.sessionId,
          skill: this.activeSkill,
          autoRespond: this._cloudSpeechAutoRespond,
        });
        if (!status.isRecording) this._systemAudioCaptureArmed = false;
        return { ...status, mode: "cloud", autoRespond: this._cloudSpeechAutoRespond };
      } catch (err) {
        this._usingCloudSpeech = false;
        this._cloudSpeechAutoRespond = false;
        logger.warn("Cloud speech unavailable, falling back to local speech", {
          error: err.message,
          code: err.code,
        });
        windowManager.broadcastToAllWindows("speech-error", {
          error: `Cloud speech unavailable (${err.code || "FALLBACK"}): ${err.message}. Using local speech.`,
          available: true,
          mode: "local-fallback",
        });
      }
    }

    this._usingCloudSpeech = false;
    this._cloudSpeechAutoRespond = false;
    speechService.startRecording();
    const status = speechService.getStatus();
    if (!status.isRecording) this._systemAudioCaptureArmed = false;
    return { ...status, mode: "local" };
  }

  async stopSpeechCapture() {
    this._systemAudioCaptureArmed = false;
    windowManager.handleRecordingStopped();
    if (this._usingCloudSpeech || cloudSpeechClient.getStatus().isRecording) {
      this._usingCloudSpeech = false;
      this._cloudSpeechAutoRespond = false;
      return { ...(await cloudSpeechClient.stopSession()), mode: "cloud" };
    }
    this._cloudSpeechAutoRespond = false;
    speechService.stopRecording();
    return { ...speechService.getStatus(), mode: "local" };
  }

  handleCloudLlmStart(msg = {}) {
    this._responseSeq = (this._responseSeq || 0) + 1;
    this._cloudLlmMessageId = `cloud-${Date.now()}-${this._responseSeq}`;
    const messageId = this._cloudLlmMessageId;
    if (msg.text) {
      sessionManager.addUserInput(msg.text, "cloud_speech");
    }
    if (this.remoteService) {
      this.remoteService.onLLMResponseStart(messageId, this.activeSkill);
    }
    windowManager.broadcastToAllWindows("transcription-llm-response-start", {
      messageId,
      skill: this.activeSkill,
      mode: "managed-cloud-speech",
    });
    windowManager.showLLMLoading();
  }

  handleCloudLlmDelta(delta) {
    const messageId = this._cloudLlmMessageId;
    if (!messageId || !delta) return;
    if (this.remoteService) this.remoteService.onLLMResponseChunk(messageId, delta);
    windowManager.broadcastToAllWindows("transcription-llm-response-chunk", {
      messageId,
      delta,
      mode: "managed-cloud-speech",
    });
  }

  handleCloudLlmDone(msg = {}) {
    const messageId = this._cloudLlmMessageId;
    const response = String(msg.response || "");
    const metadata = {
      ...(msg.metadata || {}),
      messageId,
      skill: this.activeSkill,
      mode: "managed-cloud-speech",
    };
    if (this.remoteService && messageId) {
      this.remoteService.onLLMResponseDone(messageId, response, metadata);
    }
    sessionManager.addModelResponse(response, {
      skill: this.activeSkill,
      mode: "managed-cloud-speech",
    });
    this.broadcastTranscriptionLLMResponse({ response, metadata });
    windowManager.showLLMResponse(response, metadata);
    this._cloudLlmMessageId = null;
  }

  handleCloudLlmError(msg = {}) {
    const message = msg.message || "Cloud speech AI failed";
    logger.error("Cloud speech LLM failed", { error: message, code: msg.error });
    windowManager.hideLLMResponse();
    this.broadcastLLMError(message, { mode: "managed-cloud-speech" });
    this._cloudLlmMessageId = null;
  }

  setupIPCHandlers() {
  ipcMain.handle("take-screenshot", () => this.triggerScreenshotOCR());
  ipcMain.handle("list-displays", () => captureService.listDisplays());
  ipcMain.handle("capture-area", (event, options) => captureService.captureAndProcess(options));
    
    // Provide reliable clipboard write via main process
    ipcMain.handle("copy-to-clipboard", (event, text) => {
      try {
        const { clipboard } = require("electron");
        clipboard.writeText(String(text ?? ""));
        return true;
      } catch (e) {
        logger.error("Failed to write to clipboard", { error: e.message });
        return false;
      }
    });
    
    ipcMain.handle("get-speech-availability", async () => {
      return this.refreshSpeechAvailability();
    });

    ipcMain.handle("start-speech-recognition", async (event) => {
      const sourceWindow = this.getApplicationWindowType(event.sender);
      if (!this.isTrustedAppContents(event.sender) || !["main", "chat"].includes(sourceWindow)) {
        logger.warn("Rejected speech toggle from untrusted window", {
          senderId: event.sender && event.sender.id,
          sourceWindow
        });
        throw new Error("Speech capture can only be started from the app audio toggle.");
      }
      logger.info("System audio capture armed by app toggle", {
        sourceWindow,
        senderId: event.sender.id
      });
      return this.startSpeechCapture();
    });

    ipcMain.handle("stop-speech-recognition", async (event) => {
      const sourceWindow = this.getApplicationWindowType(event.sender);
      if (!this.isTrustedAppContents(event.sender) || !["main", "chat"].includes(sourceWindow)) {
        logger.warn("Rejected speech stop from untrusted window", {
          senderId: event.sender && event.sender.id,
          sourceWindow
        });
        throw new Error("Speech capture can only be stopped from the app audio toggle.");
      }
      return this.stopSpeechCapture();
    });

    ipcMain.handle("flush-speech-for-submit", async (event) => {
      if (this.getApplicationWindowType(event.sender) !== "chat"
        || !this.isTrustedAppContents(event.sender)) {
        logger.warn("Rejected speech flush from an unexpected renderer", {
          senderId: event.sender && event.sender.id,
          sourceWindow: this.getApplicationWindowType(event.sender)
        });
        throw new Error("Only the chat window can finalize captured speech for submission.");
      }
      const usingCloud = this._usingCloudSpeech || cloudSpeechClient.getStatus().isRecording;
      logger.info("Finalizing buffered speech at chat submission boundary", {
        captureActive: usingCloud ? cloudSpeechClient.getStatus().isRecording : speechService.getStatus().isRecording,
        provider: usingCloud ? "cloud-azure" : speechService.getStatus().provider,
        autoRespond: !!this._cloudSpeechAutoRespond,
      });
      // Cloud auto-LLM already answered finals on the server — do not hand
      // the same speech text back to Submit or we double-call managed AI.
      if (usingCloud && this._cloudSpeechAutoRespond) {
        this._pendingSpeechTranscripts = [];
        return {
          success: true,
          transcripts: [],
          throughId: 0,
          autoResponded: true,
        };
      }
      if (usingCloud) {
        await cloudSpeechClient.flushCurrentAudioForSubmit();
      } else {
        await speechService.flushCurrentAudioForSubmit();
      }
      const transcripts = this._pendingSpeechTranscripts.slice();
      return {
        success: true,
        transcripts: transcripts.map((entry) => entry.text),
        throughId: transcripts.length ? transcripts[transcripts.length - 1].id : 0
      };
    });

    ipcMain.handle("discard-pending-speech-transcripts", (event) => {
      if (this.getApplicationWindowType(event.sender) !== "chat"
        || !this.isTrustedAppContents(event.sender)) {
        logger.warn("Rejected speech transcript discard from an unexpected renderer", {
          senderId: event.sender && event.sender.id,
          sourceWindow: this.getApplicationWindowType(event.sender)
        });
        throw new Error("Only the chat window can discard pending speech transcripts.");
      }
      const discardedCount = this._pendingSpeechTranscripts.length;
      this._pendingSpeechTranscripts = [];
      logger.info("Discarded pending speech transcripts before a new chat capture", {
        discardedCount
      });
      return { success: true, discardedCount };
    });

    // Raw PCM audio captured by the renderer's Web Audio API (Windows Whisper / cloud path)
    ipcMain.on("audio-chunk", (event, data) => {
      const mainWindow = windowManager.getWindow("main");
      const captureActive = this._usingCloudSpeech
        ? cloudSpeechClient.getStatus().isRecording
        : speechService.getStatus().isRecording;
      if (this._systemAudioCaptureArmed
        && mainWindow
        && !mainWindow.isDestroyed()
        && event.sender === mainWindow.webContents
        && captureActive
        && data
        && data.buffer) {
        const chunk = Buffer.from(data.buffer);
        let sumSquares = 0;
        const sampleCount = Math.floor(chunk.length / 2);
        for (let offset = 0; offset + 1 < chunk.length; offset += 2) {
          const sample = chunk.readInt16LE(offset) / 32768;
          sumSquares += sample * sample;
        }
        const rms = sampleCount ? Math.sqrt(sumSquares / sampleCount) : 0;
        const diagnostic = this._audioChunkDiagnostic;
        diagnostic.chunks++;
        diagnostic.bytes += chunk.length;
        diagnostic.peakRms = Math.max(diagnostic.peakRms, rms);
        const now = Date.now();
        if (now - diagnostic.startedAt >= 5000) {
          logger.info("System audio PCM received by main process", {
            chunks: diagnostic.chunks,
            bytes: diagnostic.bytes,
            peakRms: Number(diagnostic.peakRms.toFixed(5)),
            latestRms: Number(rms.toFixed(5)),
            mode: this._usingCloudSpeech ? "cloud" : "local",
            source: process.platform === "win32"
              ? "Windows system loopback; no microphone device requested"
              : "Platform microphone capture"
          });
          diagnostic.startedAt = now;
          diagnostic.chunks = 0;
          diagnostic.bytes = 0;
          diagnostic.peakRms = 0;
        }
        if (this._usingCloudSpeech) {
          cloudSpeechClient.handleAudioChunkFromRenderer(chunk);
        } else {
          speechService.handleAudioChunkFromRenderer(chunk);
        }
      }
    });

    ipcMain.on("audio-capture-error", (event, message) => {
      const mainWindow = windowManager.getWindow("main");
      if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
        logger.warn("Ignored audio capture error from an unexpected renderer", {
          senderId: event.sender && event.sender.id
        });
        return;
      }
      this._systemAudioCaptureArmed = false;
      logger.error("Renderer system audio capture failed", { error: String(message || "unknown error") });
      windowManager.broadcastToAllWindows("speech-error", {
        error: `Audio capture failed: ${String(message || 'unknown error')}`
      });
    });

    ipcMain.on("system-audio-capture-ready", (event, details = {}) => {
      const mainWindow = windowManager.getWindow("main");
      const captureActive = this._usingCloudSpeech
        ? cloudSpeechClient.getStatus().isRecording
        : speechService.getStatus().isRecording;
      if (!this._systemAudioCaptureArmed || !mainWindow || mainWindow.isDestroyed()
        || event.sender !== mainWindow.webContents || !captureActive) {
        logger.warn("Ignored system audio ready event from an unexpected renderer", {
          senderId: event.sender && event.sender.id
        });
        return;
      }
      logger.info("Renderer system audio stream initialized", {
        ...details,
        mode: this._usingCloudSpeech ? "cloud" : "local",
      });
      if (this._usingCloudSpeech) {
        cloudSpeechClient.markSystemAudioCaptureReady();
      } else {
        speechService.markSystemAudioCaptureReady();
      }
    });

    ipcMain.on("chat-window-ready", () => {
      // Send a test message to confirm communication
      setTimeout(() => {
        windowManager.broadcastToAllWindows("transcription-received", {
          text: "Test message from main process - chat window communication is working!",
        });
      }, 1000);
    });

    ipcMain.on("main-window-ready", async () => {
      // Re-check availability whenever the main overlay finishes loading;
      // this covers first-run where the window was hidden during onboarding.
      const available = await this.refreshSpeechAvailability();
      const { BrowserWindow } = require("electron");
      BrowserWindow.getAllWindows().forEach((win) => {
        if (!win.isDestroyed()) {
          win.webContents.send("speech-availability", { available });
        }
      });
    });

    ipcMain.on("test-chat-window", () => {
      windowManager.broadcastToAllWindows("transcription-received", {
        text: "🧪 IMMEDIATE TEST: Chat window IPC communication test successful!",
      });
    });

    ipcMain.handle("show-all-windows", () => {
      windowManager.showAllWindows();
      return windowManager.getWindowStats();
    });

    ipcMain.handle("hide-all-windows", () => {
      windowManager.hideAllWindows();
      return windowManager.getWindowStats();
    });

    ipcMain.handle("enable-window-interaction", () => {
      windowManager.setInteractive(true);
      return windowManager.getWindowStats();
    });

    ipcMain.handle("disable-window-interaction", () => {
      windowManager.setInteractive(false);
      return windowManager.getWindowStats();
    });

    ipcMain.handle("switch-to-chat", () => {
      windowManager.switchToWindow("chat");
      return windowManager.getWindowStats();
    });

    ipcMain.handle("switch-to-skills", () => {
      windowManager.switchToWindow("skills");
      return windowManager.getWindowStats();
    });

    ipcMain.handle("resize-window", (event, { width, height }) => {
      const mainWindow = windowManager.getWindow("main");
      if (mainWindow) {
        // Enforce horizontal constraints: min ~one icon, max original width
        const minW = 60;
        const maxW = windowManager.windowConfigs?.main?.width || 520;
        const clampedWidth = Math.max(minW, Math.min(maxW, Math.round(width || minW)));
        try {
          // Match content size to the DOM so no extra transparent area remains
          mainWindow.setContentSize(Math.max(1, clampedWidth), Math.max(1, Math.round(height)));
        } catch (e) {
          // Fallback in case setContentSize isn’t available on some platform
          mainWindow.setSize(Math.max(1, clampedWidth), Math.max(1, Math.round(height)));
        }
        logger.debug("Main window resized (content)", { width: clampedWidth, height });
      }
      return { success: true };
    });

    ipcMain.handle("move-window", (event, { deltaX, deltaY }) => {
      const mainWindow = windowManager.getWindow("main");
      if (mainWindow) {
        const [currentX, currentY] = mainWindow.getPosition();
        const newX = currentX + deltaX;
        const newY = currentY + deltaY;
        mainWindow.setPosition(newX, newY);
        logger.debug("Main window moved", {
          deltaX,
          deltaY,
          from: { x: currentX, y: currentY },
          to: { x: newX, y: newY },
        });
      }
      return { success: true };
    });

    ipcMain.handle("get-session-history", () => {
      return sessionManager.getOptimizedHistory();
    });

    ipcMain.handle("clear-session-memory", () => {
      sessionManager.clear();
      this._pendingSpeechTranscripts = [];
      windowManager.broadcastToAllWindows("session-cleared");
      return { success: true };
    });

    ipcMain.handle("clear-personal-data", () => this.clearPersonalData());

    ipcMain.handle("force-always-on-top", () => {
      windowManager.forceAlwaysOnTopForAllWindows();
      return { success: true };
    });

    ipcMain.handle("test-always-on-top", () => {
      const results = windowManager.testAlwaysOnTopForAllWindows();
      return { success: true, results };
    });

    ipcMain.handle("send-chat-message", async (event, submission) => {
      if (this.getApplicationWindowType(event.sender) !== "chat"
        || !this.isTrustedAppContents(event.sender)) {
        logger.warn("Rejected chat submission from an unexpected renderer", {
          senderId: event.sender && event.sender.id,
          sourceWindow: this.getApplicationWindowType(event.sender)
        });
        throw new Error("Only the app's Submit action can send a message to the LLM.");
      }
      const text = typeof submission === "string" ? submission : submission && submission.text;
      const typedText = typeof submission?.typedText === "string" ? submission.typedText.trim() : "";
      const speechTranscript = typeof submission?.speechTranscript === "string" ? submission.speechTranscript.trim() : "";
      const transcriptThroughId = Number(submission && submission.transcriptThroughId) || 0;
      const transcriptionProcessingMs = Number.isFinite(Number(submission && submission.transcriptionProcessingMs))
        ? Number(submission.transcriptionProcessingMs) : null;
      const requestId = typeof (submission && submission.requestId) === "string"
        && /^[\w-]{16,80}$/.test(submission.requestId) ? submission.requestId : randomUUID();
      const captureSessionId = typeof (submission && submission.captureSessionId) === "string"
        ? submission.captureSessionId : null;
      const submittedText = String(text || "").trim();
      if (!submittedText) return { success: false, reason: "empty submission" };
      this.performanceTracker.ensure(requestId, {
        speechProvider: speechService.getStatus().provider || "unknown",
        llmProvider: providerManager.getStatus().preferredProvider,
        captureSessionId
      });
      if (!this.performanceTracker.claimSubmission(requestId)) {
        this.performanceTracker.record(requestId, "duplicate_llm_submission_ignored");
        return { success: false, reason: "duplicate submission", requestId };
      }
      if (transcriptThroughId > 0) {
        this._pendingSpeechTranscripts = this._pendingSpeechTranscripts.filter(
          (entry) => entry.id > transcriptThroughId
        );
      }
      this.performanceTracker.transition(requestId, "submitting_to_llm");
      logger.info("Chat question submitted", { requestId, textLength: submittedText.length });

      // Typed messages need the full skill pipeline (with history context),
      // NOT the voice "intelligent filter" pipeline. Voice keeps its filter
      // behaviour; typed chat goes through processWithLLM so it gets real
      // answers using the active skill prompt and recent conversation history.
      (async () => {
        try {
          const sessionHistory = sessionManager.getConversationHistory(15);
          await this.processWithLLM(submittedText, sessionHistory, {
            requestId,
            captureSessionId,
            transcriptionProcessingMs,
            typedText,
            speechTranscript
          });
        } catch (error) {
          logger.error("Failed to process chat message with LLM", {
            error: error.message,
            requestId,
            textLength: submittedText.length
          });
        }
      })();

      return { success: true };
    });

    ipcMain.handle("get-skill-prompt", (event, skillName) => {
      try {
        const { promptLoader } = require('./prompt-loader');
        const skillPrompt = promptLoader.getSkillPrompt(skillName);
        return skillPrompt;
      } catch (error) {
        logger.error('Failed to get skill prompt', { skillName, error: error.message });
        return null;
      }
    });

    ipcMain.handle("set-gemini-api-key", (event, apiKey) => {
      llmService.updateApiKey(apiKey);
      return { success: llmService.isInitialized, ...llmService.getStats() };
    });

    ipcMain.handle("get-gemini-status", () => {
      const status = providerManager.getStatus();
      return {
        ...llmService.getStats(),
        hasApiKey: status.configured.geminiPaid || status.configured.geminiFree,
        model: llmService.model || config.get('llm.gemini.model')
      };
    });

    // Window binding IPC handlers
    ipcMain.handle("set-window-binding", (event, enabled) => {
      return windowManager.setWindowBinding(enabled);
    });

    ipcMain.handle("toggle-window-binding", () => {
      return windowManager.toggleWindowBinding();
    });

    ipcMain.handle("get-window-binding-status", () => {
      return windowManager.getWindowBindingStatus();
    });

    ipcMain.handle("get-window-stats", () => {
      return windowManager.getWindowStats();
    });

    ipcMain.handle("set-window-gap", (event, gap) => {
      return windowManager.setWindowGap(gap);
    });

    ipcMain.handle("move-bound-windows", (event, { deltaX, deltaY }) => {
      windowManager.moveBoundWindows(deltaX, deltaY);
      return windowManager.getWindowBindingStatus();
    });

    ipcMain.handle("save-provider-credentials", (_event, entries) => {
      const safeEntries = {};
      for (const name of ['openai', 'geminiPaid', 'geminiFree']) {
        if (Object.prototype.hasOwnProperty.call(entries || {}, name)) {
          const value = entries[name];
          if (value === null || (typeof value === 'string' && value.trim())) safeEntries[name] = value;
        }
      }
      const removedEnv = {};
      if (safeEntries.openai === null) removedEnv.OPENAI_API_KEY = '';
      if (safeEntries.geminiPaid === null) {
        removedEnv.GEMINI_PAID_API_KEY = '';
        removedEnv.GEMINI_API_KEY = '';
      }
      if (safeEntries.geminiFree === null) removedEnv.GEMINI_FREE_API_KEY = '';
      const saved = credentialStore.save(safeEntries);
      if (Object.keys(removedEnv).length) this.persistEnvUpdates(removedEnv);
      return { success: true, saved, status: providerManager.getStatus() };
    });
    // Settings handlers
    ipcMain.handle("show-settings", () => {
      windowManager.showSettings();

      // Send current settings to the settings window
      const settingsWindow = windowManager.getWindow("settings");
      if (settingsWindow) {
        const currentSettings = this.getSettings();
        setTimeout(() => {
          settingsWindow.webContents.send("load-settings", currentSettings);
        }, 100);
      }

      return { success: true };
    });

    ipcMain.handle("get-settings", () => {
      return this.getSettings();
    });

    ipcMain.handle("parse-context-file", async (_event, payload = {}) => {
      try {
        const name = String(payload.name || "file");
        const lower = name.toLowerCase();
        const raw = payload.data;
        if (!raw) {
          return { ok: false, error: "No file data received." };
        }
        const buffer = Buffer.isBuffer(raw)
          ? raw
          : Buffer.from(raw instanceof ArrayBuffer ? raw : new Uint8Array(raw));

        const MAX_CHARS = 50000;
        let text = "";

        if (lower.endsWith(".pdf") || payload.mimeType === "application/pdf") {
          const pdfParse = require("pdf-parse");
          const parsed = await pdfParse(buffer);
          text = String(parsed?.text || "").replace(/\s+\n/g, "\n").trim();
          if (!text) {
            return {
              ok: false,
              error: "No readable text in this PDF (it may be scanned/image-only).",
            };
          }
        } else if (
          lower.endsWith(".txt")
          || lower.endsWith(".md")
          || lower.endsWith(".markdown")
          || String(payload.mimeType || "").startsWith("text/")
        ) {
          text = buffer.toString("utf8").replace(/^\uFEFF/, "").trim();
        } else {
          return {
            ok: false,
            error: "Unsupported file type. Use .txt, .md, or .pdf.",
          };
        }

        if (!text) {
          return { ok: false, error: "File is empty." };
        }

        let truncated = false;
        if (text.length > MAX_CHARS) {
          text = text.slice(0, MAX_CHARS);
          truncated = true;
        }

        return { ok: true, text, truncated, name };
      } catch (error) {
        logger.error("Failed to parse context file", { error: error.message });
        return { ok: false, error: error.message || "Could not read file." };
      }
    });

    ipcMain.handle("auth-get-status", async () => {
      try {
        return await authService.getStatus();
      } catch (error) {
        return {
          loggedIn: false,
          apiBaseUrl: authService.getApiBaseUrlValue(),
          loginUrl: authService.getLoginUrl(),
          user: null,
          error: error.message,
        };
      }
    });

    ipcMain.handle("auth-login", async () => {
      if (this._authLoginInFlight) {
        return {
          success: false,
          error: "Login already in progress. Finish sign-in in the browser tab that just opened, or wait a moment.",
        };
      }

      this._authLoginInFlight = true;
      try {
        const ping = await authService.pingApi();
        if (!ping.ok) {
          return {
            success: false,
            error: `API not reachable at ${authService.getApiBaseUrlValue()} (${ping.error || ping.status}). Start the server with: cd server && npm run dev`,
          };
        }

        const { shell } = require("electron");
        const state = authService.createLoginState();
        const loginUrl = authService.getLoginUrl(state);
        logger.info("Starting desktop login poll", { loginUrl: loginUrl.split("?")[0], state });
        this.broadcastAuthChanged({
          success: false,
          pending: true,
          user: null,
          error: "Waiting for browser sign-in… keep the new browser tab open.",
        });
        await shell.openExternal(loginUrl);

        const me = await authService.pollLogin(state, { timeoutMs: 180000, intervalMs: 1200 });
        const payload = {
          success: !!me.ok,
          user: me.ok ? me.user : null,
          error: me.ok ? null : me.message,
          loginUrl,
        };
        this.broadcastAuthChanged(payload);
        if (me.ok) {
          try {
            windowManager.showSettings();
          } catch (_) {}
        }
        authService.clearEntitlementCache();
        logger.info("Desktop login poll finished", {
          loggedIn: !!me.ok,
          email: me.user?.email || null,
          error: me.ok ? null : me.message,
        });
        return payload;
      } catch (error) {
        logger.warn("Login failed", { error: error.message });
        this.broadcastAuthChanged({ success: false, user: null, error: error.message });
        return { success: false, error: error.message };
      } finally {
        this._authLoginInFlight = false;
      }
    });

    ipcMain.handle("auth-logout", async () => {
      try {
        authService.clearSession();
        authService.clearEntitlementCache();
        const payload = { success: true, user: null };
        this.broadcastAuthChanged(payload);
        return payload;
      } catch (error) {
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("auth-get-me", async () => {
      try {
        authService.clearEntitlementCache();
        return await authService.fetchMe();
      } catch (error) {
        return { ok: false, error: "AUTH_REQUIRED", message: error.message };
      }
    });

    ipcMain.handle("auth-clear-entitlement-cache", async () => {
      authService.clearEntitlementCache();
      try {
        await cloudSpeechClient.fetchStatus({ force: true });
      } catch (_) {}
      return { ok: true };
    });

    ipcMain.handle("auth-start-checkout", async () => {
      try {
        authService.clearEntitlementCache();
        const result = await authService.startCheckout();
        if (result?.checkoutUrl) {
          const { shell } = require("electron");
          await shell.openExternal(result.checkoutUrl);
        }
        return result;
      } catch (error) {
        return { ok: false, error: "CHECKOUT_FAILED", message: error.message };
      }
    });

    // First-run onboarding status — renderer can query to know whether
    // to show the welcome banner / prompt for API-key entry.
    ipcMain.handle("get-first-run-status", () => {
      try {
        const status = this.firstRunManager.getStatus();
        const providers = providerManager.getStatus().configured;
        status.openaiConfigured = providers.openai;
        status.geminiConfigured = providers.geminiPaid;
        status.needsOnboarding = !status.sentinelExists || !status.envExists
          || !(providers.openai || providers.geminiPaid || providers.geminiFree);
        return status;
      } catch (e) {
        logger.warn("Failed to get first-run status", { error: e.message });
        return { needsOnboarding: false, error: e.message };
      }
    });

    ipcMain.handle("complete-first-run", async () => {
      try {
        this.firstRunManager.markCompleted();
        this.isFirstRun = false;
        // Reinitialize speech service with the latest persisted settings
        // so the mic button reflects the provider/command set during onboarding.
        speechService.initializeClient();
        this.speechAvailable = speechService.isAvailable
          ? speechService.isAvailable()
          : false;
        // Show the main overlay window now that onboarding is done
        // and API keys are configured.
        await windowManager.showMainWindow();
        // Broadcast speech availability so the mic button appears
        const { BrowserWindow } = require("electron");
        BrowserWindow.getAllWindows().forEach((win) => {
          if (!win.isDestroyed()) {
            win.webContents.send("speech-availability", { available: this.speechAvailable });
          }
        });
        return { success: true };
      } catch (e) {
        return { success: false, error: e.message };
      }
    });

    // Open a URL in the system browser (used by the GitHub star button
    // in onboarding).
    ipcMain.handle("open-external", async (_event, url) => {
      try {
        if (typeof url !== "string" || !/^https?:\/\//i.test(url)) {
          return { ok: false, error: "Invalid URL" };
        }
        const { shell } = require("electron");
        await shell.openExternal(url);
        return { ok: true };
      } catch (e) {
        logger.warn("Failed to open external URL", { url, error: e.message });
        return { ok: false, error: e.message };
      }
    });

    // Close the onboarding wizard window.
    ipcMain.handle("close-onboarding", () => {
      try {
        windowManager.closeOnboarding();
        return { success: true };
      } catch (e) {
        return { success: false, error: e.message };
      }
    });

    // Detect an installed Whisper CLI across common locations.
    ipcMain.handle("detect-whisper", async () => {
      try {
        const installer = this.getWhisperInstaller();
        return await installer.detect();
      } catch (e) {
        logger.warn("Whisper detection failed", { error: e.message });
        return { found: false, command: null, version: null, error: e.message };
      }
    });

    // Install Whisper. Streams progress lines back via `webContents.send`
    // so the renderer can paint them as they arrive.
    ipcMain.handle("install-whisper", async (event) => {
      try {
        const installer = this.getWhisperInstaller();
        const sender = event.sender;
        const result = await installer.install({
          onProgress: (line) => {
            try { sender.send("install-progress", line); } catch (_) { /* ignore */ }
          },
        });
        return result;
      } catch (e) {
        logger.error("Whisper install failed", { error: e.message });
        return { ok: false, command: null, message: e.message, logs: "" };
      }
    });

    // Download Whisper model. Streams progress lines back via `webContents.send`
    ipcMain.handle("download-whisper-model", async (event, modelName) => {
      try {
        const installer = this.getWhisperInstaller();
        const sender = event.sender;
        const result = await installer.downloadModel(modelName || 'tiny', {
          onProgress: (line) => {
            try { sender.send("install-progress", line); } catch (_) { /* ignore */ }
          },
        });
        return result;
      } catch (e) {
        logger.error("Whisper model download failed", { error: e.message });
        return { ok: false, message: e.message, path: null };
      }
    });

    ipcMain.handle("save-settings", (event, settings) => {
      return this.saveSettings(settings);
    });

    ipcMain.handle("update-app-icon", (event, iconKey) => {
      return this.updateAppIcon(iconKey);
    });

    ipcMain.handle("update-active-skill", (event, skill) => {
      return this.activateSkill(skill, "skill-changed");
    });

    ipcMain.handle("restart-app-for-stealth", () => {
      // Force restart the app to ensure stealth name changes take effect
      const { app } = require("electron");
      app.relaunch();
      app.exit();
    });

    ipcMain.handle("close-window", (event) => {
      const webContents = event.sender;
      const window = windowManager.windows.forEach((win, type) => {
        if (win.webContents === webContents) {
          win.hide();
          return true;
        }
      });
      return { success: true };
    });

    // LLM window specific handlers
    ipcMain.handle("expand-llm-window", (event, contentMetrics) => {
      windowManager.expandLLMWindow(contentMetrics);
      return { success: true, contentMetrics };
    });

    ipcMain.handle("resize-llm-window-for-content", (event, contentMetrics) => {
      // Use the same expansion logic for now, can be enhanced later
      windowManager.expandLLMWindow(contentMetrics);
      return { success: true, contentMetrics };
    });

    ipcMain.handle("quit-app", () => {
      logger.info("Quit app requested via IPC");
      try {
        // Force quit the application
        const { app } = require("electron");

        // Close all windows first
        windowManager.destroyAllWindows();

        // Unregister shortcuts
        globalShortcut.unregisterAll();

        // Force quit
        app.quit();

        // If the above doesn't work, force exit
        setTimeout(() => {
          process.exit(0);
        }, 2000);
      } catch (error) {
        logger.error("Error during quit:", error);
        process.exit(1);
      }
    });

    // Handle close settings
    ipcMain.on("close-settings", () => {
      const settingsWindow = windowManager.getWindow("settings");
      if (settingsWindow) {
        settingsWindow.hide();
      }
    });

    // Handle save settings (synchronous)
    ipcMain.on("save-settings", (event, settings) => {
      this.saveSettings(settings);
    });

    // Handle update skill
    ipcMain.on("update-skill", (event, skill) => {
      this.activateSkill(skill, "skill-updated");
    });

    // Handle quit app (alternative method)
    ipcMain.on("quit-app", () => {
      logger.info("Quit app requested via IPC (on method)");
      try {
        const { app } = require("electron");
        windowManager.destroyAllWindows();
        globalShortcut.unregisterAll();
        app.quit();
        setTimeout(() => process.exit(0), 1000);
      } catch (error) {
        logger.error("Error during quit (on method):", error);
        process.exit(1);
      }
    });
  }

  async toggleSpeechRecognition() {
    const isAvailable = await this.refreshSpeechAvailability();
    if (!isAvailable) {
      logger.warn("Speech recognition unavailable; toggle ignored");
      try {
        windowManager.broadcastToAllWindows("speech-status", { status: 'Speech recognition unavailable', available: false });
        windowManager.broadcastToAllWindows("speech-availability", { available: false });
      } catch (e) {}
      return;
    }
    const recording = this._usingCloudSpeech
      ? cloudSpeechClient.getStatus().isRecording
      : speechService.getStatus().isRecording;
    if (recording) {
      try {
        await this.stopSpeechCapture();
        logger.info("Speech recognition stopped via global shortcut");
      } catch (error) {
        logger.error("Error stopping speech recognition:", error);
      }
    } else {
      try {
        const status = await this.startSpeechCapture();
        if (!status.isRecording) this._systemAudioCaptureArmed = false;
        windowManager.showChatWindow();
        logger.info("Speech recognition started via global shortcut", { mode: status.mode });
      } catch (error) {
        logger.error("Error starting speech recognition:", error);
      }
    }
  }

  clearSessionMemory() {
    try {
      sessionManager.clear();
      this._pendingSpeechTranscripts = [];
      windowManager.broadcastToAllWindows("session-cleared");
      logger.info("Session memory cleared via global shortcut");
    } catch (error) {
      logger.error("Error clearing session memory:", error);
    }
  }

  handleUpArrow() {
    const isInteractive = windowManager.getWindowStats().isInteractive;

    if (isInteractive) {
      // Interactive mode: Navigate to previous skill
      this.navigateSkill(-1);
    } else {
      // Non-interactive mode: Move window up
      windowManager.moveBoundWindows(0, -20);
    }
  }

  handleDownArrow() {
    const isInteractive = windowManager.getWindowStats().isInteractive;

    if (isInteractive) {
      // Interactive mode: Navigate to next skill
      this.navigateSkill(1);
    } else {
      // Non-interactive mode: Move window down
      windowManager.moveBoundWindows(0, 20);
    }
  }

  handleLeftArrow() {
    const isInteractive = windowManager.getWindowStats().isInteractive;

    if (!isInteractive) {
      // Non-interactive mode: Move window left
      windowManager.moveBoundWindows(-20, 0);
    }
    // Interactive mode: Left arrow does nothing
  }

  handleRightArrow() {
    const isInteractive = windowManager.getWindowStats().isInteractive;

    if (!isInteractive) {
      // Non-interactive mode: Move window right
      windowManager.moveBoundWindows(20, 0);
    }
    // Interactive mode: Right arrow does nothing
  }

  navigateSkill(direction) {
    const availableSkills = [
      "dsa",
      "interview",
    ];

    const currentIndex = availableSkills.indexOf(this.activeSkill);
    if (currentIndex === -1) {
      logger.warn("Current skill not found in available skills", {
        currentSkill: this.activeSkill,
        availableSkills,
      });
      return;
    }

    // Calculate new index with wrapping
    let newIndex = currentIndex + direction;
    if (newIndex >= availableSkills.length) {
      newIndex = 0; // Wrap to beginning
    } else if (newIndex < 0) {
      newIndex = availableSkills.length - 1; // Wrap to end
    }

    const newSkill = availableSkills[newIndex];
    this.activateSkill(newSkill, "skill-updated");

    logger.info("Skill navigated via global shortcut", {
      from: availableSkills[currentIndex],
      to: newSkill,
      direction: direction > 0 ? "down" : "up",
    });

  }

  activateSkill(skill, eventName = "skill-updated") {
    const supportedSkills = ["dsa", "interview"];
    if (!supportedSkills.includes(skill)) {
      logger.warn("Unsupported skill requested", { skill, supportedSkills });
      return { success: false, error: `Unsupported skill: ${skill}` };
    }

    const previousSkill = this.activeSkill;
    this.activeSkill = skill;
    if (sessionManager.currentSkill !== skill) {
      sessionManager.setActiveSkill(skill);
    }
    if (previousSkill !== skill) {
      windowManager.broadcastToAllWindows(eventName, { skill });
      logger.info("Active skill changed", { from: previousSkill, to: skill });
    }
    return { success: true, skill };
  }

  async triggerScreenshotOCR() {
    if (!this.isReady) {
      logger.warn("Screenshot requested before application ready");
      return;
    }

    const startTime = Date.now();

    try {
      windowManager.showLLMLoading();

  const capture = await captureService.captureAndProcess();

      if (!capture.imageBuffer || !capture.imageBuffer.length) {
        windowManager.hideLLMResponse();
        this.broadcastOCRError("Failed to capture screenshot image");
        return;
      }

      // Use image directly with LLM and active skill; do not send chat messages here
      const sessionHistory = sessionManager.getOptimizedHistory();

      const skillsRequiringProgrammingLanguage = ['dsa', 'interview'];
      const needsProgrammingLanguage = skillsRequiringProgrammingLanguage.includes(this.activeSkill);

      this._responseSeq = (this._responseSeq || 0) + 1;
      const messageId = `img-${Date.now()}-${this._responseSeq}`;
      windowManager.broadcastToAllWindows("transcription-llm-response-start", {
        messageId,
        skill: this.activeSkill
      });

      const llmResult = await providerManager.processImageWithSkillStream(
        capture.imageBuffer,
        capture.mimeType || 'image/png',
        this.activeSkill,
        sessionHistory.recent,
        needsProgrammingLanguage ? this.codingLanguage : null,
        (delta) => {
          if (delta && typeof delta === 'object' && delta.reset) {
            windowManager.broadcastToAllWindows("transcription-llm-response-chunk", { messageId, reset: true });
          } else {
            windowManager.broadcastToAllWindows("transcription-llm-response-chunk", { messageId, delta });
          }
        },
        { onReset: () => windowManager.broadcastToAllWindows("transcription-llm-response-chunk", { messageId, reset: true }) }
      );
      llmResult.metadata = { ...llmResult.metadata, messageId };

      sessionManager.addModelResponse(llmResult.response, {
        skill: this.activeSkill,
        processingTime: llmResult.metadata.processingTime,
        usedFallback: llmResult.metadata.usedFallback,
        isImageAnalysis: true
      });

      this.broadcastTranscriptionLLMResponse(llmResult);

      windowManager.showLLMResponse(llmResult.response, {
        skill: this.activeSkill,
        ...llmResult.metadata,
        isImageAnalysis: true
      });
    } catch (error) {
      logger.error("Screenshot OCR process failed", {
        error: error.message,
        duration: Date.now() - startTime,
      });

      windowManager.hideLLMResponse();
      this.broadcastOCRError(error.message);
      
      sessionManager.addConversationEvent({
        role: 'system',
        content: `Screenshot OCR failed: ${error.message}`,
        action: 'ocr_error',
        metadata: {
          error: error.message
        }
      });
    }
  }

  async processWithLLM(text, sessionHistory, timing = {}) {
    const requestId = timing.requestId || randomUUID();
    this.performanceTracker.ensure(requestId, {
      speechProvider: speechService.getStatus().provider || "unknown",
      llmProvider: providerManager.getStatus().preferredProvider,
      captureSessionId: timing.captureSessionId || null
    });
    const currentWorkflowState = this.performanceTracker.getState(requestId);
    if (["idle", "listening", "transcribing"].includes(currentWorkflowState)) {
      this.performanceTracker.transition(requestId, "submitting_to_llm");
    }
    try {
      // Add user input to session memory
      sessionManager.addUserInput(text, 'llm_input');

      // Check if current skill needs programming language context
      const skillsRequiringProgrammingLanguage = ['dsa', 'interview'];
      const needsProgrammingLanguage = skillsRequiringProgrammingLanguage.includes(this.activeSkill);

      this._responseSeq = (this._responseSeq || 0) + 1;
      const messageId = `chat-${Date.now()}-${this._responseSeq}`;

      // Notify remote clients (Linux headless mode)
      if (this.remoteService) {
        this.remoteService.onLLMResponseStart(messageId, this.activeSkill);
      }

      const managedAccess = await authService.getManagedAccess().catch(() => ({ entitled: false }));
      windowManager.broadcastToAllWindows("transcription-llm-response-start", {
        messageId,
        requestId,
        skill: this.activeSkill,
        mode: managedAccess?.entitled ? "managed" : "byok",
      });
      windowManager.showLLMLoading();

      const llmInput = timing.speechTranscript
        ? [
            timing.typedText ? `TYPED INPUT:\n${timing.typedText}` : '',
            `SPEECH TRANSCRIPTION:\n${timing.speechTranscript}`
          ].filter(Boolean).join('\n\n')
        : text;
      const llmResult = await providerManager.processTextWithSkillStream(
        llmInput,
        this.activeSkill,
        sessionHistory,
        needsProgrammingLanguage ? this.codingLanguage : null,
        (delta) => {
          if (delta && typeof delta === 'object' && delta.reset) {
            windowManager.broadcastToAllWindows("transcription-llm-response-chunk", { messageId, requestId, reset: true });
          } else {
            if (this.remoteService) this.remoteService.onLLMResponseChunk(messageId, delta);
            windowManager.broadcastToAllWindows("transcription-llm-response-chunk", { messageId, requestId, delta });
          }
        },
        {
          requestId,
          hasSpeechTranscript: Boolean(timing.speechTranscript),
          onRequestStart: (provider) => {
            this.performanceTracker.recordStage(requestId, "llm_request_submitted", { llmProvider: provider, provider });
          },
          onFirstToken: (provider) => {
            this.performanceTracker.recordStage(requestId, "llm_first_token_received", { llmProvider: provider, provider });
            this.performanceTracker.transition(requestId, "receiving_response");
          },
          onReset: () => windowManager.broadcastToAllWindows("transcription-llm-response-chunk", { messageId, requestId, reset: true })
        }
      );
      llmResult.metadata.transcriptionProcessingMs = timing.transcriptionProcessingMs;
      llmResult.metadata = { ...llmResult.metadata, messageId, requestId };
      this.performanceTracker.recordStage(requestId, "llm_response_completed", {
        llmProvider: llmResult.metadata.provider,
        provider: llmResult.metadata.provider,
        durationMs: llmResult.metadata.processingTime
      });
      this.performanceTracker.transition(requestId, "completed");

      // Notify remote clients that streaming is complete
      if (this.remoteService) {
        this.remoteService.onLLMResponseDone(messageId, llmResult.response, llmResult.metadata);
      }

      logger.info("LLM processing completed, showing response", {
        responseLength: llmResult.response.length,
        skill: this.activeSkill,
        programmingLanguage: llmResult.metadata.programmingLanguage || 'not applicable',
        processingTime: llmResult.metadata.processingTime,
        requestId,
      });

      // Add LLM response to session memory
      sessionManager.addModelResponse(llmResult.response, {
        skill: this.activeSkill,
        processingTime: llmResult.metadata.processingTime,
        usedFallback: llmResult.metadata.usedFallback,
      });

      this.broadcastTranscriptionLLMResponse(llmResult);

      windowManager.showLLMResponse(llmResult.response, {
        skill: this.activeSkill,
        ...llmResult.metadata,
      });
    } catch (error) {
      this.performanceTracker.record(requestId, "llm_error", { error });
      this.performanceTracker.transition(requestId, "error");
      logger.error("LLM processing failed", {
        error: error.message,
        skill: this.activeSkill,
        requestId,
      });

      windowManager.hideLLMResponse();
      sessionManager.addConversationEvent({
        role: 'system',
        content: `LLM processing failed: ${error.message}`,
        action: 'llm_error',
        metadata: {
          error: error.message,
          skill: this.activeSkill
        }
      });

      this.broadcastLLMError(error.message, { requestId });
    }
  }

  /**
   * Buffer finalized speech until the chat window submits it. Transcription
   * updates the UI, but it never starts an LLM request on its own.
   */
  handleTranscriptionFragment(text, timing = {}, requestId = this._activeAudioRequestId) {
    const fragment = (text || "").trim();
    if (!fragment) {
      return;
    }

    const data = { text: fragment };
    // Cloud auto-LLM answers on the server; still show the transcript, but do
    // not buffer it for Submit (avoids a second managed AI call).
    if (this._usingCloudSpeech && this._cloudSpeechAutoRespond) {
      logger.info("Cloud speech transcript shown; skipped Submit buffer (autoRespond)", {
        requestId,
        textLength: fragment.length,
      });
      this.sendToVoiceResponseWindows("transcription-received", data);
      return;
    }

    // Keep unsubmitted speech out of session memory and away from the LLM.
    // Retain it in main so Submit can retrieve one consistent text snapshot,
    // even when the response target hides live transcript bubbles in chat.
    const entry = { id: ++this._speechTranscriptSequence, text: fragment, requestId, ...(timing || {}) };
    if (requestId) {
      this.performanceTracker.recordStage(requestId, "final_transcription_fragment_received", {
        textLength: fragment.length,
        durationMs: Number.isFinite(timing && timing.processingTimeMs) ? timing.processingTimeMs : undefined
      });
    }
    this._pendingSpeechTranscripts.push(entry);
    logger.info("Speech transcript buffered for explicit Submit", {
      requestId,
      transcriptId: entry.id,
      textLength: fragment.length,
      pendingTranscriptCount: this._pendingSpeechTranscripts.length
    });
    this.sendToVoiceResponseWindows("transcription-received", data);
  }

  broadcastOCRSuccess(ocrResult) {
    windowManager.broadcastToAllWindows("ocr-completed", {
      text: ocrResult.text,
      metadata: ocrResult.metadata,
    });
  }

  broadcastOCRError(errorMessage) {
    windowManager.broadcastToAllWindows("ocr-error", {
      error: errorMessage,
      timestamp: new Date().toISOString(),
    });
  }

  broadcastLLMSuccess(llmResult) {
    const broadcastData = {
      response: llmResult.response,
      metadata: llmResult.metadata,
      skill: this.activeSkill, // Add the current active skill to the top level
    };

    logger.info("Broadcasting LLM success to all windows", {
      responseLength: llmResult.response.length,
      skill: this.activeSkill,
      dataKeys: Object.keys(broadcastData),
      requestId: llmResult.metadata && llmResult.metadata.requestId,
    });

    windowManager.broadcastToAllWindows("llm-response", broadcastData);
  }

  broadcastLLMError(errorMessage, metadata = {}) {
    windowManager.broadcastToAllWindows("llm-error", {
      error: errorMessage,
      ...metadata,
      timestamp: new Date().toISOString(),
    });
    // Forward to remote clients in Linux headless mode
    if (this.remoteService) {
      this.remoteService.onLLMError(errorMessage);
    }
  }

  broadcastTranscriptionLLMResponse(llmResult) {
    const broadcastData = {
      response: llmResult.response,
      metadata: llmResult.metadata,
      messageId: llmResult.metadata && llmResult.metadata.messageId,
      requestId: llmResult.metadata && llmResult.metadata.requestId,
      skill: this.activeSkill,
      isTranscriptionResponse: true
    };

    logger.info("Broadcasting transcription LLM response to all windows", {
      responseLength: llmResult.response.length,
      skill: this.activeSkill,
      requestId: llmResult.metadata && llmResult.metadata.requestId
    });

    windowManager.broadcastToAllWindows("transcription-llm-response", broadcastData);
  }

  sendToChatWindow(channel, data) {
    const chatWindow = windowManager.getWindow("chat");
    if (!chatWindow || chatWindow.isDestroyed()) {
      logger.warn("Chat window unavailable for speech event", { channel });
      return;
    }
    chatWindow.webContents.send(channel, data);
  }

  getVoiceResponseTarget() {
    const configured = String(process.env.WHISPER_RESPONSE_TARGET || 'both').trim().toLowerCase();
    return ['chat', 'overlay', 'both'].includes(configured) ? configured : 'both';
  }

  shouldShowVoiceOverlay() {
    return ['overlay', 'both'].includes(this.getVoiceResponseTarget());
  }

  sendToVoiceResponseWindows(channel, data) {
    const target = this.getVoiceResponseTarget();

    // In Linux headless mode there are no Electron windows; relay through
    // the remote service only.
    if (this.remoteService) {
      // Transcription text is relayed as a transcript event so the remote
      // client can display it in the chat.
      if (channel === 'transcription-received' && data && data.text) {
        this.remoteService.broadcast({ type: 'transcript', text: data.text });
      } else if (channel === 'transcription-llm-response-start') {
        this.remoteService.onLLMResponseStart(data.messageId, data.skill);
      } else if (channel === 'transcription-llm-response-chunk') {
        this.remoteService.onLLMResponseChunk(data.messageId, data.delta);
      } else if (channel === 'transcription-llm-response') {
        this.remoteService.onLLMResponseDone(
          data.messageId,
          data.response,
          data.metadata
        );
      }
      return; // No windows to send to on Linux
    }

    const chatWindow = windowManager.getWindow("chat");
    const responseWindow = windowManager.getWindow("llmResponse");

    if (chatWindow && responseWindow === chatWindow) {
      if (!chatWindow.isDestroyed()) {
        chatWindow.webContents.send(channel, data);
      }
      return;
    }

    if (target === 'chat' || target === 'both') {
      this.sendToChatWindow(channel, data);
    }
    if (target === 'overlay' || target === 'both') {
      if (responseWindow && !responseWindow.isDestroyed()) {
        responseWindow.webContents.send(channel, data);
      }
    }
  }

  sendTranscriptionLLMResponseToVoiceTargets(llmResult) {
    const data = {
      response: llmResult.response,
      metadata: llmResult.metadata,
      messageId: llmResult.metadata && llmResult.metadata.messageId,
      skill: this.activeSkill,
      isTranscriptionResponse: true
    };
    this.sendToVoiceResponseWindows("transcription-llm-response", data);
  }

  onWindowAllClosed() {
    if (process.platform !== "darwin") {
      app.quit();
    }
  }

  onActivate() {
    if (!this.isReady && !this.starting) {
      this.onAppReady();
    } else if (this.isReady) {
      // When app is activated, ensure windows appear on current desktop
      const mainWindow = windowManager.getWindow("main");
      if (mainWindow && mainWindow.isVisible()) {
        windowManager.showOnCurrentDesktop(mainWindow);
      }

      // Also handle other visible windows
      windowManager.windows.forEach((window, type) => {
        if (window.isVisible()) {
          windowManager.showOnCurrentDesktop(window);
        }
      });

      logger.debug("App activated - ensured windows appear on current desktop");
    }
  }

  onWillQuit() {
    globalShortcut.unregisterAll();
    speechService.shutdown();
    windowManager.destroyAllWindows();

    const sessionStats = sessionManager.getMemoryUsage();
    logger.info("Application shutting down", {
      sessionEvents: sessionStats.eventCount,
      sessionSize: sessionStats.approximateSize,
    });
  }

  getWhisperInstaller() {
    if (!this._whisperInstaller) {
      const WhisperInstaller = require("./src/core/whisper-installer");
      const { app } = require("electron");
      this._whisperInstaller = new WhisperInstaller({
        cwd: process.cwd(),
        dataDir: app.getPath("userData"),
        platform: process.platform,
      });
    }
    return this._whisperInstaller;
  }

  getSettings() {
    // Surface every value the settings UI can edit, reading the live source
    // of truth (process.env) so the UI shows exactly what the running app is
    // using. Empty strings are returned rather than skipped so the UI can
    // distinguish "unset" from "stale value from a previous load".
    return {
      codingLanguage: this.codingLanguage || "cpp",
      activeSkill: this.activeSkill || "dsa",
      appIcon: this.appIcon || "terminal",
      selectedIcon: this.appIcon || "terminal",
      windowGap: windowManager.windowGap,

      speechProvider: speechService.provider || "whisper",
      azureKey: process.env.AZURE_SPEECH_KEY || "",
      azureRegion: process.env.AZURE_SPEECH_REGION || "",
      whisperCommand: process.env.WHISPER_COMMAND || "",
      whisperModel: process.env.WHISPER_MODEL || "tiny",
      whisperLanguage: process.env.WHISPER_LANGUAGE || "en",
      whisperDevice: process.env.WHISPER_DEVICE || "auto",
      whisperCaptureMode: process.env.WHISPER_CAPTURE_MODE ||
        (process.env.WHISPER_MANUAL_CAPTURE === "true" ? "manual" : "vad"),
      whisperResponseTarget: process.env.WHISPER_RESPONSE_TARGET || "both",
      whisperSegmentMs: process.env.WHISPER_SEGMENT_MS || "2000",
      geminiKey: "",
      openaiModel: providerManager.openai.model,
      providerStatus: providerManager.getStatus(),
      openaiConfigured: providerManager.getStatus().configured.openai,
      geminiPaidConfigured: providerManager.getStatus().configured.geminiPaid,
      geminiFreeConfigured: providerManager.getStatus().configured.geminiFree,
      personalDetails: process.env.PERSONAL_DETAILS || "",
      candidateResume: process.env.CANDIDATE_RESUME || "",
      jobDescription: process.env.JOB_DESCRIPTION || "",

      azureConfigured: !!process.env.AZURE_SPEECH_KEY && !!process.env.AZURE_SPEECH_REGION,
      speechAvailable: this.speechAvailable
    };
  }

  saveSettings(settings) {
    try {
      for (const name of ['codingLanguage', 'activeSkill', ...Object.keys(SETTING_SELECT_OPTIONS)]) {
        if (settings[name] !== undefined && !isValidSettingSelection(name, settings[name])) {
          return { success: false, error: `Unsupported ${name} selection.` };
        }
      }
      // ── In-memory updates + window broadcasts ──
      if (settings.codingLanguage) {
        this.codingLanguage = normalizeCodingLanguage(settings.codingLanguage);
        windowManager.broadcastToAllWindows("coding-language-changed", {
          language: this.codingLanguage,
        });
      }
      if (settings.activeSkill) {
        this.activateSkill(settings.activeSkill, "skill-updated");
      }
      if (settings.appIcon) {
        this.appIcon = settings.appIcon;
      }
      if (settings.selectedIcon) {
        this.appIcon = settings.selectedIcon;
        this.updateAppIcon(settings.selectedIcon);
      }
      if (settings.windowGap !== undefined) {
        const gap = Number(settings.windowGap);
        if (Number.isFinite(gap)) windowManager.setWindowGap(gap);
      }

      // ── Persist provider / API-key fields back to .env ──
      // The settings UI is now the source of truth for these values.
      // Writing to .env ensures they survive app restarts and are picked
      // up the next time the app boots.
      const envUpdates = {};
      if (settings.codingLanguage !== undefined) envUpdates.CODING_LANGUAGE = this.codingLanguage;
      if (settings.activeSkill !== undefined) envUpdates.ACTIVE_SKILL = this.activeSkill;
      if (settings.speechProvider === "azure" || settings.speechProvider === "whisper") {
        envUpdates.SPEECH_PROVIDER = settings.speechProvider;
      }
      if (settings.azureKey !== undefined) {
        envUpdates.AZURE_SPEECH_KEY = settings.azureKey;
      }
      if (settings.azureRegion !== undefined) {
        envUpdates.AZURE_SPEECH_REGION = settings.azureRegion;
      }
      if (settings.whisperCommand !== undefined) {
        envUpdates.WHISPER_COMMAND = settings.whisperCommand;
      }
      if (settings.whisperModel !== undefined) {
        envUpdates.WHISPER_MODEL = settings.whisperModel;
      }
      if (settings.whisperLanguage !== undefined) {
        envUpdates.WHISPER_LANGUAGE = settings.whisperLanguage;
      }
      if (["auto", "cpu", "cuda"].includes(settings.whisperDevice)) {
        envUpdates.WHISPER_DEVICE = settings.whisperDevice;
      }
      if (["manual", "vad"].includes(settings.whisperCaptureMode)) {
        envUpdates.WHISPER_CAPTURE_MODE = settings.whisperCaptureMode;
      }
      if (["chat", "overlay", "both"].includes(settings.whisperResponseTarget)) {
        envUpdates.WHISPER_RESPONSE_TARGET = settings.whisperResponseTarget;
      }
      if (settings.whisperSegmentMs !== undefined) {
        envUpdates.WHISPER_SEGMENT_MS = String(settings.whisperSegmentMs);
      }
      if (settings.geminiKey !== undefined) {
        envUpdates.GEMINI_API_KEY = settings.geminiKey;
      }
      if (settings.openaiModel !== undefined) {
        const model = String(settings.openaiModel || '').trim();
        if (model) {
          envUpdates.OPENAI_MODEL = model;
          providerManager.openai.model = model;
        }
      }

      // Capture the previous whisper command BEFORE persisting — persistEnvUpdates
      // mutates process.env in place, so comparing afterwards would always read
      // equal and skip the speech re-init below (the exact stale-mic-after-install
      // bug the re-init guards against).
      const prevWhisperCommand = process.env.WHISPER_COMMAND || '';

      const persistedKeys = this.persistEnvUpdates(envUpdates);

      // Personal context is intentionally kept only in memory for this app run.
      if (settings.personalDetails !== undefined) {
        process.env.PERSONAL_DETAILS = String(settings.personalDetails || '');
      }
      if (settings.candidateResume !== undefined) {
        process.env.CANDIDATE_RESUME = String(settings.candidateResume || '');
      }
      if (settings.jobDescription !== undefined) {
        process.env.JOB_DESCRIPTION = String(settings.jobDescription || '');
      }

      // If the Gemini key was just saved, reinitialize the LLM service
      // so the new client picks up the key. It may have been created
      // before a key was set.
      if (settings.geminiKey !== undefined && envUpdates.GEMINI_API_KEY !== undefined) {
        try {
          llmService.initializeClient();
          logger.info("LLM service reinitialized after Gemini key update");
        } catch (e) {
          logger.warn("Failed to reinitialize LLM service after Gemini key update", {
            error: e.message
          });
        }
      }

      // Reinitialize speech service when provider OR whisper command
      // changes. Without the second check, the install flow (which
      // writes a new whisperCommand after install but keeps the same
      // provider) would leave the speech service pointing at a stale
      // (or non-existent) binary, and the main overlay's mic button
      // would stay hidden / non-functional.
      const providerChanged = settings.speechProvider && speechService.provider !== settings.speechProvider;
      const whisperCommandChanged = settings.whisperCommand !== undefined &&
        prevWhisperCommand !== String(settings.whisperCommand || '');
      const whisperSettingChanged = [
        "whisperCommand",
        "whisperModel",
        "whisperLanguage",
        "whisperCaptureMode",
        "whisperDevice",
        "whisperSegmentMs",
        "whisperResponseTarget"
      ].some((key) => settings[key] !== undefined);
      if (providerChanged || whisperCommandChanged || whisperSettingChanged) {
        try {
          speechService.initializeClient();
          this.speechAvailable = speechService.isAvailable
            ? speechService.isAvailable()
            : false;
          // Broadcast so any open window (settings, overlay, chat)
          // can react immediately — especially the main overlay's
          // mic button, which queries availability on load.
          const { BrowserWindow } = require("electron");
          BrowserWindow.getAllWindows().forEach((win) => {
            if (!win.isDestroyed()) {
              win.webContents.send("speech-availability", { available: this.speechAvailable });
            }
          });
          logger.info('Speech service reinitialized after settings change', {
            providerChanged,
            whisperCommandChanged,
            speechAvailable: this.speechAvailable,
          });
        } catch (e) {
          logger.warn("Failed to reinitialize speech service after settings change", {
            error: e.message
          });
        }
      }

      logger.info("Settings saved successfully", { fields: Object.keys(settings), persistedEnvKeys: persistedKeys });
      return { success: true, persistedEnvKeys: persistedKeys };
    } catch (error) {
      logger.error("Failed to save settings", { error: error.message });
      return { success: false, error: error.message };
    }
  }

  persistSettings(settings) {
    // You can extend this to save to a file or database
    // For now, we'll just keep them in memory
    logger.debug("Settings persisted", settings);
  }

  clearSavedPersonalContext() {
    const keys = ["PERSONAL_DETAILS", "CANDIDATE_RESUME", "JOB_DESCRIPTION"];
    const savedValues = fs.existsSync(ENV_PATH)
      ? require("dotenv").parse(fs.readFileSync(ENV_PATH, "utf8"))
      : {};
    const hasSavedContext = keys.some((key) => savedValues[key]);

    if (hasSavedContext) {
      const persistedKeys = this.persistEnvUpdates({
        PERSONAL_DETAILS: "",
        CANDIDATE_RESUME: "",
        JOB_DESCRIPTION: ""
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

  clearPersonalData() {
    this.clearSavedPersonalContext();
    sessionManager.clear();
    this._pendingSpeechTranscripts = [];
    windowManager.broadcastToAllWindows("session-cleared");
    logger.info("Personal context and session memory cleared");
    return { success: true };
  }

  /**
   * Write key=value pairs to the project's .env file. Existing keys are
   * replaced in-place; new keys are appended. Comments and unrelated lines
   * are preserved. Uses an atomic write (temp file + rename) so a crash
   * mid-write cannot corrupt .env.
   *
   * @param {Object<string, string>} updates - keys to upsert
   * @returns {string[]} keys that were actually persisted
   */
  persistEnvUpdates(updates) {
    if (!updates || typeof updates !== "object") return [];
    const keys = Object.keys(updates);
    if (keys.length === 0) return [];

    const fs = require("fs");
    // Single source of truth — the same file dotenv loaded at startup and that
    // FirstRunManager reads/writes (userData in packaged builds, project .env
    // in dev). Writing to process.cwd() here would silently diverge.
    const envPath = ENV_PATH;

    let existing = "";
    try {
      existing = fs.readFileSync(envPath, "utf8");
    } catch (_) {
      // .env doesn't exist yet — we'll create one from scratch
      existing = "";
    }

    const existingLines = existing.length > 0 ? existing.split(/\r?\n/) : [];
    const updated = new Set();
    const outLines = [];

    for (const line of existingLines) {
      // Match "KEY=" (with optional whitespace) but skip comment lines
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=/);
      if (m && Object.prototype.hasOwnProperty.call(updates, m[1])) {
        const key = m[1];
        outLines.push(`${key}=${formatEnvValue(updates[key])}`);
        updated.add(key);
      } else {
        outLines.push(line);
      }
    }

    // Append any keys that weren't already present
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
        keys
      });
      return [];
    }

    // Update process.env only after the persistent write succeeds.
    for (const key of keys) {
      process.env[key] = String(updates[key]);
    }

    logger.info("Persisted .env updates", { keys: Array.from(updated) });
    return Array.from(updated);
  }

  updateAppIcon(iconKey) {
    try {
      const { app } = require("electron");
      const path = require("path");
      const fs = require("fs");

      // Icon mapping for available icons in assests/icons folder
      const iconPaths = {
        terminal: "assests/icons/terminal.png",
        activity: "assests/icons/activity.png",
        settings: "assests/icons/settings.png",
      };

      // App name mapping for stealth mode
      const appNames = {
        terminal: "Terminal ",
        activity: "Activity Monitor ",
        settings: "System Settings ",
      };

      const iconPath = iconPaths[iconKey];
      const appName = appNames[iconKey];

      if (!iconPath) {
        logger.error("Invalid icon key", { iconKey });
        return { success: false, error: "Invalid icon key" };
      }

      const fullIconPath = path.resolve(__dirname, iconPath);

      if (!fs.existsSync(fullIconPath)) {
        logger.error("Icon file not found", {
          iconKey,
          iconPath: fullIconPath,
        });
        return { success: false, error: "Icon file not found" };
      }

      // Set app icon for dock/taskbar
      if (process.platform === "darwin") {
        // macOS - update dock icon (only if dock is available)
        if (app.dock) {
          app.dock.setIcon(fullIconPath);

          // Force dock refresh with multiple attempts
          const retryDockIcon = () => {
            try { app.dock.setIcon(fullIconPath); } catch (_) { /* dock may not exist */ }
          };
          setTimeout(retryDockIcon, 100);
          setTimeout(retryDockIcon, 500);
        }
      } else {
        // Windows/Linux - update window icons
        windowManager.windows.forEach((window, type) => {
          if (window && !window.isDestroyed()) {
            window.setIcon(fullIconPath);
          }
        });
      }

      // Update app name for stealth mode
      this.updateAppName(appName, iconKey);

      logger.info("App icon and name updated successfully", {
        iconKey,
        appName,
        iconPath: fullIconPath,
        platform: process.platform,
        fileExists: fs.existsSync(fullIconPath),
      });

      this.appIcon = iconKey;
      return { success: true };
    } catch (error) {
      logger.error("Failed to update app icon", {
        error: error.message,
        stack: error.stack,
      });
      return { success: false, error: error.message };
    }
  }

  updateAppName(appName, iconKey) {
    try {
      const { app } = require("electron");

      // Force update process title for Activity Monitor stealth - CRITICAL
      process.title = appName;

      // Set app name in dock (macOS) - this affects the dock and Activity Monitor
      if (process.platform === "darwin") {
        // Multiple attempts to ensure the name sticks
        app.setName(appName);

        // Clear dock badge and reset
        if (app.dock) {
          app.dock.setBadge("");
          // Force dock refresh
          setTimeout(() => {
            app.dock.setIcon(
              require("path").resolve(__dirname, `assests/icons/${iconKey}.png`)
            );
          }, 50);
        }
      }

      // Set app user model ID for Windows taskbar grouping (Windows only)
      if (process.platform === "win32") {
        app.setAppUserModelId(`${appName.trim()}-${iconKey}`);
      }

      // Update all window titles to match the new app name
      const windows = windowManager.windows;
      windows.forEach((window, type) => {
        if (window && !window.isDestroyed()) {
          // Use stealth name for all windows
          const stealthTitle = appName.trim();
          window.setTitle(stealthTitle);
        }
      });

      // Multiple force refreshes with increasing delays
      const refreshTimes = [50, 100, 200, 500];
      refreshTimes.forEach((delay) => {
        setTimeout(() => {
          process.title = appName;
          if (process.platform === "darwin") {
            app.setName(appName);
            // Force update bundle display name
            if (app.getName() !== appName) {
              app.setName(appName);
            }
          }
        }, delay);
      });

      logger.info("App name updated for stealth mode", {
        appName,
        processTitle: process.title,
        appGetName: app.getName(),
        iconKey,
        platform: process.platform,
      });
    } catch (error) {
      logger.error("Failed to update app name", { error: error.message });
    }
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  const controller = new ApplicationController();
  // Register early on macOS so open-url works before ready.
  if (process.defaultApp) {
    if (process.argv.length >= 2) {
      app.setAsDefaultProtocolClient("opencluely", process.execPath, [path.resolve(process.argv[1])]);
    }
  } else {
    app.setAsDefaultProtocolClient("opencluely");
  }
  app.on("second-instance", (_event, argv) => controller.handleSecondInstance(argv));
}
