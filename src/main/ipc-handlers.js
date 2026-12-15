const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");
const { app, ipcMain, globalShortcut, BrowserWindow } = require("electron");
const { extractPdfText } = require("./pdf-text");

function profileNudgeDismissPath() {
  return path.join(app.getPath("userData"), ".opencluely-profile-nudge-dismissed");
}

function isProfileContextEmpty(ctrl) {
  const settings = ctrl.getSettings();
  return !(
    String(settings.personalDetails || "").trim()
    || String(settings.candidateResume || "").trim()
    || String(settings.jobDescription || "").trim()
  );
}

function shouldShowProfileNudge(ctrl) {
  try {
    if (!isProfileContextEmpty(ctrl)) return false;
    if (fs.existsSync(profileNudgeDismissPath())) return false;
    // Wait until first-run is finished so the wizard owns discovery during setup.
    const status = ctrl.firstRunManager && ctrl.firstRunManager.getStatus
      ? ctrl.firstRunManager.getStatus()
      : {};
    if (!status.sentinelExists) return false;
    return true;
  } catch (_) {
    return false;
  }
}

function broadcastProfileNudge(show) {
  BrowserWindow.getAllWindows().forEach((win) => {
    if (!win.isDestroyed()) {
      win.webContents.send("profile-nudge", { show: !!show });
    }
  });
}

/**
 * Register all Electron IPC handlers for the desktop app.
 * @param {object} ctrl ApplicationController instance
 * @param {object} deps Shared services / managers
 */
function registerIpcHandlers(ctrl, deps) {
  const {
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
  } = deps;

  ipcMain.handle("take-screenshot", () => ctrl.triggerScreenshotOCR());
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
      return ctrl.refreshSpeechAvailability();
    });

    ipcMain.handle("start-speech-recognition", async (event) => {
      const sourceWindow = ctrl.getApplicationWindowType(event.sender);
      if (!ctrl.isTrustedAppContents(event.sender) || !["main", "chat"].includes(sourceWindow)) {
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
      return ctrl.startSpeechCapture();
    });

    ipcMain.handle("stop-speech-recognition", async (event) => {
      const sourceWindow = ctrl.getApplicationWindowType(event.sender);
      if (!ctrl.isTrustedAppContents(event.sender) || !["main", "chat"].includes(sourceWindow)) {
        logger.warn("Rejected speech stop from untrusted window", {
          senderId: event.sender && event.sender.id,
          sourceWindow
        });
        throw new Error("Speech capture can only be stopped from the app audio toggle.");
      }
      return ctrl.stopSpeechCapture();
    });

    ipcMain.handle("flush-speech-for-submit", async (event) => {
      if (ctrl.getApplicationWindowType(event.sender) !== "chat"
        || !ctrl.isTrustedAppContents(event.sender)) {
        logger.warn("Rejected speech flush from an unexpected renderer", {
          senderId: event.sender && event.sender.id,
          sourceWindow: ctrl.getApplicationWindowType(event.sender)
        });
        throw new Error("Only the chat window can finalize captured speech for submission.");
      }
      const usingCloud = ctrl._usingCloudSpeech || cloudSpeechClient.getStatus().isRecording;
      logger.info("Finalizing buffered speech at chat submission boundary", {
        captureActive: usingCloud ? cloudSpeechClient.getStatus().isRecording : speechService.getStatus().isRecording,
        provider: usingCloud ? "cloud-azure" : speechService.getStatus().provider,
        autoRespond: !!ctrl._cloudSpeechAutoRespond,
      });
      // Cloud auto-LLM already answered finals on the server — do not hand
      // the same speech text back to Submit or we double-call managed AI.
      if (usingCloud && ctrl._cloudSpeechAutoRespond) {
        ctrl._pendingSpeechTranscripts = [];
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
      const transcripts = ctrl._pendingSpeechTranscripts.slice();
      return {
        success: true,
        transcripts: transcripts.map((entry) => entry.text),
        throughId: transcripts.length ? transcripts[transcripts.length - 1].id : 0
      };
    });

    ipcMain.handle("discard-pending-speech-transcripts", (event) => {
      if (ctrl.getApplicationWindowType(event.sender) !== "chat"
        || !ctrl.isTrustedAppContents(event.sender)) {
        logger.warn("Rejected speech transcript discard from an unexpected renderer", {
          senderId: event.sender && event.sender.id,
          sourceWindow: ctrl.getApplicationWindowType(event.sender)
        });
        throw new Error("Only the chat window can discard pending speech transcripts.");
      }
      const discardedCount = ctrl._pendingSpeechTranscripts.length;
      ctrl._pendingSpeechTranscripts = [];
      logger.info("Discarded pending speech transcripts before a new chat capture", {
        discardedCount
      });
      return { success: true, discardedCount };
    });

    // Raw PCM audio captured by the renderer's Web Audio API (Windows Whisper / cloud path)
    ipcMain.on("audio-chunk", (event, data) => {
      const mainWindow = windowManager.getWindow("main");
      const captureActive = ctrl._usingCloudSpeech
        ? cloudSpeechClient.getStatus().isRecording
        : speechService.getStatus().isRecording;
      if (ctrl._systemAudioCaptureArmed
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
        const diagnostic = ctrl._audioChunkDiagnostic;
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
            mode: ctrl._usingCloudSpeech ? "cloud" : "local",
            source: process.platform === "win32"
              ? "Windows system loopback; no microphone device requested"
              : "Platform microphone capture"
          });
          diagnostic.startedAt = now;
          diagnostic.chunks = 0;
          diagnostic.bytes = 0;
          diagnostic.peakRms = 0;
        }
        if (ctrl._usingCloudSpeech) {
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
      ctrl._systemAudioCaptureArmed = false;
      logger.error("Renderer system audio capture failed", { error: String(message || "unknown error") });
      windowManager.broadcastToAllWindows("speech-error", {
        error: `Audio capture failed: ${String(message || 'unknown error')}`
      });
    });

    ipcMain.on("system-audio-capture-ready", (event, details = {}) => {
      const mainWindow = windowManager.getWindow("main");
      const captureActive = ctrl._usingCloudSpeech
        ? cloudSpeechClient.getStatus().isRecording
        : speechService.getStatus().isRecording;
      if (!ctrl._systemAudioCaptureArmed || !mainWindow || mainWindow.isDestroyed()
        || event.sender !== mainWindow.webContents || !captureActive) {
        logger.warn("Ignored system audio ready event from an unexpected renderer", {
          senderId: event.sender && event.sender.id
        });
        return;
      }
      logger.info("Renderer system audio stream initialized", {
        ...details,
        mode: ctrl._usingCloudSpeech ? "cloud" : "local",
      });
      if (ctrl._usingCloudSpeech) {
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
      const available = await ctrl.refreshSpeechAvailability();
      BrowserWindow.getAllWindows().forEach((win) => {
        if (!win.isDestroyed()) {
          win.webContents.send("speech-availability", { available });
        }
      });
      broadcastProfileNudge(shouldShowProfileNudge(ctrl));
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
      ctrl._pendingSpeechTranscripts = [];
      windowManager.broadcastToAllWindows("session-cleared");
      return { success: true };
    });

    ipcMain.handle("clear-personal-data", () => ctrl.clearPersonalData());

    ipcMain.handle("force-always-on-top", () => {
      windowManager.forceAlwaysOnTopForAllWindows();
      return { success: true };
    });

    ipcMain.handle("test-always-on-top", () => {
      const results = windowManager.testAlwaysOnTopForAllWindows();
      return { success: true, results };
    });

    ipcMain.handle("send-chat-message", async (event, submission) => {
      if (ctrl.getApplicationWindowType(event.sender) !== "chat"
        || !ctrl.isTrustedAppContents(event.sender)) {
        logger.warn("Rejected chat submission from an unexpected renderer", {
          senderId: event.sender && event.sender.id,
          sourceWindow: ctrl.getApplicationWindowType(event.sender)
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
      ctrl.performanceTracker.ensure(requestId, {
        speechProvider: speechService.getStatus().provider || "unknown",
        llmProvider: providerManager.getStatus().preferredProvider,
        captureSessionId
      });
      if (!ctrl.performanceTracker.claimSubmission(requestId)) {
        ctrl.performanceTracker.record(requestId, "duplicate_llm_submission_ignored");
        return { success: false, reason: "duplicate submission", requestId };
      }
      if (transcriptThroughId > 0) {
        ctrl._pendingSpeechTranscripts = ctrl._pendingSpeechTranscripts.filter(
          (entry) => entry.id > transcriptThroughId
        );
      }
      ctrl.performanceTracker.transition(requestId, "submitting_to_llm");
      logger.info("Chat question submitted", { requestId, textLength: submittedText.length });

      // Typed messages need the full skill pipeline (with history context),
      // NOT the voice "intelligent filter" pipeline. Voice keeps its filter
      // behaviour; typed chat goes through processWithLLM so it gets real
      // answers using the active skill prompt and recent conversation history.
      (async () => {
        try {
          const sessionHistory = sessionManager.getConversationHistory(15);
          await ctrl.processWithLLM(submittedText, sessionHistory, {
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
        const { promptLoader } = require('../../prompt-loader');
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
      if (Object.keys(removedEnv).length) ctrl.persistEnvUpdates(removedEnv);
      return { success: true, saved, status: providerManager.getStatus() };
    });
    // Settings handlers
    ipcMain.handle("show-settings", (_event, options = {}) => {
      windowManager.showSettings();

      // Send current settings to the settings window
      const settingsWindow = windowManager.getWindow("settings");
      if (settingsWindow) {
        const currentSettings = {
          ...ctrl.getSettings(),
          _openTab: options && options.tab ? String(options.tab) : null,
        };
        setTimeout(() => {
          settingsWindow.webContents.send("load-settings", currentSettings);
        }, 100);
      }

      return { success: true };
    });

    ipcMain.handle("get-profile-nudge", () => {
      return { show: shouldShowProfileNudge(ctrl) };
    });

    ipcMain.handle("dismiss-profile-nudge", () => {
      try {
        fs.writeFileSync(profileNudgeDismissPath(), new Date().toISOString(), "utf8");
      } catch (e) {
        logger.warn("Failed to persist profile nudge dismiss", { error: e.message });
        return { success: false, error: e.message };
      }
      broadcastProfileNudge(false);
      return { success: true };
    });

    ipcMain.handle("get-settings", () => {
      return ctrl.getSettings();
    });

    ipcMain.handle("parse-context-file", async (_event, payload = {}) => {
      try {
        const name = String(payload.name || "file");
        const lower = name.toLowerCase();
        let buffer = null;

        // Prefer base64 — Electron structured-clone of ArrayBuffer is unreliable
        // across some Windows/renderer paths and can arrive empty/corrupt.
        if (typeof payload.dataBase64 === "string" && payload.dataBase64.length) {
          buffer = Buffer.from(payload.dataBase64, "base64");
        } else if (Buffer.isBuffer(payload.data)) {
          buffer = payload.data;
        } else if (payload.data instanceof ArrayBuffer) {
          buffer = Buffer.from(payload.data);
        } else if (payload.data && ArrayBuffer.isView(payload.data)) {
          buffer = Buffer.from(payload.data.buffer, payload.data.byteOffset, payload.data.byteLength);
        } else if (payload.data && typeof payload.data === "object" && Array.isArray(payload.data.data)) {
          // Node Buffer JSON shape { type: 'Buffer', data: number[] }
          buffer = Buffer.from(payload.data.data);
        } else if (Array.isArray(payload.data)) {
          buffer = Buffer.from(payload.data);
        }

        if (!buffer || !buffer.length) {
          return { ok: false, error: "No file data received." };
        }

        const MAX_CHARS = 50000;
        let text = "";

        if (lower.endsWith(".pdf") || payload.mimeType === "application/pdf") {
          const parsed = await extractPdfText(buffer);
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
        logger.error("Failed to parse context file", {
          error: error.message,
          name: payload && payload.name,
        });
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
      if (ctrl._authLoginInFlight) {
        return {
          success: false,
          error: "Login already in progress. Finish sign-in in the browser tab that just opened, or wait a moment.",
        };
      }

      ctrl._authLoginInFlight = true;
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
        ctrl.broadcastAuthChanged({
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
        ctrl.broadcastAuthChanged(payload);
        if (me.ok) {
          ctrl.focusAfterAuthSuccess();
        }
        authService.clearEntitlementCache();
        logger.info("Desktop login poll finished", {
          loggedIn: !!me.ok,
          email: me.user?.email || null,
          error: me.ok ? null : me.message,
          stayedInOnboarding: !!ctrl.isOnboardingActive?.(),
        });
        return payload;
      } catch (error) {
        logger.warn("Login failed", { error: error.message });
        ctrl.broadcastAuthChanged({ success: false, user: null, error: error.message });
        return { success: false, error: error.message };
      } finally {
        ctrl._authLoginInFlight = false;
      }
    });

    ipcMain.handle("auth-logout", async () => {
      try {
        authService.clearSession();
        authService.clearEntitlementCache();
        const payload = { success: true, user: null };
        ctrl.broadcastAuthChanged(payload);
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
        const status = ctrl.firstRunManager.getStatus();
        const providers = providerManager.getStatus().configured;
        status.openaiConfigured = providers.openai;
        status.geminiConfigured = providers.geminiPaid || providers.geminiFree;
        // Sentinel = wizard finished (managed-only users included). Do not
        // force needsOnboarding solely because BYOK keys are missing.
        status.needsOnboarding = !status.sentinelExists;
        status.hasByokProvider = !!(providers.openai || providers.geminiPaid || providers.geminiFree);
        return status;
      } catch (e) {
        logger.warn("Failed to get first-run status", { error: e.message });
        return { needsOnboarding: false, error: e.message };
      }
    });

    ipcMain.handle("complete-first-run", async () => {
      try {
        ctrl.firstRunManager.markCompleted();
        ctrl.isFirstRun = false;
        // Reinitialize speech service with the latest persisted settings
        // so the mic button reflects the provider/command set during onboarding.
        speechService.initializeClient();
        ctrl.speechAvailable = speechService.isAvailable
          ? speechService.isAvailable()
          : false;
        // Show the main overlay window now that onboarding is done
        // and API keys are configured.
        await windowManager.showMainWindow();
        // Broadcast speech availability so the mic button appears
        BrowserWindow.getAllWindows().forEach((win) => {
          if (!win.isDestroyed()) {
            win.webContents.send("speech-availability", { available: ctrl.speechAvailable });
          }
        });
        // Soft Profile discovery if the user skipped context during onboarding.
        broadcastProfileNudge(shouldShowProfileNudge(ctrl));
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
        const installer = ctrl.getWhisperInstaller();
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
        const installer = ctrl.getWhisperInstaller();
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
        const installer = ctrl.getWhisperInstaller();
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

    const saveSettingsAndMaybeClearNudge = (settings) => {
      const result = ctrl.saveSettings(settings);
      if (
        settings
        && (
          settings.personalDetails !== undefined
          || settings.candidateResume !== undefined
          || settings.jobDescription !== undefined
        )
        && !isProfileContextEmpty(ctrl)
      ) {
        broadcastProfileNudge(false);
      }
      return result;
    };

    ipcMain.handle("save-settings", (event, settings) => {
      return saveSettingsAndMaybeClearNudge(settings);
    });

    ipcMain.handle("update-app-icon", (event, iconKey) => {
      return ctrl.updateAppIcon(iconKey);
    });

    ipcMain.handle("update-active-skill", (event, skill) => {
      return ctrl.activateSkill(skill, "skill-changed");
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
      saveSettingsAndMaybeClearNudge(settings);
    });

    // Handle update skill
    ipcMain.on("update-skill", (event, skill) => {
      ctrl.activateSkill(skill, "skill-updated");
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

module.exports = { registerIpcHandlers };
