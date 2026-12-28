const { contextBridge, ipcRenderer } = require('electron')

// Custom soft-follow cursor removed: it hid the OS cursor and interpolated a
// fake one on every mousemove, which felt laggy across overlay windows.

// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object
contextBridge.exposeInMainWorld('electronAPI', {
  platform: process.platform,
  // Screenshot and OCR
  takeScreenshot: () => ipcRenderer.invoke('take-screenshot'),
  
  // Speech recognition
  startSpeechRecognition: (requestId) => ipcRenderer.invoke('start-speech-recognition', requestId),
  stopSpeechRecognition: (requestIdOrOptions, maybeOptions) => {
    // Support both stopSpeechRecognition(requestId) and stopSpeechRecognition({ flush, waitMs }).
    const options = (requestIdOrOptions && typeof requestIdOrOptions === 'object')
      ? requestIdOrOptions
      : (maybeOptions && typeof maybeOptions === 'object' ? maybeOptions : {});
    return ipcRenderer.invoke('stop-speech-recognition', options);
  },
  flushSpeechForSubmit: (requestId) => ipcRenderer.invoke('flush-speech-for-submit', requestId),
  cancelActiveProcessing: () => ipcRenderer.invoke('cancel-active-processing'),
  discardPendingSpeechTranscripts: () => ipcRenderer.invoke('discard-pending-speech-transcripts'),
  sendAudioChunk: (buffer) => ipcRenderer.send('audio-chunk', { buffer }),
  reportAudioCaptureError: (message, requestId = null) => ipcRenderer.send('audio-capture-error', {
    message: String(message || 'System audio capture failed'),
    requestId: typeof requestId === 'string' ? requestId : null,
  }),
  reportSystemAudioCaptureReady: (details) => ipcRenderer.send('system-audio-capture-ready', details || {}),
  reportSystemAudioCaptureStopped: (requestId) => ipcRenderer.send('audio-capture-stopped', requestId),
  reportAudioPerformanceEvent: (requestId, stage) => ipcRenderer.send('report-audio-performance-event', { requestId, stage }),
  getSpeechAvailability: () => ipcRenderer.invoke('get-speech-availability'),
  
  // Window management
  showAllWindows: () => ipcRenderer.invoke('show-all-windows'),
  hideAllWindows: () => ipcRenderer.invoke('hide-all-windows'),
  enableWindowInteraction: () => ipcRenderer.invoke('enable-window-interaction'),
  disableWindowInteraction: () => ipcRenderer.invoke('disable-window-interaction'),
  switchToChat: () => ipcRenderer.invoke('switch-to-chat'),
  switchToSkills: () => ipcRenderer.invoke('switch-to-skills'),
  resizeWindow: (width, height) => ipcRenderer.invoke('resize-window', { width, height }),
  resizeOverlay: (request) => ipcRenderer.send('resize-overlay', request),
  moveWindow: (deltaX, deltaY) => ipcRenderer.invoke('move-window', { deltaX, deltaY }),
  getWindowStats: () => ipcRenderer.invoke('get-window-stats'),
  
  // Session memory
  getSessionHistory: () => ipcRenderer.invoke('get-session-history'),
  getLLMSessionHistory: () => ipcRenderer.invoke('get-llm-session-history'),
  clearSessionMemory: () => ipcRenderer.invoke('clear-session-memory'),
  clearPersonalData: () => ipcRenderer.invoke('clear-personal-data'),
  formatSessionHistory: () => ipcRenderer.invoke('format-session-history'),
  sendChatMessage: (text, transcriptThroughId = 0, transcriptionProcessingMs = null, requestId = null, captureSessionId = null, typedText = '', speechTranscript = '') => ipcRenderer.invoke('send-chat-message', {
    text,
    typedText,
    speechTranscript,
    transcriptThroughId,
    transcriptionProcessingMs,
    requestId,
    captureSessionId
  }),
  getSkillPrompt: (skillName) => ipcRenderer.invoke('get-skill-prompt', skillName),
  
  // Gemini LLM configuration
  setGeminiApiKey: (apiKey) => ipcRenderer.invoke('set-gemini-api-key', apiKey),
  getGeminiStatus: () => ipcRenderer.invoke('get-gemini-status'),
  saveProviderCredentials: (entries) => ipcRenderer.invoke('save-provider-credentials', entries),
  
  // Settings
  showSettings: () => ipcRenderer.invoke('show-settings'),
  hideSettings: () => ipcRenderer.invoke('hide-settings'),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  saveSettings: (settings) => ipcRenderer.invoke('save-settings', settings),
  expandHub: (tab) => ipcRenderer.invoke('expand-hub', tab),
  collapseHub: () => ipcRenderer.invoke('collapse-hub'),
  toggleHubTab: (tab) => ipcRenderer.invoke('toggle-hub-tab', tab),
  parseContextFile: (payload) => ipcRenderer.invoke('parse-context-file', payload),

  // App updates (soft banner / hard block)
  appUpdateGetStatus: () => ipcRenderer.invoke('app-update-get-status'),
  appUpdateCheck: () => ipcRenderer.invoke('app-update-check'),
  appUpdateDownload: () => ipcRenderer.invoke('app-update-download'),
  appUpdateInstall: () => ipcRenderer.invoke('app-update-install'),
  appUpdateOpenRelease: () => ipcRenderer.invoke('app-update-open-release'),
  onAppUpdateStatus: (callback) => {
    const wrapped = (_event, payload) => {
      try { callback(payload); } catch (e) { console.error('onAppUpdateStatus error:', e); }
    };
    ipcRenderer.on('app-update-status', wrapped);
    return () => ipcRenderer.removeListener('app-update-status', wrapped);
  },

  // Account / Clerk login (Phase 2)
  authGetStatus: () => ipcRenderer.invoke('auth-get-status'),
  changeAccountMode: mode => ipcRenderer.invoke('account-mode', mode),
  usageSession: (action) => ipcRenderer.invoke('usage-session', action),
  authGetManagedAccess: () => ipcRenderer.invoke('auth-get-managed-access'),
  authLogin: () => ipcRenderer.invoke('auth-login'),
  authLogout: () => ipcRenderer.invoke('auth-logout'),
  authGetMe: () => ipcRenderer.invoke('auth-get-me'),
  authClearEntitlementCache: () => ipcRenderer.invoke('auth-clear-entitlement-cache'),
  billingHistory: (view, before) => ipcRenderer.invoke('billing-history', view, before),
  billingReceipt: id => ipcRenderer.invoke('billing-receipt', id),
  authStartCheckout: planId => ipcRenderer.invoke('auth-start-checkout', planId),
  prefetchCloudSpeechStatus: () => ipcRenderer.invoke('prefetch-cloud-speech-status'),
  onAuthChanged: (callback) => {
    const wrapped = (_event, payload) => {
      try { callback(payload); } catch (e) { console.error('onAuthChanged error:', e); }
    };
    ipcRenderer.on('auth-changed', wrapped);
    return () => ipcRenderer.removeListener('auth-changed', wrapped);
  },

  // First-run onboarding
  getFirstRunStatus: () => ipcRenderer.invoke('get-first-run-status'),
  completeFirstRun: () => ipcRenderer.invoke('complete-first-run'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  closeOnboarding: () => ipcRenderer.invoke('close-onboarding'),
  detectWhisper: () => ipcRenderer.invoke('detect-whisper'),
  installWhisper: () => ipcRenderer.invoke('install-whisper'),
  downloadWhisperModel: (modelName) => ipcRenderer.invoke('download-whisper-model', modelName),
  onInstallProgress: (callback) => {
    const wrapped = (_event, line) => {
      try { callback(line); } catch (e) { console.error('onInstallProgress error:', e); }
    };
    ipcRenderer.on('install-progress', wrapped);
    return () => ipcRenderer.removeListener('install-progress', wrapped);
  },
  updateActiveSkill: (skill) => ipcRenderer.invoke('update-active-skill', skill),
  restartAppForStealth: () => ipcRenderer.invoke('restart-app-for-stealth'),
  closeWindow: () => ipcRenderer.invoke('close-window'),
  notifyMainWindowReady: () => {
    try {
      ipcRenderer.send('main-window-ready');
    } catch (error) {
      console.error('Error notifying main window ready:', error);
    }
  },
  quit: () => {
    try {
      ipcRenderer.send('quit-app');
    } catch (error) {
      console.error('Error in quit:', error);
    }
  },
  
  // LLM window specific methods
  expandLlmWindow: (contentMetrics) => ipcRenderer.invoke('expand-llm-window', contentMetrics),
  resizeLlmWindowForContent: (contentMetrics) => ipcRenderer.invoke('resize-llm-window-for-content', contentMetrics),

  // Clipboard helper for reliable copy actions
  copyToClipboard: (text) => {
    try {
      return ipcRenderer.invoke('copy-to-clipboard', String(text ?? ''));
    } catch (e) {
      console.error('copyToClipboard failed:', e);
      return false;
    }
  },
  
  // Display management
  listDisplays: () => ipcRenderer.invoke('list-displays'),
  captureArea: (options) => ipcRenderer.invoke('capture-area', options),
  
  // Event listeners
  onTranscriptionReceived: (callback) => ipcRenderer.on('transcription-received', callback),
  onInterimTranscription: (callback) => ipcRenderer.on('interim-transcription', callback),
  onSpeechStatus: (callback) => ipcRenderer.on('speech-status', callback),
  onSpeechError: (callback) => ipcRenderer.on('speech-error', callback),
  onSpeechAvailability: (callback) => ipcRenderer.on('speech-availability', callback),
  onSessionEvent: (callback) => ipcRenderer.on('session-event', callback),
  onSessionCleared: (callback) => ipcRenderer.on('session-cleared', callback),
  onOcrCompleted: (callback) => ipcRenderer.on('ocr-completed', callback),
  onOcrError: (callback) => ipcRenderer.on('ocr-error', callback),
  onLlmResponse: (callback) => ipcRenderer.on('llm-response', callback),
  onLlmError: (callback) => ipcRenderer.on('llm-error', callback),
  onTranscriptionLlmResponse: (callback) => ipcRenderer.on('transcription-llm-response', callback),
  onTranscriptionLlmResponseStart: (callback) => ipcRenderer.on('transcription-llm-response-start', callback),
  onTranscriptionLlmResponseChunk: (callback) => ipcRenderer.on('transcription-llm-response-chunk', callback),
  onOpenGeminiConfig: (callback) => ipcRenderer.on('open-gemini-config', callback),
  onDisplayLlmResponse: (callback) => ipcRenderer.on('display-llm-response', callback),
  onShowLoading: (callback) => ipcRenderer.on('show-loading', callback),
  onHideLoading: (callback) => ipcRenderer.on('hide-loading', callback),
  onSkillChanged: (callback) => ipcRenderer.on('skill-changed', callback),
  onInteractionModeChanged: (callback) => ipcRenderer.on('interaction-mode-changed', callback),
  onRecordingStarted: (callback) => ipcRenderer.on('recording-started', callback),
  onSystemAudioCaptureRequested: (callback) => ipcRenderer.on('system-audio-capture-requested', callback),
  onRecordingStopped: (callback) => ipcRenderer.on('recording-stopped', callback),
  onSpeechReadyForSubmit: (callback) => ipcRenderer.on('speech-ready-for-submit', callback),
  onAudioWorkflowState: (callback) => ipcRenderer.on('audio-workflow-state', callback),
  onProcessingCancelled: (callback) => ipcRenderer.on('processing-cancelled', callback),
  onCodingLanguageChanged: (callback) => ipcRenderer.on('coding-language-changed', callback),
  onMainWindowShown: (callback) => ipcRenderer.on('main-window-shown', callback),
  
  // Generic receive method
  receive: (channel, callback) => ipcRenderer.on(channel, callback),
  
  // Remove listeners
  removeAllListeners: (channel) => ipcRenderer.removeAllListeners(channel)
})

contextBridge.exposeInMainWorld('api', {
    send: (channel, data) => {
        let validChannels = [
            'close-settings',
            'quit-app',
            'save-settings',
            'toggle-recording',
            'toggle-interaction-mode',
            'update-skill',
            'window-loaded'
        ];
        if (validChannels.includes(channel)) {
            ipcRenderer.send(channel, data);
        } else {
            console.warn('Invalid IPC channel:', channel);
        }
    },
    receive: (channel, func) => {
        let validChannels = [
            'load-settings',
            'recording-state-changed',
            'interaction-mode-changed',
            'skill-updated',
            'update-skill',
            'recording-started',
            'recording-stopped'
        ];
        if (validChannels.includes(channel)) {
            ipcRenderer.on(channel, (event, ...args) => func(...args));
        }
    }
});
