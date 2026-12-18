const path = require("path");
const fs = require("fs");
const { fileURLToPath } = require("url");
const { randomUUID } = require("crypto");
const { app, BrowserWindow, globalShortcut, session } = require("electron");
const { ENV_PATH, persistEnvUpdates: persistEnvUpdatesToDisk, removeEnvKeys, clearSavedPersonalContext: clearSavedPersonalContextFromDisk } = require("./env");
const { registerIpcHandlers } = require("./ipc-handlers");
const { resolveApiBaseUrl, readBakedApiUrl, isLoopbackApiUrl } = require("../core/api-base-url");

const APP_ROOT = path.join(__dirname, "..", "..");

const logger = require("../core/logger").createServiceLogger("MAIN");
const config = require("../core/config");
const FirstRunManager = require("../core/first-run");

// Services
// Screen capture (image-based)
const captureService = require("../services/capture.service");
const speechService = require("../services/speech.service");
const llmService = require("../services/llm.service");
const CredentialStore = require("../services/credential-store");
const ProviderManager = require("../services/provider-manager");
const AuthService = require("../services/auth.service");
const ManagedAiClient = require("../services/managed-ai.client");
const CloudSpeechClient = require("../services/cloud-speech.client");
const AppUpdateService = require("../services/app-update.service");
const { normalizeCodingLanguage, normalizeActiveSkill, SETTING_SELECT_OPTIONS, isValidSettingSelection } = require("../services/selection-validator");
const { sumTranscriptionProcessingMs } = require("../services/timing");
const { AudioPerformanceTracker } = require("../services/audio-performance");
const { RequestLifecycle, isAbortError, withSupportRef } = require("../services/request-lifecycle");
const credentialStore = new CredentialStore();

// Packaged installs used to copy env.example into userData with
// OPENCLUELY_API_URL=http://127.0.0.1:8787, which overrode the baked Railway URL
// after the first launch. Strip that before AuthService resolves the base URL.
(function sanitizePackagedApiUrlEnv() {
  try {
    if (!app.isPackaged) return;
    const fromEnv = process.env.OPENCLUELY_API_URL;
    if (!fromEnv || !isLoopbackApiUrl(fromEnv)) return;
    const removed = removeEnvKeys(["OPENCLUELY_API_URL"], { logger });
    delete process.env.OPENCLUELY_API_URL;
    logger.info("Cleared loopback OPENCLUELY_API_URL from packaged userData .env", {
      removed,
      baked: readBakedApiUrl(APP_ROOT) || null,
    });
  } catch (e) {
    try {
      delete process.env.OPENCLUELY_API_URL;
    } catch (_) { /* ignore */ }
  }
})();

const resolveDesktopApiBaseUrl = () =>
  resolveApiBaseUrl({
    isPackaged: app.isPackaged,
    appRoot: APP_ROOT,
  });

const authService = new AuthService({
  credentialStore,
  getApiBaseUrl: resolveDesktopApiBaseUrl,
});

const appUpdateService = new AppUpdateService({
  getApiBaseUrl: resolveDesktopApiBaseUrl,
});

/** Set once ApplicationController constructs so auth expiry can stop speech. */
let activeController = null;

function handleManagedAuthExpired(message) {
  const error = message || "Session expired. Please log in again.";
  authService.clearSession();
  authService.clearEntitlementCache();
  try {
    cloudSpeechClient.clearStatusCache?.();
  } catch (_) {}
  try {
    windowManager.broadcastToAllWindows("auth-changed", {
      success: false,
      loggedOut: true,
      sessionExpired: true,
      user: null,
      error,
    });
  } catch (_) {}
  const ctrl = activeController;
  if (ctrl) {
    void Promise.resolve().then(async () => {
      try {
        ctrl._usingCloudSpeech = false;
        ctrl._cloudSpeechAutoRespond = false;
        await ctrl.cancelActiveProcessing({ reason: "auth-expired" });
      } catch (_) { /* ignore */ }
      try {
        await ctrl.refreshSpeechAvailability();
        windowManager.broadcastToAllWindows("speech-availability", {
          available: ctrl.speechAvailable,
        });
      } catch (_) { /* ignore */ }
    });
  }
  logger.warn("Cleared expired managed auth session", { message: error });
}

const managedAiClient = new ManagedAiClient({
  getApiBaseUrl: () => authService.getApiBaseUrlValue(),
  getAccessToken: () => authService.getAccessToken(),
  onUnauthorized: handleManagedAuthExpired,
  onUpdateRequired: (policy) => appUpdateService.applyRequiredUpdate(policy),
});
const cloudSpeechClient = new CloudSpeechClient({
  getApiBaseUrl: () => authService.getApiBaseUrlValue(),
  getAccessToken: () => authService.getAccessToken(),
  onUnauthorized: handleManagedAuthExpired,
  onUpdateRequired: (policy) => appUpdateService.applyRequiredUpdate(policy),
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
const windowManager = require("../managers/window.manager");
const sessionManager = require("../managers/session.manager");


class ApplicationController {
  constructor() {
    activeController = this;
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
    this._speechToggleInFlight = null;
    this._activeAudioRequestId = null;
    this._cloudPromptCache = null;
    this._warmManagedInFlight = null;
    this.requestLifecycle = new RequestLifecycle();
    this._activeLlmGeneration = null;
    this._cloudLlmGeneration = null;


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

  /**
   * After a successful login: drop stale BYOK entitlement/speech caches,
   * warm managed access + cloud speech status, and push mic availability.
   */
  async syncAuthCachesAfterLogin() {
    authService.clearEntitlementCache();
    try {
      cloudSpeechClient.clearStatusCache?.();
    } catch (_) { /* ignore */ }
    await this.warmManagedServices({ reason: "login", force: true });
  }

  /**
   * Wake the hosted API and warm entitlement / cloud-speech caches so the
   * first mic click does not pay Railway cold-start + /me + /speech/status.
   */
  async warmManagedServices({ reason = "startup", force = false } = {}) {
    if (this._warmManagedInFlight) {
      return this._warmManagedInFlight;
    }
    const run = (async () => {
      const startedAt = Date.now();
      let loggedIn = false;
      try {
        loggedIn = !!authService.isLoggedIn();
        if (loggedIn) {
          try {
            await authService.pingApi({ retries: 2, timeoutMs: 12000 });
          } catch (_) { /* ignore */ }
          try {
            await authService.getManagedAccess({ force: !!force });
          } catch (_) { /* ignore */ }
          try {
            await cloudSpeechClient.fetchStatus({ force: !!force });
          } catch (_) { /* ignore */ }
          // Build cloud prompt off the mic-start path.
          try {
            this.buildCloudSpeechPrompt({ force: true });
          } catch (_) { /* ignore */ }
        }
        await this.refreshSpeechAvailability();
        try {
          windowManager.broadcastToAllWindows("speech-availability", {
            available: this.speechAvailable,
          });
        } catch (_) { /* ignore */ }
        logger.info("Warmed managed services", {
          reason,
          loggedIn,
          speechAvailable: this.speechAvailable,
          durationMs: Date.now() - startedAt,
        });
        return { ok: true, loggedIn, speechAvailable: this.speechAvailable };
      } catch (error) {
        logger.warn("Managed service warm-up failed", {
          reason,
          error: error.message,
        });
        return { ok: false, error: error.message };
      }
    })();
    this._warmManagedInFlight = run.finally(() => {
      if (this._warmManagedInFlight === run) this._warmManagedInFlight = null;
    });
    return this._warmManagedInFlight;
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
        await this.syncAuthCachesAfterLogin();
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
      this.startAppUpdateChecks();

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

      // Background: wake Railway + warm speech entitlement so first listen is snappy.
      void this.warmManagedServices({ reason: "app-ready", force: true });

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
            try { windowManager.showSettings(); } catch (_) { /* ignore */ }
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

    const RemoteControlService = require('../services/remote.service');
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
    // Prefer the real Map key so hub main is reported as "main" (not chat/settings aliases).
    for (const [type, window] of windowManager.windows.entries()) {
      if (window && !window.isDestroyed() && window.webContents === webContents) {
        return type;
      }
    }
    return null;
  }

  isChatCapableWindow(webContents) {
    const type = this.getApplicationWindowType(webContents);
    return type === "main" || type === "chat" || type === "llmResponse";
  }

  isTrustedAppContents(webContents) {
    if (!webContents || webContents.isDestroyed() || !this.getApplicationWindowType(webContents)) {
      return false;
    }
    try {
      const pagePath = path.resolve(fileURLToPath(webContents.getURL()));
      const appRoot = APP_ROOT;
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
      // Parallel cloud start arms capture before WS/Azure sets isRecording.
      // Treat the connecting pipeline as active so getDisplayMedia is not aborted.
      const speechCaptureActive = this._usingCloudSpeech
        ? (cloudSpeechClient.getStatus().isRecording || cloudSpeechClient.isAudioPipelineArmed())
        : speechService.getStatus().isRecording;
      const captureRequestActive = this._systemAudioCaptureArmed && (
        speechCaptureActive || (this._usingCloudSpeech && cloudSpeechClient.isAudioPipelineArmed())
      );
      const frameIdentityFallbackAllowed = (!requestFrame || !requestFrameUrl)
        && captureRequestActive
        && originMatches;
      const frameMatchesMain = matchedContents
        ? matchedContents === mainContents
        : (framePathMatchesMain || frameIdentityFallbackAllowed) && captureRequestActive;
      const isTrustedRequester = isMainAppWindowTrusted
        && this._systemAudioCaptureArmed
        && captureRequestActive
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
      "CommandOrControl+Shift+C": () => windowManager.toggleHubTab("conversation"),
      "CommandOrControl+Shift+M": () => this.navigateSkill(1),
      "CommandOrControl+Shift+\\": () => this.clearSessionMemory(),
      "CommandOrControl+,": () => windowManager.expandHub("settings"),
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
      // Capture may already be running from parallel start; this is a safe re-request.
      if (!this._requestSpeechAudioCapture()) {
        if (this._usingCloudSpeech) {
          cloudSpeechClient.stopSession().catch(() => {});
        } else {
          speechService.stopRecording();
        }
      }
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
      const requestId = this._activeAudioRequestId;
      logger.error("Local speech error", { error, requestId });
      this.refreshSpeechAvailability().then((available) => {
        BrowserWindow.getAllWindows().forEach((window) => {
          window.webContents.send("speech-error", {
            error: withSupportRef(error, requestId),
            available,
            requestId,
          });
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
      const requestId = this._activeAudioRequestId;
      const sessionId = cloudSpeechClient.getStatus?.()?.sessionId || null;
      logger.error("Cloud speech error", { error, requestId, sessionId });
      this.refreshSpeechAvailability().then((available) => {
        BrowserWindow.getAllWindows().forEach((window) => {
          window.webContents.send("speech-error", {
            error: withSupportRef(error, requestId),
            available,
            mode: "cloud",
            requestId,
            sessionId,
          });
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
    if (!authService.isLoggedIn()) {
      cloudSpeechClient.clearStatusCache?.();
      return false;
    }
    // Prefer cached entitlement + speech status so mic start feels instant.
    // Only force-refresh when we have no positive cache (or prior failure).
    const access = await authService.getManagedAccess({ force: false });
    if (access?.needsReauth) {
      logger.info("Cloud speech not used — session needs re-auth");
      return false;
    }
    if (!access.entitled) {
      // One forced retry in case login just completed and cache is empty/stale BYOK.
      const forced = await authService.getManagedAccess({ force: true });
      if (!forced.entitled) {
        logger.info("Cloud speech not used — managed speech not entitled", {
          mode: forced.mode,
          error: forced.error || null,
        });
        return false;
      }
    }
    const cachedOk = cloudSpeechClient.getStatus()?.available;
    // Warm cache: skip the status round-trip on the mic-start critical path.
    if (cachedOk) return true;
    const status = await cloudSpeechClient.fetchStatus({ force: true });
    if (!status.available) {
      logger.info("Cloud speech not used — /v1/speech/status unavailable", {
        reason: status.reason || null,
        message: status.message || null,
      });
      return false;
    }
    return true;
  }

  _requestSpeechAudioCapture() {
    const mainWindow = windowManager.getWindow("main");
    if (!mainWindow || mainWindow.isDestroyed() || !this.isTrustedAppContents(mainWindow.webContents)) {
      this._systemAudioCaptureArmed = false;
      logger.error("Cannot start system audio capture: trusted main window is unavailable");
      return false;
    }
    logger.info("Requesting speech audio capture in trusted main window", {
      platform: process.platform,
      route: process.platform === "win32" ? "display-media-loopback" : "microphone",
      webContentsId: mainWindow.webContents.id,
      frameUrl: mainWindow.webContents.getURL(),
      origin: mainWindow.webContents.mainFrame.origin,
      mode: this._usingCloudSpeech ? "cloud" : "local",
      requestId: this._activeAudioRequestId,
    });
    mainWindow.webContents.send("system-audio-capture-requested", {
      requestId: this._activeAudioRequestId,
    });
    return true;
  }

  async prefetchCloudSpeechStatus() {
    try {
      const access = await authService.getManagedAccess({ force: false });
      if (!access.entitled) return { ok: false, entitled: false };
      const status = await cloudSpeechClient.fetchStatus({ force: false });
      return { ok: true, entitled: true, available: !!status.available };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  invalidateCloudPromptCache() {
    this._cloudPromptCache = null;
  }

  buildCloudSpeechPrompt({ force = false } = {}) {
    const cacheKey = `${this.activeSkill}|${this.codingLanguage}`;
    const cached = this._cloudPromptCache;
    if (
      !force
      && cached
      && cached.key === cacheKey
      && Date.now() - cached.at < 60_000
    ) {
      return cached.prompt;
    }
    try {
      const { promptLoader } = require("../../prompt-loader");
      const { buildInterviewInstructions } = require("../services/prompt-builder");
      const skillPrompt = promptLoader.getSkillPrompt(this.activeSkill, this.codingLanguage) || "";
      const context = providerManager.getCandidateContext?.() || {};
      const interviewExtras = buildInterviewInstructions({
        ...context,
        activeSkill: this.activeSkill,
        existingInstructions: skillPrompt,
        hasSpeechTranscript: true,
      });
      const prompt = [skillPrompt, interviewExtras].filter(Boolean).join("\n\n");
      this._cloudPromptCache = { key: cacheKey, prompt, at: Date.now() };
      return prompt;
    } catch (err) {
      logger.warn("Could not build cloud speech prompt", { error: err.message });
      return "";
    }
  }

  _withSpeechToggleLock(fn) {
    const run = Promise.resolve(this._speechToggleInFlight)
      .catch(() => {})
      .then(() => fn());
    this._speechToggleInFlight = run.finally(() => {
      if (this._speechToggleInFlight === run) this._speechToggleInFlight = null;
    });
    return run;
  }

  async startSpeechCapture(requestId = null) {
    return this._withSpeechToggleLock(async () => {
      const captureRequestId = (typeof requestId === "string" && requestId.trim())
        ? requestId.trim()
        : randomUUID();
      this._activeAudioRequestId = captureRequestId;
      try {
        this.performanceTracker.ensure(captureRequestId, {
          speechProvider: "pending",
          llmProvider: providerManager.getStatus().preferredProvider,
        });
      } catch (_) { /* ignore */ }

      // Ensure any prior cloud session is fully torn down before opening another
      // Azure recognizer (free tier / concurrency limit → websocket 4429).
      try {
        await cloudSpeechClient.stopSession({ flush: false, waitMs: 0 });
      } catch (_) { /* ignore if already idle */ }

      const useCloud = await this.shouldUseCloudSpeech();
      const hardBlock = this.getAppUpdateHardBlock();
      if (hardBlock) return { ...hardBlock, success: false, isRecording: false };
      this._systemAudioCaptureArmed = true;
      this._audioChunkDiagnostic = { startedAt: Date.now(), chunks: 0, bytes: 0, peakRms: 0 };

      if (useCloud) {
        try {
          this._usingCloudSpeech = true;
          this._cloudSpeechAutoRespond = process.env.OPENCLUELY_CLOUD_SPEECH_AUTO_LLM !== "0";
          // Start OS audio immediately while HTTP/WS/Azure connect (biggest perceived lag).
          cloudSpeechClient.armAudioPipeline();
          this._requestSpeechAudioCapture();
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
            requestId: captureRequestId,
            sessionId: status.sessionId,
            skill: this.activeSkill,
            autoRespond: this._cloudSpeechAutoRespond,
          });
          if (!status.isRecording) this._systemAudioCaptureArmed = false;
          return {
            ...status,
            mode: "cloud",
            autoRespond: this._cloudSpeechAutoRespond,
            requestId: captureRequestId,
          };
        } catch (err) {
          this._usingCloudSpeech = false;
          this._cloudSpeechAutoRespond = false;
          if (err.status === 426 || appUpdateService.isHardRequired()) {
            this._systemAudioCaptureArmed = false;
            return { success: false, isRecording: false, error: err.message, code: "CLIENT_UPDATE_REQUIRED" };
          }
          logger.warn("Cloud speech unavailable, falling back to local speech", {
            error: err.message,
            code: err.code,
            requestId: captureRequestId,
          });
          windowManager.broadcastToAllWindows("speech-error", {
            error: withSupportRef(
              `Cloud speech unavailable (${err.code || "FALLBACK"}): ${err.message}. Using local speech.`,
              captureRequestId
            ),
            available: true,
            mode: "local-fallback",
            requestId: captureRequestId,
          });
        }
      }

      this._usingCloudSpeech = false;
      this._cloudSpeechAutoRespond = false;
      // Local: startRecording sets isRecording before capture-requested (display-media trust).
      speechService.startRecording(captureRequestId);
      const status = speechService.getStatus();
      if (!status.isRecording) this._systemAudioCaptureArmed = false;
      return { ...status, mode: "local", requestId: captureRequestId };
    });
  }

  async stopSpeechCapture({ flush = true, waitMs = 3000 } = {}) {
    return this._withSpeechToggleLock(async () => {
      this._systemAudioCaptureArmed = false;
      const requestId = this._activeAudioRequestId;
      // Free renderer capture + UI immediately so the next mic toggle is never stuck
      // behind cloud flush / managed LLM completion.
      windowManager.handleRecordingStopped();
      try {
        if (this._usingCloudSpeech || cloudSpeechClient.getStatus().isRecording) {
          this._usingCloudSpeech = false;
          this._cloudSpeechAutoRespond = false;
          return {
            ...(await cloudSpeechClient.stopSession({ flush, waitMs })),
            mode: "cloud",
            requestId,
          };
        }
        this._cloudSpeechAutoRespond = false;
        speechService.stopRecording();
        return { ...speechService.getStatus(), mode: "local", requestId };
      } finally {
        this._activeAudioRequestId = null;
      }
    });
  }

  handleCloudLlmStart(msg = {}) {
    const started = this.requestLifecycle.begin(`cloud-${Date.now()}`);
    this._activeLlmGeneration = started.generation;
    this._cloudLlmGeneration = started.generation;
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
      requestId: started.requestId,
      generation: started.generation,
      skill: this.activeSkill,
      mode: "managed-cloud-speech",
    });
    windowManager.showLLMLoading();
  }

  handleCloudLlmDelta(delta) {
    const messageId = this._cloudLlmMessageId;
    if (!messageId || !delta) return;
    if (this._cloudLlmGeneration == null
      || !this.requestLifecycle.isCurrent({ generation: this._cloudLlmGeneration })) {
      return;
    }
    if (this.remoteService) this.remoteService.onLLMResponseChunk(messageId, delta);
    windowManager.broadcastToAllWindows("transcription-llm-response-chunk", {
      messageId,
      requestId: this.requestLifecycle.activeRequestId,
      delta,
      generation: this._cloudLlmGeneration,
      mode: "managed-cloud-speech",
    });
  }

  handleCloudLlmDone(msg = {}) {
    if (this._cloudLlmGeneration == null
      || !this.requestLifecycle.isCurrent({ generation: this._cloudLlmGeneration })) {
      this._cloudLlmMessageId = null;
      return;
    }
    const messageId = this._cloudLlmMessageId;
    const response = String(msg.response || "");
    const metadata = {
      ...(msg.metadata || {}),
      messageId,
      requestId: this.requestLifecycle.activeRequestId,
      skill: this.activeSkill,
      mode: "managed-cloud-speech",
      generation: this._cloudLlmGeneration,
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
    this.requestLifecycle.markIdle();
    this._cloudLlmMessageId = null;
    this._cloudLlmGeneration = null;
  }

  handleCloudLlmError(msg = {}) {
    if (this._cloudLlmGeneration == null
      || !this.requestLifecycle.isCurrent({ generation: this._cloudLlmGeneration })) {
      this._cloudLlmMessageId = null;
      return;
    }
    const requestId = this.requestLifecycle.activeRequestId;
    const message = msg.message || "Cloud speech AI failed";
    logger.error("Cloud speech LLM failed", { error: message, code: msg.error, requestId });
    windowManager.hideLLMResponse();
    this.broadcastLLMError(withSupportRef(message, requestId), {
      mode: "managed-cloud-speech",
      requestId,
    });
    this.requestLifecycle.markIdle();
    this._cloudLlmMessageId = null;
    this._cloudLlmGeneration = null;
  }

  /**
   * Globally cancel speech + LLM work for the current question workflow.
   * Physically aborts managed/OpenAI HTTP streams when possible; otherwise
   * invalidates the generation so late results cannot update the UI.
   */
  async cancelActiveProcessing({ reason = "user" } = {}) {
    const cancelled = this.requestLifecycle.cancel(reason);
    const cancelledMessageId = this._cloudLlmMessageId;
    // Keep _cloudLlmGeneration / _activeLlmGeneration at the cancelled values so
    // late cloud/BYOK events fail isCurrent({ generation }) checks.
    this._cloudLlmMessageId = null;
    this._pendingSpeechTranscripts = [];

    logger.info("Cancelling active processing workflow", {
      reason,
      cancelledGeneration: cancelled.cancelledGeneration,
      cancelledRequestId: cancelled.cancelledRequestId,
    });

    try {
      await this.stopSpeechCapture({ flush: false, waitMs: 0 });
    } catch (error) {
      logger.warn("Cancel: speech stop failed", { error: error.message });
    }

    try {
      windowManager.hideLLMResponse();
    } catch (_) { /* ignore */ }

    windowManager.broadcastToAllWindows("processing-cancelled", {
      reason,
      generation: cancelled.generation,
      cancelledGeneration: cancelled.cancelledGeneration,
      cancelledRequestId: cancelled.cancelledRequestId,
      cancelledMessageId,
    });
    windowManager.broadcastToAllWindows("speech-status", {
      status: "Cancelled",
      available: this.speechAvailable,
    });

    return {
      success: true,
      ...cancelled,
      cancelledMessageId,
    };
  }

  setupIPCHandlers() {
    registerIpcHandlers(this, {
      logger,
      config,
      windowManager,
      sessionManager,
      captureService,
      speechService,
      llmService,
      providerManager,
      credentialStore,
      authService,
      cloudSpeechClient,
      appUpdateService,
    });
  }


  async toggleSpeechRecognition() {
    const hardBlock = this.getAppUpdateHardBlock();
    if (hardBlock) {
      this.broadcastAppUpdateStatus();
      try {
        windowManager.broadcastToAllWindows("speech-status", {
          status: hardBlock.error,
          available: false,
        });
        windowManager.broadcastToAllWindows("llm-error", { error: hardBlock.error });
      } catch (_) { /* ignore */ }
      return hardBlock;
    }

    const isAvailable = await this.refreshSpeechAvailability();
    if (!isAvailable) {
      logger.warn("Speech recognition unavailable; toggle ignored");
      try {
        windowManager.broadcastToAllWindows("speech-status", { status: 'Speech recognition unavailable', available: false });
        windowManager.broadcastToAllWindows("speech-availability", { available: false });
      } catch (e) {}
      return;
    }
    // Single entry for Alt+R — same path as chat mic IPC (serialized below).
    const wasCloud = !!(this._usingCloudSpeech || cloudSpeechClient.getStatus().isRecording);
    const recording = wasCloud
      ? cloudSpeechClient.getStatus().isRecording
      : speechService.getStatus().isRecording;
    if (recording || this._systemAudioCaptureArmed) {
      try {
        await this.stopSpeechCapture({ flush: true, waitMs: 2500 });
        logger.info("Speech recognition stopped via global shortcut", { mode: wasCloud ? "cloud" : "local" });
        // Local BYOK buffers transcripts for Submit — ask chat to finalize/answer
        // the same way the chat mic does (cloud auto-responds on the server).
        if (!wasCloud && this._pendingSpeechTranscripts.length) {
          windowManager.showChatWindow();
          windowManager.broadcastToAllWindows("speech-ready-for-submit", {
            reason: "shortcut-stop",
            pendingCount: this._pendingSpeechTranscripts.length,
          });
        }
      } catch (error) {
        logger.error("Error stopping speech recognition:", error);
      }
      return;
    }
    try {
      windowManager.showChatWindow();
      const status = await this.startSpeechCapture();
      if (!status.isRecording) this._systemAudioCaptureArmed = false;
      logger.info("Speech recognition started via global shortcut", { mode: status.mode });
    } catch (error) {
      logger.error("Error starting speech recognition:", error);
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
      this.invalidateCloudPromptCache();
      windowManager.broadcastToAllWindows(eventName, { skill });
      logger.info("Active skill changed", { from: previousSkill, to: skill });
    }
    return { success: true, skill };
  }

  startAppUpdateChecks() {
    if (this._appUpdateInterval) return;
    let blocked = appUpdateService.isHardRequired();
    appUpdateService.onChange((status) => {
      const wasBlocked = blocked;
      blocked = status.updateRequired === "hard";
      this.broadcastAppUpdateStatus(status);
      if (blocked && !wasBlocked && this.isReady) {
        void this.cancelActiveProcessing({ reason: "update-required" }).catch((error) => {
          logger.warn("Unable to stop processing for required update", { error: error.message });
        });
      }
    });
    void this.checkForAppUpdates({ reason: "app-ready" });
    this._appUpdateInterval = setInterval(() => {
      void this.checkForAppUpdates({ reason: "interval" });
    }, 6 * 60 * 60 * 1000);
    this._appUpdateInterval.unref?.();
  }

  getAppUpdateHardBlock() {
    if (!appUpdateService.isHardRequired()) return null;
    return {
      ok: false,
      code: "CLIENT_UPDATE_REQUIRED",
      error: appUpdateService.getHardBlockMessage(),
      update: appUpdateService.getStatus(),
    };
  }

  broadcastAppUpdateStatus(status = null) {
    const payload = status || appUpdateService.getStatus();
    try {
      windowManager.broadcastToAllWindows("app-update-status", payload);
    } catch (_) { /* ignore */ }
    return payload;
  }

  async checkForAppUpdates({ reason = "manual" } = {}) {
    try {
      const status = await appUpdateService.check();
      this.broadcastAppUpdateStatus(status);
      logger.info("App update check finished", {
        reason,
        updateRequired: status.updateRequired,
        latestVersion: status.latestVersion,
        minimumVersion: status.minimumVersion,
      });
      return status;
    } catch (error) {
      logger.warn("App update check failed", { reason, error: error.message });
      return appUpdateService.getStatus();
    }
  }

  async triggerScreenshotOCR() {
    if (!this.isReady) {
      logger.warn("Screenshot requested before application ready");
      return;
    }

    const hardBlock = this.getAppUpdateHardBlock();
    if (hardBlock) {
      logger.warn("Screenshot blocked — hard update required");
      this.broadcastAppUpdateStatus();
      try {
        windowManager.broadcastToAllWindows("llm-error", { error: hardBlock.error });
      } catch (_) { /* ignore */ }
      return hardBlock;
    }

    const startTime = Date.now();
    const requestId = randomUUID();
    const started = this.requestLifecycle.begin(requestId);
    this._activeLlmGeneration = started.generation;

    try {
      windowManager.showLLMLoading();

      const capture = await captureService.captureAndProcess();
      if (!this.requestLifecycle.isCurrent({ generation: started.generation })) return;

      if (!capture.imageBuffer || !capture.imageBuffer.length) {
        windowManager.hideLLMResponse();
        this.broadcastOCRError("Failed to capture screenshot image");
        this.requestLifecycle.markIdle();
        return;
      }

      // Use image directly with LLM and active skill; do not send chat messages here
      const sessionHistory = sessionManager.getOptimizedHistory();

      const skillsRequiringProgrammingLanguage = ['dsa', 'interview'];
      const needsProgrammingLanguage = skillsRequiringProgrammingLanguage.includes(this.activeSkill);

      this._responseSeq = (this._responseSeq || 0) + 1;
      const messageId = `img-${Date.now()}-${this._responseSeq}`;
      const managedAccess = await authService.getManagedAccess().catch(() => ({ entitled: false }));
      windowManager.broadcastToAllWindows("transcription-llm-response-start", {
        messageId,
        requestId,
        generation: started.generation,
        skill: this.activeSkill,
        mode: managedAccess?.entitled ? "managed" : "byok",
      });

      const llmResult = await providerManager.processImageWithSkillStream(
        capture.imageBuffer,
        capture.mimeType || 'image/png',
        this.activeSkill,
        sessionHistory.recent,
        needsProgrammingLanguage ? this.codingLanguage : null,
        (delta) => {
          if (!this.requestLifecycle.isCurrent({ generation: started.generation })) return;
          if (delta && typeof delta === 'object' && delta.reset) {
            windowManager.broadcastToAllWindows("transcription-llm-response-chunk", { messageId, requestId, generation: started.generation, reset: true });
          } else {
            windowManager.broadcastToAllWindows("transcription-llm-response-chunk", { messageId, requestId, generation: started.generation, delta });
          }
        },
        {
          requestId,
          signal: started.signal,
          onReset: () => {
            if (!this.requestLifecycle.isCurrent({ generation: started.generation })) return;
            windowManager.broadcastToAllWindows("transcription-llm-response-chunk", { messageId, requestId, generation: started.generation, reset: true });
          },
        }
      );
      if (!this.requestLifecycle.isCurrent({ generation: started.generation })) return;
      llmResult.metadata = { ...llmResult.metadata, messageId, requestId, generation: started.generation };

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
      this.requestLifecycle.markIdle();
    } catch (error) {
      if (isAbortError(error) || !this.requestLifecycle.isCurrent({ generation: started.generation })) {
        logger.info("Screenshot OCR cancelled", { requestId, duration: Date.now() - startTime });
        return;
      }
      const raw = String(error.message || "Screenshot processing failed");
      const friendly = /session expired|log in again|AUTH_REQUIRED/i.test(raw)
        ? "Session expired. Please log in again."
        : /API_UNREACHABLE|API is unreachable|Cannot reach API|ECONNREFUSED|ETIMEDOUT/i.test(raw)
          ? "Managed AI API is unreachable. Check your network, or wait ~30s for the server to wake up, then try again."
          : raw;
      logger.error("Screenshot OCR process failed", {
        error: raw,
        requestId,
        duration: Date.now() - startTime,
      });

      windowManager.hideLLMResponse();
      this.broadcastOCRError(withSupportRef(friendly, requestId), { requestId });
      
      sessionManager.addConversationEvent({
        role: 'system',
        content: `Screenshot OCR failed: ${withSupportRef(friendly, requestId)}`,
        action: 'ocr_error',
        metadata: {
          error: error.message,
          requestId,
        }
      });
      this.requestLifecycle.markIdle();
    }
  }

  async processWithLLM(text, sessionHistory, timing = {}) {
    const requestId = timing.requestId || randomUUID();
    const started = this.requestLifecycle.begin(requestId);
    this._activeLlmGeneration = started.generation;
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
        generation: started.generation,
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
          if (!this.requestLifecycle.isCurrent({ generation: started.generation, requestId })) return;
          if (delta && typeof delta === 'object' && delta.reset) {
            windowManager.broadcastToAllWindows("transcription-llm-response-chunk", { messageId, requestId, generation: started.generation, reset: true });
          } else {
            if (this.remoteService) this.remoteService.onLLMResponseChunk(messageId, delta);
            windowManager.broadcastToAllWindows("transcription-llm-response-chunk", { messageId, requestId, generation: started.generation, delta });
          }
        },
        {
          requestId,
          signal: started.signal,
          hasSpeechTranscript: Boolean(timing.speechTranscript),
          onRequestStart: (provider) => {
            this.performanceTracker.recordStage(requestId, "llm_request_submitted", { llmProvider: provider, provider });
          },
          onFirstToken: (provider) => {
            this.performanceTracker.recordStage(requestId, "llm_first_token_received", { llmProvider: provider, provider });
            this.performanceTracker.transition(requestId, "receiving_response");
          },
          onReset: () => {
            if (!this.requestLifecycle.isCurrent({ generation: started.generation, requestId })) return;
            windowManager.broadcastToAllWindows("transcription-llm-response-chunk", { messageId, requestId, generation: started.generation, reset: true });
          }
        }
      );
      if (!this.requestLifecycle.isCurrent({ generation: started.generation, requestId })) {
        logger.info("Discarding stale LLM result after cancel/supersede", { requestId, generation: started.generation });
        return;
      }
      llmResult.metadata.transcriptionProcessingMs = timing.transcriptionProcessingMs;
      llmResult.metadata = { ...llmResult.metadata, messageId, requestId, generation: started.generation };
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
      this.requestLifecycle.markIdle();
    } catch (error) {
      if (isAbortError(error) || !this.requestLifecycle.isCurrent({ generation: started.generation, requestId })) {
        logger.info("LLM request cancelled or superseded", { requestId, error: error?.message });
        this.performanceTracker.record(requestId, "llm_cancelled");
        return;
      }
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

      this.broadcastLLMError(withSupportRef(error.message, requestId), { requestId });
      this.requestLifecycle.markIdle();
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

  broadcastOCRError(errorMessage, metadata = {}) {
    windowManager.broadcastToAllWindows("ocr-error", {
      error: errorMessage,
      ...metadata,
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
      const WhisperInstaller = require("../core/whisper-installer");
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
        const nextLanguage = normalizeCodingLanguage(settings.codingLanguage);
        if (nextLanguage !== this.codingLanguage) {
          this.codingLanguage = nextLanguage;
          this.invalidateCloudPromptCache();
        }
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
    clearSavedPersonalContextFromDisk((updates) => this.persistEnvUpdates(updates));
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
    return persistEnvUpdatesToDisk(updates, { logger });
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

      const fullIconPath = path.resolve(APP_ROOT, iconPath);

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
        // Windows/Linux - update overlay/chat icons only. Applying setIcon to
        // Settings/onboarding can force a visible taskbar entry that hangs the UI.
        windowManager.windows.forEach((window, type) => {
          if (!window || window.isDestroyed()) return;
          if (type === "settings" || type === "onboarding") return;
          try {
            window.setIcon(fullIconPath);
            window.setSkipTaskbar(true);
          } catch (_) { /* ignore */ }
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
              path.resolve(APP_ROOT, `assests/icons/${iconKey}.png`)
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

module.exports = { ApplicationController };
