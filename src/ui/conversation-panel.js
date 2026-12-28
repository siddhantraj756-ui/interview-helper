// Use electronAPI from preload script instead of direct require
      const whysperAPI = window.electronAPI;

      const chatMessages = document.getElementById('chatMessages');
      const recordingIndicator = document.getElementById('recordingIndicator');
      const messageInput = document.getElementById('messageInput');
      const sendButton = document.getElementById('sendButton');
      const micButton = document.getElementById('micButton');
      const cancelProcessButton = document.getElementById('cancelProcessButton');
      const chatContainer = document.getElementById('chatContainer');
      const listeningIndicator = document.getElementById('listeningIndicator');
      const listeningDuration = document.getElementById('listeningDuration');
      const interimOverlay = document.getElementById('interimOverlay');
      const clearHistoryBtn = document.getElementById('clearHistoryBtn');
      const activityStatus = document.getElementById('activityStatus');
      const connectionModeBadge = document.getElementById('connectionModeBadge');
      const clearHistoryDialog = document.getElementById('clearHistoryDialog');
      const cancelClearHistoryBtn = document.getElementById('cancelClearHistoryBtn');
      const confirmClearHistoryBtn = document.getElementById('confirmClearHistoryBtn');

      let isRecording = false;
      let isProcessing = false;
      let isCancelling = false;
      let accountManaged = false;
      let activeSpeechMode = 'local'; // cloud | local
      let activeResponseMode = 'byok'; // managed | byok
      let isCaptureStarting = false;
      let isCaptureStopping = false;
      let isCapturePreparing = false;
      let isInteractive = true;
      let listeningStartTime = null;
      let listeningTimer = null;
      let speechAvailable = false;
      let chatSubmissionPending = false;
      let startListeningAfterSubmission = false;
      let lastSubmittedQuestion = '';
      let activeRequestId = null;
      let minAcceptedGeneration = 0;
      let workflowState = 'idle';
      const streamingMessages = new Map();
      const reportedFirstRender = new Set();

      // Chat persistence and deduplication
      const CHAT_HISTORY_KEY = 'opencluely_chat_history_v1';
      let chatHistory = [];
      const recentResponseHashes = new Set();
      const RECENT_HASH_LIMIT = 50;

      function hashString(str) {
        try {
          let h = 2166136261 >>> 0; // FNV-1a
          for (let i = 0; i < str.length; i++) {
            h ^= str.charCodeAt(i);
            h = Math.imul(h, 16777619);
          }
          return (h >>> 0).toString(16);
        } catch (_) {
          return String(str?.length || 0);
        }
      }

      function saveHistory() {
        try {
          localStorage.setItem(CHAT_HISTORY_KEY, JSON.stringify(chatHistory.slice(-500)));
        } catch (e) {
          console.warn('Failed to save history', e);
        }
      }

      function loadHistory() {
        try {
          const raw = localStorage.getItem(CHAT_HISTORY_KEY);
          if (!raw) return;
          const items = JSON.parse(raw);
          if (Array.isArray(items)) {
            chatHistory = items;
            // Render
            items.forEach(item => {
              if (item.kind === 'message') {
                addMessage(item.text, item.type, true);
              } else if (item.kind === 'snippet') {
                addCodeSnippet(item.language, item.code, true);
              }
            });
          }
        } catch (e) {
          console.warn('Failed to load history', e);
        }
      }

      function clearChatHistory() {
        chatHistory = [];
        saveHistory();
        // Clear DOM
        if (chatMessages) chatMessages.innerHTML = '';
      }

      function applyMicVisibility() {
        if (micButton) {
          micButton.style.display = speechAvailable ? '' : 'none';
        }
      }
      
      async function initSpeechAvailability() {
        try {
          if (window.electronAPI && window.electronAPI.getSpeechAvailability) {
            speechAvailable = await window.electronAPI.getSpeechAvailability();
            applyMicVisibility();
          }
        } catch (e) {
          speechAvailable = false;
          applyMicVisibility();
        }
      }
      
      // Listen for availability changes
      if (whysperAPI && whysperAPI.onSpeechAvailability) {
        whysperAPI.onSpeechAvailability((event, data) => {
          speechAvailable = !!(data && data.available);
          applyMicVisibility();
        });
      }
      
      if (whysperAPI && whysperAPI.onShowLoading) {
        whysperAPI.onShowLoading(showThinkingIndicator);
      }

      if (whysperAPI && whysperAPI.onHideLoading) {
        whysperAPI.onHideLoading(() => {
          hideThinkingIndicator();
          setProcessing(false);
        });
      }

      // Also capture generic LLM responses (from OCR/screenshot flows)
      if (whysperAPI && whysperAPI.onLlmResponse) {
        whysperAPI.onLlmResponse((event, data) => {
          if (isStaleUiEvent(data) || isStaleUiEvent(data?.metadata)) return;
          try { hideThinkingIndicator(); } catch (_) {}
          setProcessing(false);
          if (data && data.response) {
            lastSubmittedQuestion = '';
            const messageId = data.messageId || (data.metadata && data.metadata.messageId);
            const finalized = finalizeStreamingResponse(messageId, data.response, data.metadata);
            if (!finalized) renderAssistantResponse(data.response, data.metadata);
            reportFirstResponseRendered(data.metadata && data.metadata.requestId);
          }
        });
      }

      if (whysperAPI && whysperAPI.onOcrError) {
        whysperAPI.onOcrError((_event, data) => {
          try { hideThinkingIndicator(); } catch (_) {}
          setProcessing(false);
          if (data?.error) {
            const text = String(data.error);
            const id = typeof data.requestId === 'string' ? data.requestId.trim() : '';
            addMessage(id && !/\bRef:\s*/i.test(text) ? `${text} (Ref: ${id})` : text, 'error');
          }
        });
      }

      if (whysperAPI && whysperAPI.onProcessingCancelled) {
        whysperAPI.onProcessingCancelled((_event, data) => {
          if (data?.generation != null) {
            minAcceptedGeneration = Number(data.generation);
          } else if (data?.cancelledGeneration != null) {
            minAcceptedGeneration = Number(data.cancelledGeneration) + 1;
          }
          if (data?.cancelledMessageId) {
            removeStreamingMessage(data.cancelledMessageId);
          }
          resetToIdleAfterCancel();
          isCancelling = false;
          updateActivityStatus();
        });
      }

      // Clear on session-cleared from main
      if (whysperAPI && whysperAPI.onSessionCleared) {
        whysperAPI.onSessionCleared(() => {
          clearChatHistory();
        });
      }

      if (whysperAPI && whysperAPI.onAudioWorkflowState) {
        whysperAPI.onAudioWorkflowState((_event, data) => {
          if (!data || !data.state) return;
          workflowState = data.state;
          if (micButton) micButton.dataset.workflowState = workflowState;
        });
      }

      // Initialize availability and history
      loadHistory();
      initSpeechAvailability();
      void refreshAccountMode();

      // If the user scrolls away from the bottom, stop fighting their position.
      let userReadingPinned = false;
      let scrollRestoreRaf = null;
      let pendingScrollTop = null;
      if (chatMessages) {
        chatMessages.addEventListener('scroll', () => {
          const distanceFromBottom = chatMessages.scrollHeight - chatMessages.scrollTop - chatMessages.clientHeight;
          userReadingPinned = distanceFromBottom > 96;
        }, { passive: true });
      }

      function preserveChatScrollPosition(update) {
        if (!chatMessages) {
          update();
          return;
        }
        // Near the bottom: let natural growth happen (no forced scroll jumps).
        if (!userReadingPinned) {
          update();
          return;
        }
        const scrollTop = chatMessages.scrollTop;
        update();
        pendingScrollTop = scrollTop;
        if (scrollRestoreRaf) return;
        scrollRestoreRaf = requestAnimationFrame(() => {
          scrollRestoreRaf = null;
          if (pendingScrollTop == null || !chatMessages) return;
          chatMessages.scrollTop = pendingScrollTop;
          pendingScrollTop = null;
        });
      }

      function revealMessageStart(el) {
        if (!chatMessages || !el || userReadingPinned) return;
        // Only jump for a new answer when the user is already following the feed.
        const containerRect = chatMessages.getBoundingClientRect();
        const elRect = el.getBoundingClientRect();
        const delta = elRect.top - containerRect.top - 12;
        chatMessages.scrollTop += delta;
      }

      function resolveModeLabel(mode) {
        if (mode === 'managed' || mode === 'managed-cloud-speech' || mode === 'cloud') return 'managed';
        if (mode === 'byok' || mode === 'local' || mode === 'local-fallback') return 'byok';
        return accountManaged ? 'managed' : 'byok';
      }

      function modeChipHtml(mode) {
        const resolved = resolveModeLabel(mode);
        const label = resolved === 'managed' ? 'Managed' : 'BYOK';
        return `<span class="message-mode-chip ${resolved}">${label}</span>`;
      }

      function currentSpeechModeLabel() {
        return activeSpeechMode === 'cloud' ? 'Cloud' : 'Local';
      }

      function setConnectionModeBadge(mode, { speech = false } = {}) {
        if (!connectionModeBadge) return;
        if (sessionMode === 'selected') {
          connectionModeBadge.dataset.mode = 'selected';
          connectionModeBadge.textContent = 'Managed · Start session';
          return;
        }
        if (sessionMode === 'blocked') {
          connectionModeBadge.dataset.mode = 'blocked';
          connectionModeBadge.textContent = 'Managed off';
          return;
        }
        const resolved = sessionMode === 'managed' ? 'managed' : resolveModeLabel(mode);
        const listeningNow = speech || isRecording || isCaptureStarting || isCapturePreparing;
        connectionModeBadge.dataset.mode = resolved;
        connectionModeBadge.dataset.speechMode = listeningNow ? activeSpeechMode : '';
        if (listeningNow) {
          const micTag = activeSpeechMode === 'cloud' ? 'Cloud listening' : 'Local listening';
          if (resolved === 'managed') {
            connectionModeBadge.textContent = `Managed · ${micTag}`;
          } else {
            connectionModeBadge.textContent = `BYOK · ${micTag}`;
          }
          // No native title tooltips — they appear in screen shares.
        } else if (isProcessing) {
          connectionModeBadge.textContent = resolved === 'managed' ? 'Managed · Answering' : 'BYOK · Answering';
        } else {
          connectionModeBadge.textContent = resolved === 'managed' ? 'Managed' : 'BYOK';
        }
        connectionModeBadge.removeAttribute('title');
      }

      let sessionMode;
      window.addEventListener('usage-mode', ({ detail }) => {
        if (sessionMode === detail) return;
        sessionMode = detail;
        accountManaged = detail === 'managed';
        activeResponseMode = accountManaged ? 'managed' : 'byok';
        setConnectionModeBadge(activeResponseMode, { speech: isRecording });
        if (detail === 'blocked' && connectionModeBadge) connectionModeBadge.textContent = 'Managed off';
      });

      async function refreshAccountMode({ retry = true } = {}) {
        try {
          if (!whysperAPI?.authGetStatus) {
            accountManaged = false;
            activeResponseMode = 'byok';
            setConnectionModeBadge('byok');
            return;
          }
          const status = await whysperAPI.authGetStatus();
          let entitlements = status?.user?.entitlements || {};
          let access = null;
          // Prefer dedicated entitlement probe when /me user payload is missing.
          if ((!status?.user || entitlements.managedAi == null) && whysperAPI.authGetManagedAccess) {
            access = await whysperAPI.authGetManagedAccess().catch(() => null);
            if (access?.entitled) {
              entitlements = { ...entitlements, managedAi: true, ...(access.user?.entitlements || {}) };
            } else if (access && access.entitled === false && status?.user) {
              entitlements = { ...entitlements, managedAi: false };
            }
          }
          if (status?.needsReauth || access?.needsReauth) {
            accountManaged = false;
            activeSpeechMode = 'local';
            activeResponseMode = 'byok';
            setConnectionModeBadge('byok', { speech: isRecording });
            return;
          }
          const managed = sessionMode === 'managed' || (status?.preference !== 'personal' && !!(
            entitlements.managedAi
            || entitlements.complimentary
            || entitlements.managedSpeech
          ));
          if (status?.user || entitlements.managedAi) {
            accountManaged = managed;
          } else if (status?.sessionPresent || status?.loggedIn) {
            // Keep prior Managed if session exists but /me is briefly unavailable.
            accountManaged = accountManaged || managed;
            if (retry && !accountManaged) {
              setTimeout(() => void refreshAccountMode({ retry: false }), 1500);
            }
          } else if (!status?.loggedIn && !status?.sessionPresent) {
            accountManaged = false;
          }
          activeResponseMode = accountManaged ? 'managed' : 'byok';
          setConnectionModeBadge(activeResponseMode, { speech: isRecording });
          if (accountManaged && whysperAPI.prefetchCloudSpeechStatus) {
            void whysperAPI.prefetchCloudSpeechStatus();
          }
        } catch (_) {
          setConnectionModeBadge(accountManaged ? 'managed' : 'byok');
          if (retry) setTimeout(() => void refreshAccountMode({ retry: false }), 1500);
        }
      }

      // Basic message function with markdown support for assistant messages
      function addMessage(text, type = 'user', skipPersist = false) {
        if (!chatMessages) {
          console.error('Chat messages element not found!');
          return;
        }

        const messageDiv = document.createElement('div');
        messageDiv.className = `message ${type}`;

        const timeDiv = document.createElement('div');
        timeDiv.className = 'message-time';
        timeDiv.textContent = new Date().toLocaleTimeString();

        const textDiv = document.createElement('div');
        textDiv.className = 'message-text';
        
        // Format assistant messages as markdown
        if (type === 'assistant') {
          textDiv.innerHTML = formatMarkdown(text);
          if (window.renderMathInElement) window.renderMathInElement(textDiv);
        } else {
          textDiv.textContent = text;
        }

        messageDiv.appendChild(timeDiv);
        messageDiv.appendChild(textDiv);

        // Chronological feed (question then answer), like ChatGPT.
        chatMessages.appendChild(messageDiv);

        if (!skipPersist) {
          chatHistory.push({ kind: 'message', type, text });
          saveHistory();
        }
        return messageDiv;
      }

      // Markdown formatter using markdown.js library
      function formatMarkdown(text) {
        if (!text) return '';
        
        try {
          if (typeof markdown !== 'undefined' && markdown.toHTML) {
            return markdown.toHTML(text);
          } else {
            console.warn('Markdown library not loaded, falling back to basic formatting');
            return text
              .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
              .replace(/\*(.+?)\*/g, '<em>$1</em>')
              .replace(/`(.+?)`/g, '<code>$1</code>')
              .replace(/\n/g, '<br>');
          }
        } catch (error) {
          console.error('Markdown parsing failed:', error);
          return text.replace(/\n/g, '<br>');
        }
      }

      // Show thinking indicator
      function showThinkingIndicator() {
        setProcessing(true);
        if (document.getElementById('thinking-indicator')) return;
        const thinkingDiv = document.createElement('div');
        thinkingDiv.className = 'message assistant thinking';
        thinkingDiv.id = 'thinking-indicator';

        const timeDiv = document.createElement('div');
        timeDiv.className = 'message-time';
        timeDiv.textContent = new Date().toLocaleTimeString();

        const textDiv = document.createElement('div');
        textDiv.className = 'message-text thinking-dots';
        textDiv.innerHTML = '<span class="dot">•</span><span class="dot">•</span><span class="dot">•</span>';

        thinkingDiv.appendChild(timeDiv);
        thinkingDiv.appendChild(textDiv);

        chatMessages.appendChild(thinkingDiv);
        revealMessageStart(thinkingDiv);
      }

      // Hide thinking indicator
      function hideThinkingIndicator() {
        const thinkingIndicator = document.getElementById('thinking-indicator');
        if (thinkingIndicator) {
          preserveChatScrollPosition(() => thinkingIndicator.remove());
        }
      }

      // Minimalist Listening Animation Functions
      function showListeningAnimation() {
        if (listeningIndicator) {
          listeningIndicator.classList.add('active');

          // Start timer
          listeningStartTime = Date.now();
          listeningTimer = setInterval(() => {
            if (listeningStartTime && listeningDuration) {
              const elapsed = Math.floor((Date.now() - listeningStartTime) / 1000);
              listeningDuration.textContent = `${elapsed}s`;
            }
          }, 1000);
        }
      }

      function hideListeningAnimation() {
        if (listeningIndicator) {
          listeningIndicator.classList.remove('active');
        }

        // Hide interim overlay
        if (interimOverlay) {
          interimOverlay.classList.remove('active');
        }

        // Clear timer
        if (listeningTimer) {
          clearInterval(listeningTimer);
          listeningTimer = null;
        }

        listeningStartTime = null;
      }

      function isBusyWorkflow() {
        return !!(
          isRecording
          || isProcessing
          || isCaptureStarting
          || isCapturePreparing
          || isCaptureStopping
          || chatSubmissionPending
          || isCancelling
          || streamingMessages.size > 0
        );
      }

      function updateCancelButtonVisibility() {
        if (!cancelProcessButton) return;
        const show = isBusyWorkflow();
        cancelProcessButton.hidden = !show;
        cancelProcessButton.classList.toggle('is-visible', show);
        cancelProcessButton.disabled = isCancelling;
        const icon = cancelProcessButton.querySelector('i');
        if (icon) {
          icon.className = isCancelling ? 'fas fa-spinner' : 'fas fa-times';
        }
        cancelProcessButton.removeAttribute('title');
        cancelProcessButton.setAttribute(
          'aria-label',
          isCancelling ? 'Cancelling…' : 'Cancel current process'
        );
      }

      function updateActivityStatus() {
        if (!activityStatus) return;
        const startingListen = !isRecording && (isCaptureStarting || isCapturePreparing);
        const state = isCancelling
          ? 'processing'
          : (isRecording || startingListen)
            ? 'listening'
            : isProcessing
              ? 'processing'
              : 'stopped';
        const speechLabel = currentSpeechModeLabel();
        const labels = {
          listening: startingListen
            ? `Starting · ${speechLabel}`
            : `${speechLabel} listening`,
          processing: isCancelling ? 'Cancelling' : 'Processing',
          stopped: 'Stopped'
        };
        activityStatus.dataset.state = state;
        activityStatus.dataset.speechMode = (isRecording || startingListen) ? activeSpeechMode : '';
        activityStatus.textContent = labels[state];
        setConnectionModeBadge(
          (isRecording || startingListen || activeSpeechMode === 'cloud')
            ? (accountManaged || activeSpeechMode === 'cloud' ? 'managed' : 'byok')
            : activeResponseMode,
          { speech: isRecording || startingListen }
        );
        updateCancelButtonVisibility();
      }

      function setProcessing(active) {
        isProcessing = active;
        updateActivityStatus();
      }

      function clearStreamingUi() {
        for (const messageId of [...streamingMessages.keys()]) {
          removeStreamingMessage(messageId);
        }
        try { hideThinkingIndicator(); } catch (_) {}
        showInterimText('');
      }

      function resetToIdleAfterCancel() {
        chatSubmissionPending = false;
        startListeningAfterSubmission = false;
        isProcessing = false;
        isCapturePreparing = false;
        isCaptureStarting = false;
        isCaptureStopping = false;
        isRecording = false;
        activeRequestId = null;
        lastSubmittedQuestion = '';
        clearStreamingUi();
        if (micButton) {
          micButton.disabled = false;
          micButton.classList.remove('recording');
          micButton.setAttribute('aria-pressed', 'false');
        }
        if (recordingIndicator) recordingIndicator.style.display = 'none';
        hideListeningAnimation();
        updateActivityStatus();
      }

      async function cancelCurrentProcess() {
        if (isCancelling || !isBusyWorkflow()) return;
        if (!whysperAPI?.cancelActiveProcessing) {
          addMessage('Cancel is unavailable in this build.', 'error');
          return;
        }
        isCancelling = true;
        updateActivityStatus();
        clearStreamingUi();
        try {
          const result = await whysperAPI.cancelActiveProcessing();
          if (result?.generation != null) {
            minAcceptedGeneration = Number(result.generation);
          } else if (result?.cancelledGeneration != null) {
            minAcceptedGeneration = Number(result.cancelledGeneration) + 1;
          }
          resetToIdleAfterCancel();
          addMessage('Processing cancelled. Ready for a new question.', 'system');
        } catch (error) {
          addMessage(`Cancel failed: ${error.message || error}`, 'error');
          resetToIdleAfterCancel();
        } finally {
          isCancelling = false;
          updateActivityStatus();
        }
      }

      function isStaleUiEvent(data = {}) {
        if (data?.generation == null) return false;
        return Number(data.generation) < minAcceptedGeneration;
      }

      function showInterimText(text) {
        if (!interimOverlay) return;

        if (text && text.trim()) {
          interimOverlay.textContent = text;
          interimOverlay.classList.add('active');
        } else {
          interimOverlay.classList.remove('active');
        }
      }

      // Recording Event Handlers
      function handleRecordingStarted() {
        isRecording = true;
        isCaptureStarting = false;
        updateActivityStatus();

        if (recordingIndicator) {
          recordingIndicator.style.display = 'block';
        }
        if (micButton) {
          micButton.classList.add('recording');
          micButton.setAttribute('aria-pressed', 'true');
        }

        showListeningAnimation();
      }

      function handleRecordingStopped() {
        isRecording = false;
        isCaptureStarting = false;
        updateActivityStatus();

        if (recordingIndicator) {
          recordingIndicator.style.display = 'none';
        }
        if (micButton) {
          micButton.classList.remove('recording');
          micButton.setAttribute('aria-pressed', 'false');
        }

        hideListeningAnimation();
      }

      function resetCaptureFlags() {
        isCapturePreparing = false;
        isCaptureStarting = false;
        isCaptureStopping = false;
        isRecording = false;
        activeRequestId = null;
        if (micButton) {
          micButton.disabled = false;
          micButton.classList.remove('recording');
          micButton.setAttribute('aria-pressed', 'false');
        }
        if (recordingIndicator) recordingIndicator.style.display = 'none';
        hideListeningAnimation();
        updateActivityStatus();
      }

      async function stopCapture({ flush = true, waitMs = 2500 } = {}) {
        if (isCaptureStopping) return;
        isCaptureStopping = true;
        // Unlock UI immediately — never leave the mic gated on cloud flush/LLM.
        handleRecordingStopped();
        const requestId = activeRequestId;
        activeRequestId = null;
        if (micButton) micButton.disabled = false;
        try {
          const status = await whysperAPI.stopSpeechRecognition({
            flush,
            waitMs,
            requestId,
          });
          if (!status || !status.isRecording) handleRecordingStopped();
        } catch (error) {
          console.warn('stopCapture failed', error);
          handleRecordingStopped();
        } finally {
          isCaptureStopping = false;
          isCaptureStarting = false;
          isCapturePreparing = false;
          if (micButton) micButton.disabled = false;
        }
      }

      async function startCapture() {
        if (isCapturePreparing || isCaptureStarting || isRecording || isCaptureStopping) {
          // If a previous stop left flags stuck, recover instead of silently no-oping.
          if (isCaptureStopping && !isRecording && !isCaptureStarting) {
            isCaptureStopping = false;
          } else {
            return;
          }
        }
        if (!whysperAPI.discardPendingSpeechTranscripts) {
          addMessage('Speech transcript cleanup is unavailable.', 'error');
          return;
        }

        isCapturePreparing = true;
        let startWatchdog = null;
        try {
          await whysperAPI.discardPendingSpeechTranscripts();
          activeRequestId = crypto.randomUUID();
          isCaptureStarting = true;
          // Optimistic UI so the badge/mic update immediately (cloud session setup can take ~1s).
          // Prefer showing Cloud when managed access is known; otherwise keep last known mode.
          if (accountManaged) {
            activeSpeechMode = 'cloud';
            activeResponseMode = 'managed';
          }
          if (micButton) {
            micButton.classList.add('recording');
            micButton.setAttribute('aria-pressed', 'true');
          }
          updateActivityStatus(); // shows "Starting · Cloud/Local" until mode is confirmed
          startWatchdog = setTimeout(() => {
            if (isCaptureStarting && !isRecording) {
              console.warn('Mic start watchdog: clearing stuck starting state');
              isCaptureStarting = false;
              isCapturePreparing = false;
              handleRecordingStopped();
              activeRequestId = null;
              addMessage('Listening did not start. Tap the mic to try again.', 'error');
            }
          }, 12000);
          const status = await whysperAPI.startSpeechRecognition(activeRequestId);
          if (status?.mode === 'cloud') {
            activeSpeechMode = 'cloud';
            activeResponseMode = 'managed';
          } else {
            activeSpeechMode = 'local';
            activeResponseMode = accountManaged ? 'managed' : 'byok';
          }
          updateActivityStatus();
          if (status && status.isRecording) {
            // Backend is live; if renderer capture is slightly behind, still allow stop.
            // recording-started will clear isCaptureStarting when audio is ready.
          } else if (status && !status.isRecording) {
            isCaptureStarting = false;
            handleRecordingStopped();
            activeRequestId = null;
          }
        } catch (error) {
          addMessage(`Speech recognition error: ${error.message || error}`, 'error');
          isCaptureStarting = false;
          handleRecordingStopped();
          activeRequestId = null;
        } finally {
          if (startWatchdog) clearTimeout(startWatchdog);
          isCapturePreparing = false;
        }
      }

      function handleTranscription(text) {
        if (text && typeof text === 'string' && text.trim().length > 0) {
          showInterimText('');
          addMessage(text.trim(), 'transcription');
        } else {
          console.warn('Invalid or empty transcription text - ignoring:', text);
        }
      }

      // Helpers to capture AI response into chat (text + snippets)
      function extractCodeBlocks(text) {
        if (!text) return [];
        const blocks = [];
        const regex = /(```|~~~)([^\n]*)\n([\s\S]*?)\1/g; // supports ```lang and ~~~lang
        let match;
        while ((match = regex.exec(text)) !== null) {
          const info = (match[2] || '').trim();
          const langToken = info.split(/\s+/)[0] || 'text';
          blocks.push({ language: langToken, code: match[3], fullMatch: match[0] });
        }
        return blocks;
      }
      function stripCodeBlocks(text, blocks) {
        let result = text || '';
        blocks.forEach(b => { result = result.replace(b.fullMatch, ''); });
        return result.replace(/\n\s*\n\s*\n/g, '\n\n').trim();
      }
      function escapeHtml(str) {
        const div = document.createElement('div');
        div.textContent = str ?? '';
        return div.innerHTML;
      }
      function attachCopy(btn, codeText) {
        if (!btn) return;
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          try {
            let ok = false;
            if (window.electronAPI && typeof window.electronAPI.copyToClipboard === 'function') {
              ok = await window.electronAPI.copyToClipboard(codeText);
            }
            if (!ok) {
              if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(codeText);
                ok = true;
              } else {
                const ta = document.createElement('textarea');
                ta.value = codeText;
                document.body.appendChild(ta);
                ta.select();
                document.execCommand('copy');
                ta.remove();
                ok = true;
              }
            }
            if (ok) {
              btn.classList.add('copied');
              const original = btn.textContent;
              btn.textContent = 'Copied';
              setTimeout(() => { btn.classList.remove('copied'); btn.textContent = original || 'Copy'; }, 1200);
            }
          } catch (err) {
            console.warn('Copy failed', err);
          }
        });
      }
      function addCodeSnippet(language, code, skipPersist = false) {
        if (!chatMessages) return;
        const messageDiv = document.createElement('div');
        messageDiv.className = 'message assistant';
        const timeDiv = document.createElement('div');
        timeDiv.className = 'message-time';
        timeDiv.textContent = new Date().toLocaleTimeString();
        const textDiv = document.createElement('div');
        textDiv.className = 'message-text';

        const lang = (language || 'text').toLowerCase();
        const pre = document.createElement('pre');
        const codeEl = document.createElement('code');
        codeEl.className = `language-${lang}`;
        codeEl.innerHTML = escapeHtml(code || '');

        const copyBtn = document.createElement('button');
        copyBtn.className = 'copy-btn';
        copyBtn.textContent = 'Copy';
        attachCopy(copyBtn, code || '');

        pre.appendChild(copyBtn);
        pre.appendChild(codeEl);
        
        const label = document.createElement('div');
        label.style.cssText = 'font-size:1rem;color:rgba(255,255,255,0.8);margin-bottom:6px;';
        label.textContent = `Snippet: ${lang.toUpperCase()}`;

        textDiv.appendChild(label);
        textDiv.appendChild(pre);

        messageDiv.appendChild(timeDiv);
        messageDiv.appendChild(textDiv);
        preserveChatScrollPosition(() => chatMessages.appendChild(messageDiv));

        try { if (window.Prism && Prism.highlightElement) { Prism.highlightElement(codeEl); } } catch (_) {}

        if (!skipPersist) {
          chatHistory.push({ kind: 'snippet', language: lang, code: code || '' });
          saveHistory();
        }
        return messageDiv;
      }
      function renderAssistantResponse(response, metadata = {}) {
        if (!response || typeof response !== 'string') return;
        // Deduplication: avoid processing the same response twice
        const normalized = response.trim();
        const h = hashString(normalized);
        if (recentResponseHashes.has(h)) return;
        recentResponseHashes.add(h);
        if (recentResponseHashes.size > RECENT_HASH_LIMIT) {
          const first = recentResponseHashes.values().next().value;
          recentResponseHashes.delete(first);
        }

        const mode = resolveModeLabel(metadata.mode || metadata.source || activeResponseMode);
        activeResponseMode = mode;
        setConnectionModeBadge(mode);

        const timing = [];
        timing.push(mode === 'managed' ? 'Mode: Managed' : 'Mode: BYOK');
        if (metadata.source === 'cloud-speech' || metadata.mode === 'managed-cloud-speech') {
          timing.push('Speech: Cloud');
        }
        if (metadata.transcriptionProcessingMs != null) timing.push(`Transcription ${(metadata.transcriptionProcessingMs / 1000).toFixed(1)}s`);
        if (metadata.provider) timing.push(metadata.provider);
        if (metadata.model) timing.push(metadata.model);
        if (metadata.processingTime != null) timing.push(`LLM ${(metadata.processingTime / 1000).toFixed(1)}s`);
        if (metadata.timeToFirstTokenMs != null) timing.push(`First token ${(metadata.timeToFirstTokenMs / 1000).toFixed(1)}s`);
        if (timing.length) addMessage(timing.join(' · '), 'system');

        const blocks = extractCodeBlocks(response);
        const textOnly = stripCodeBlocks(response, blocks);
        // Keep chronological order; do not jump scroll while finalizing.
        preserveChatScrollPosition(() => {
          if (textOnly && textOnly.trim().length) {
            const msg = addMessage(textOnly, 'assistant');
            const timeEl = msg?.querySelector('.message-time');
            if (timeEl) timeEl.insertAdjacentHTML('beforeend', modeChipHtml(mode));
          }
          blocks.forEach(b => addCodeSnippet(b.language, b.code));
        });
      }

      // Basic IPC Event Listeners - simplified
      
      // Listen for transcription events
      if (whysperAPI) {
        whysperAPI.onTranscriptionReceived((event, data) => {
          if (data && data.text) {
            handleTranscription(data.text);
          } else {
            console.warn('Invalid transcription data received:', data);
          }
        });

        whysperAPI.onInterimTranscription((event, data) => {
          if (data && (data.final || !data.text)) {
            showInterimText('');
          } else if (data && data.text) {
            showInterimText(data.text);
          }
        });

        // Listen for speech status
        whysperAPI.onSpeechStatus((event, data) => {
          if (data && data.status) {
            if (data.mode === 'cloud' || data.mode === 'managed-cloud') {
              activeSpeechMode = 'cloud';
              activeResponseMode = 'managed';
            } else if (data.mode === 'local' || data.mode === 'local-fallback') {
              activeSpeechMode = 'local';
            }
            const status = data.status.toLowerCase();
            if (status.includes('stopped') || status.includes('ended')) {
              // A denied or silent capture can finish without starting an answer.
              if (!streamingMessages.size && !document.getElementById('thinking-indicator')) {
                isProcessing = false;
              }
              handleRecordingStopped();
            } else if (
              status.includes('started')
              || status === 'recording'
              || status.includes('listening')
            ) {
              handleRecordingStarted();
            } else if (status.includes('processing') || status.includes('transcribing')) {
              setProcessing(true);
            } else if (!status.includes('waiting for system audio')) {
              addMessage(data.status, 'system');
            }
            updateActivityStatus();
          }
        });

        function withUiSupportRef(message, requestId) {
          const text = String(message || '').trim();
          const id = typeof requestId === 'string' ? requestId.trim() : '';
          if (!text) return id ? `Ref: ${id}` : '';
          if (!id || /\bRef:\s*/i.test(text)) return text;
          return `${text} (Ref: ${id})`;
        }

        // Listen for speech errors
        whysperAPI.onSpeechError((event, data) => {
          if (data && data.error) {
            setProcessing(false);
            const shown = withUiSupportRef(data.error, data.requestId);
            if (data.mode === 'local-fallback') {
              activeSpeechMode = 'local';
              addMessage(shown, 'system');
            } else {
              if (data.requestId === activeRequestId) activeRequestId = null;
              addMessage(shown, 'error');
            }
            isCaptureStarting = false;
            isCaptureStopping = false;
            handleRecordingStopped();
            updateActivityStatus();
          }
        });

        if (whysperAPI.onLlmError) {
          whysperAPI.onLlmError((event, data) => {
            if (isStaleUiEvent(data)) return;
            hideThinkingIndicator();
            setProcessing(false);
            if (data && data.error) {
              const raw = String(data.error);
              const friendly = /session expired|log in again|AUTH_REQUIRED/i.test(raw)
                ? 'Session expired. Please log in again.'
                : /API_UNREACHABLE|API is unreachable|Cannot reach API|ECONNREFUSED|ETIMEDOUT/i.test(raw)
                  ? 'Managed AI API is unreachable. Check your network, or wait ~30s for the server to wake up, then try again.'
                  : raw;
              addMessage(`LLM Error: ${withUiSupportRef(friendly, data.requestId)}`, 'error');
              removeStreamingMessagesForRequest(data.requestId);
              if (lastSubmittedQuestion && !messageInput.value.trim()) {
                messageInput.value = lastSubmittedQuestion;
                autoGrow(messageInput);
              }
              lastSubmittedQuestion = '';
            }
          });
        }

        // Listen for other events
        whysperAPI.onRecordingStarted(() => {
          isCaptureStarting = false;
          handleRecordingStarted();
        });

        whysperAPI.onRecordingStopped(() => {
          isCaptureStarting = false;
          handleRecordingStopped();
        });

        whysperAPI.onSystemAudioCaptureRequested((_event, data) => {
          // Keyboard starts bypass startCapture(). Follow the actual provider,
          // including a local fallback for a managed account.
          activeRequestId = data.requestId;
          activeSpeechMode = data.mode;
          isCaptureStarting = true;
          updateActivityStatus();
        });

        whysperAPI.onSpeechReadyForSubmit((_event, data) => {
          if (chatSubmissionPending || isRecording || isCaptureStarting || activeSpeechMode === 'cloud') return;
          // flushSpeechForSubmit waits for the last local transcription.
          void submitCurrentQuestion({ expectSpeech: true, requestId: data.requestId });
        });

        whysperAPI.onSessionCleared(() => {
          addMessage('Session memory has been cleared', 'system');
        });

        // Replace transcription LLM handler to store text + snippets
        whysperAPI.onTranscriptionLlmResponse((event, data) => {
          if (isStaleUiEvent(data) || isStaleUiEvent(data?.metadata)) return;
          setProcessing(false);
          if (data && data.response) {
            try { hideThinkingIndicator(); } catch (_) {}
            lastSubmittedQuestion = '';
            // Finalize the streaming bubble in place so scroll position does not jump.
            const finalized = finalizeStreamingResponse(data.messageId, data.response, data.metadata);
            if (!finalized) renderAssistantResponse(data.response, data.metadata);
            reportFirstResponseRendered(data.requestId || (data.metadata && data.metadata.requestId));
          }
        });

        if (whysperAPI.onTranscriptionLlmResponseStart) {
          whysperAPI.onTranscriptionLlmResponseStart((_event, data) => {
            if (!data || !data.messageId) return;
            if (isStaleUiEvent(data)) return;
            setProcessing(true);
            hideThinkingIndicator();
            const mode = resolveModeLabel(data.mode || activeResponseMode);
            activeResponseMode = mode;
            setConnectionModeBadge(mode);
            const bubble = document.createElement('div');
            bubble.className = 'message assistant streaming-response';
            const time = document.createElement('div');
            time.className = 'message-time';
            time.textContent = new Date().toLocaleTimeString();
            time.insertAdjacentHTML('beforeend', modeChipHtml(mode));
            const body = document.createElement('div');
            body.className = 'message-text';
            body.textContent = '';
            bubble.append(time, body);
            chatMessages.appendChild(bubble);
            // Pin to the start of this answer; later chunks must not scroll away.
            revealMessageStart(bubble);
            streamingMessages.set(data.messageId, {
              bubble,
              body,
              requestId: data.requestId,
              generation: data.generation,
              firstDelta: false,
            });
          });
        }

        if (whysperAPI.onTranscriptionLlmResponseChunk) {
          whysperAPI.onTranscriptionLlmResponseChunk((_event, data) => {
            if (isStaleUiEvent(data)) return;
            const stream = data && streamingMessages.get(data.messageId);
            if (!stream) return;
            if (data.reset) {
              preserveChatScrollPosition(() => {
                stream.body.textContent = '';
                stream.firstDelta = false;
              });
              return;
            }
            const delta = typeof data.delta === 'string' ? data.delta : '';
            if (!delta) return;
            stream.pendingText = (stream.pendingText || stream.body.textContent || '') + delta;
            if (!stream.deltaRaf) {
              stream.deltaRaf = requestAnimationFrame(() => {
                stream.deltaRaf = null;
                const nextText = stream.pendingText || '';
                preserveChatScrollPosition(() => {
                  stream.body.textContent = nextText;
                });
              });
            }
            if (!stream.firstDelta) {
              stream.firstDelta = true;
              reportFirstResponseRendered(stream.requestId);
            }
          });
        }

        if (whysperAPI.onAuthChanged) {
          whysperAPI.onAuthChanged((payload) => {
            if (payload?.sessionExpired || payload?.loggedOut) {
              accountManaged = false;
              activeSpeechMode = 'local';
              activeResponseMode = 'byok';
              setConnectionModeBadge('byok', { speech: isRecording });
              if (payload?.sessionExpired && payload?.error) {
                addMessage(payload.error, 'system');
              }
            } else if (payload?.success && payload?.user) {
              const entitlements = payload.user.entitlements || {};
              accountManaged = !!(
                entitlements.managedAi
                || entitlements.complimentary
                || entitlements.managedSpeech
              );
              activeResponseMode = accountManaged ? 'managed' : 'byok';
              setConnectionModeBadge(activeResponseMode, { speech: isRecording });
            }
            void refreshAccountMode();
          });
        }
      }

      function finalizeStreamingResponse(messageId, response, metadata = {}) {
        if (!messageId || !response) return false;
        const stream = streamingMessages.get(messageId);
        if (!stream) return false;

        const normalized = String(response).trim();
        const h = hashString(normalized);
        if (recentResponseHashes.has(h)) {
          removeStreamingMessage(messageId);
          return true;
        }
        recentResponseHashes.add(h);
        if (recentResponseHashes.size > RECENT_HASH_LIMIT) {
          const first = recentResponseHashes.values().next().value;
          recentResponseHashes.delete(first);
        }

        const mode = resolveModeLabel(metadata.mode || metadata.source || activeResponseMode);
        activeResponseMode = mode;
        setConnectionModeBadge(mode);
        if (mode === 'managed') accountManaged = true;

        const blocks = extractCodeBlocks(response);
        const textOnly = stripCodeBlocks(response, blocks);

        preserveChatScrollPosition(() => {
          stream.bubble.classList.remove('streaming-response');
          const timeEl = stream.bubble.querySelector('.message-time');
          if (timeEl && !timeEl.querySelector('.message-mode-chip')) {
            timeEl.insertAdjacentHTML('beforeend', modeChipHtml(mode));
          }
          if (textOnly && textOnly.trim()) {
            stream.body.innerHTML = formatMarkdown(textOnly);
            try { if (window.renderMathInElement) window.renderMathInElement(stream.body); } catch (_) {}
          } else {
            stream.body.textContent = '';
          }
          blocks.forEach((b) => {
            // Append snippets after this bubble without resetting scroll.
            addCodeSnippet(b.language, b.code);
          });
        });

        streamingMessages.delete(messageId);
        if (textOnly && textOnly.trim()) {
          chatHistory.push({ kind: 'message', type: 'assistant', text: textOnly.trim() });
          saveHistory();
        }
        return true;
      }

      function removeStreamingMessage(messageId) {
        if (!messageId) return;
        const stream = streamingMessages.get(messageId);
        if (stream) preserveChatScrollPosition(() => stream.bubble.remove());
        streamingMessages.delete(messageId);
      }

      function removeStreamingMessagesForRequest(requestId) {
        if (!requestId) return;
        for (const [messageId, stream] of streamingMessages) {
          if (stream.requestId === requestId) removeStreamingMessage(messageId);
        }
      }

      function reportFirstResponseRendered(requestId) {
        if (!requestId || reportedFirstRender.has(requestId)) return;
        reportedFirstRender.add(requestId);
        requestAnimationFrame(() => {
          if (whysperAPI && whysperAPI.reportAudioPerformanceEvent) {
            whysperAPI.reportAudioPerformanceEvent(requestId, 'first_response_rendered');
          }
        });
      }

      // UI Event Listeners
      if (clearHistoryBtn) {
        clearHistoryBtn.addEventListener('click', () => clearHistoryDialog.showModal());
      }
      if (cancelClearHistoryBtn) {
        cancelClearHistoryBtn.addEventListener('click', () => clearHistoryDialog.close());
      }
      if (confirmClearHistoryBtn) {
        confirmClearHistoryBtn.addEventListener('click', () => {
          clearChatHistory();
          clearHistoryDialog.close();
        });
      }

      if (cancelProcessButton) {
        cancelProcessButton.addEventListener('click', async () => {
          if (!isInteractive) {
            addMessage('Window is in non-interactive mode. Press Alt+A to enable interaction.', 'error');
            return;
          }
          await cancelCurrentProcess();
        });
      }

      if (micButton) {
        micButton.addEventListener('click', async () => {
          // Allow stop even while preparing/starting; only block duplicate starts.
          if (!isInteractive) {
            addMessage('Window is in non-interactive mode. Press Alt+A to enable interaction.', 'error');
            return;
          }
          if (!speechAvailable) {
            addMessage('Speech recognition is not configured.', 'system');
            return;
          }

          if (chatSubmissionPending && !(isRecording || isCaptureStarting || isCapturePreparing)) {
            startListeningAfterSubmission = true;
            return;
          }

          if (isRecording || isCaptureStarting || isCapturePreparing) {
            // Cloud auto-respond answers on the server. Stopping should flush
            // the buffered transcript there — do not require a local Whisper buffer
            // or the chat shows a false "No speech was recognized".
            if (activeSpeechMode === 'cloud') {
              await stopCapture({ flush: true, waitMs: 2500 });
            } else {
              await submitCurrentQuestion({ expectSpeech: true, requestId: activeRequestId });
            }
          } else if (isCaptureStopping) {
            // Previous stop is finishing — force-clear so the user can start again.
            resetCaptureFlags();
            await startCapture();
          } else {
            await startCapture();
          }
        });
      }

      async function submitCurrentQuestion({ expectSpeech = false, requestId = null } = {}) {
        if (chatSubmissionPending || isCaptureStopping) return;
        if (!whysperAPI || !whysperAPI.sendChatMessage) return;
        chatSubmissionPending = true;
        const captureRequestId = activeRequestId;
        const captureSessionId = captureRequestId && captureRequestId !== requestId ? captureRequestId : null;
        const submissionRequestId = requestId || (expectSpeech ? captureRequestId : null) || crypto.randomUUID();
        expectSpeech = expectSpeech || Boolean(captureRequestId);
        let text = '';
        try {
          if ((isRecording || isCaptureStarting) && captureRequestId) {
            await stopCapture();
          }
          if (captureRequestId && micButton) micButton.disabled = true;
          const speechBoundary = whysperAPI.flushSpeechForSubmit
            ? await whysperAPI.flushSpeechForSubmit(requestId || captureSessionId || submissionRequestId)
            : { transcripts: [], throughId: 0 };
          const selectedText = window.getSelection ? window.getSelection().toString().trim() : '';
          const typedText = (messageInput.value || '').trim() || selectedText;
          const transcriptText = Array.isArray(speechBoundary.transcripts)
            ? speechBoundary.transcripts.join('\n')
            : '';
          text = [typedText, transcriptText].filter(Boolean).join('\n\n');
          if (!text) {
            if (expectSpeech) addMessage('No speech was recognized. Try listening again.', 'system');
            if (activeRequestId === captureRequestId) activeRequestId = null;
            return;
          }
          const last = chatHistory.at(-1);
          if (typedText || last?.type !== 'transcription' || last.text !== transcriptText) {
            addMessage(text, 'user');
          }
          lastSubmittedQuestion = text;
          messageInput.value = '';
          autoGrow(messageInput);
          showThinkingIndicator();
          const result = await whysperAPI.sendChatMessage(
            text,
            speechBoundary.throughId || 0,
            speechBoundary.transcriptionProcessingMs,
            submissionRequestId,
            captureSessionId,
            typedText,
            transcriptText
          );
          if ((!result || result.success !== false) && activeRequestId === captureRequestId) {
            activeRequestId = null;
          }
          if (result && result.success === false) {
            hideThinkingIndicator();
            setProcessing(false);
            addMessage('The message could not be submitted. Please try again.', 'error');
            if (!messageInput.value.trim()) messageInput.value = text;
            autoGrow(messageInput);
            lastSubmittedQuestion = '';
          }
        } catch (error) {
          console.error('Failed to send chat message to main process:', error);
          hideThinkingIndicator();
          setProcessing(false);
          addMessage(`Message submission failed: ${error.message || error}`, 'error');
          if (!messageInput.value.trim()) messageInput.value = text;
          autoGrow(messageInput);
          lastSubmittedQuestion = '';
        } finally {
          chatSubmissionPending = false;
          if (captureRequestId && micButton) micButton.disabled = false;
          if (startListeningAfterSubmission) {
            startListeningAfterSubmission = false;
            void startCapture();
          }
        }
      }

      if (sendButton) {
        sendButton.addEventListener('click', submitCurrentQuestion);
      }

      // Auto-resize for multiline textarea
      function autoGrow(el) {
        if (!el) return;
        el.style.height = 'auto';
        const max = 140; // keep within container limits
        el.style.height = Math.min(el.scrollHeight, max) + 'px';
      }
      if (messageInput) {
        autoGrow(messageInput);
        messageInput.addEventListener('input', () => autoGrow(messageInput));
        window.addEventListener('app-font-change', () => autoGrow(messageInput));
        window.addEventListener('resize', () => autoGrow(messageInput));
        messageInput.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            submitCurrentQuestion();
          }
        });
      }

      // Alt+R is handled only by the main-process global shortcut so chat +
      // overlay + shortcut cannot start parallel Azure sessions (error 4429).

      // Initialize
      if (!chatHistory || chatHistory.length === 0) {
        addMessage(whysperAPI?.platform === 'darwin'
          ? 'Click the microphone or press Option+R to listen to Mac system audio. Click again to stop.'
          : 'Click the microphone or press Alt+R to start listening. Click again to stop.', 'system');
      }
