/* eslint-disable no-undef */
/**
 * Onboarding wizard controller.
 *
 * Drives the 5-step flow rendered in onboarding.html and persists
 * everything via the electronAPI bridge exposed by preload.js:
 *
 *   1. Welcome
 *   2. Access — managed sign-in and/or BYOK API keys
 *   3. Profile context (resume / personal / job) — skippable
 *   4. Speech provider choice (Whisper / Azure / Skip)
 *   5. Whisper detect + (optional) install — only shown when whisper
 *   6. Star-the-repo prompt + summary
 */

(function () {
  'use strict';

  // ── DOM refs ──────────────────────────────────────────────────────
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  // Quote the executable portion of a command string if it contains spaces.
  // This keeps Windows user profile paths (e.g. C:\Users\CANDAN SINGH\...) intact.
  function quoteCommandIfNeeded(cmd) {
    if (!cmd) return cmd;
    const firstSpace = cmd.indexOf(' ');
    if (firstSpace === -1) return cmd;
    const exe = cmd.slice(0, firstSpace);
    const rest = cmd.slice(firstSpace + 1);
    if (exe.startsWith('"') || rest.startsWith('"')) return cmd;
    return `"${exe}" ${rest}`;
  }

  const screens = $$('.screen');
  const stepperDots = $$('.step-dot');
  const stepBadge = $('#stepBadge');
  const backBtn = $('#backBtn');
  const nextBtn = $('#nextBtn');
  const closeOnboardingBtn = $('#closeOnboardingBtn');

  closeOnboardingBtn.addEventListener('click', async () => {
    if (window.electronAPI && window.electronAPI.closeOnboarding) {
      await window.electronAPI.closeOnboarding();
    }
  });
  const skipBtn = $('#skipBtn');
  const nav = $('#wizard .nav'); // the centered nav container

  // ── State ─────────────────────────────────────────────────────────
  const state = {
    step: 0,
    geminiKey: '',
    geminiConfigured: false, // a key already exists in .env from a prior run
    openaiKey: '',
    openaiConfigured: false,
    speechProvider: null, // 'whisper' | 'azure' | 'skip'
    azureKey: '',
    azureRegion: '',
    whisperCmd: null,
    whisperDetected: false,
    skippingWhisper: false,
    modelDownloadChoice: null, // 'now' | 'later'
    modelDownloading: false,
    modelDownloaded: false,
    managedLoggedIn: false,
    managedUserEmail: null,
    skippedAccess: false,
    profile: {
      personalDetails: '',
      candidateResume: '',
      jobDescription: '',
    },
    finished: false,
  };

  // Screens are: welcome → apikey → profile → speech → whisper? → finish
  // The whisper screen is only visited if state.speechProvider === 'whisper'
  const stepScreens = ['welcome', 'apikey', 'profile', 'speech'];
  const CONTEXT_MAX_CHARS = 50000;
  const PROFILE_FIELD_MAP = {
    resume: 'candidateResume',
    personal: 'personalDetails',
    job: 'jobDescription',
  };

  function arrayBufferToBase64(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const chunk = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  // ── Step rendering ────────────────────────────────────────────────
  function totalSteps() {
    return stepScreens.length + (state.speechProvider === 'whisper' ? 1 : 0) + 1;
  }

  function refreshStepper() {
    const total = totalSteps();
    const current = state.step + 1;
    stepBadge.textContent = `Step ${current} of ${total}`;
    stepperDots.forEach((dot, i) => {
      dot.classList.remove('active', 'done');
      if (i < state.step) dot.classList.add('done');
      else if (i === state.step) dot.classList.add('active');
    });
  }

  function showScreen(name) {
    screens.forEach((s) => {
      s.classList.toggle('active', s.dataset.screen === name);
    });
    // Welcome screen uses an inline hero CTA — hide the regular nav row.
    const wizardEl = document.getElementById('wizard');
    if (wizardEl) {
      wizardEl.classList.toggle('welcome-active', name === 'welcome');
    }
    refreshStepper();
    backBtn.style.visibility = state.step === 0 ? 'hidden' : 'visible';
    // Reset next button state unless we're actively downloading a model
    if (name !== 'model-download' || !state.modelDownloading) {
      nextBtn.disabled = false;
      nextBtn.classList.remove('success');
      nextBtn.classList.add('primary');
    }
    // The primary action label changes by step
    if (name === 'welcome') nextBtn.innerHTML = 'Get started <i class="fas fa-arrow-right"></i>';
    else if (name === 'finish') nextBtn.innerHTML = 'Finish <i class="fas fa-check"></i>';
    else if (name === 'whisper') nextBtn.innerHTML = 'Continue <i class="fas fa-arrow-right"></i>';
    else nextBtn.innerHTML = 'Continue <i class="fas fa-arrow-right"></i>';
  }

  function navigate(direction) {
    const order = computeScreenOrder();
    const idx = order.indexOf(currentScreenName());
    const next = direction === 'next' ? idx + 1 : idx - 1;
    if (next < 0 || next >= order.length) return;
    state.step = orderScreenToStep(order[next]);
    showScreen(order[next]);
  }

  function currentScreenName() {
    const active = Array.from(screens).find((s) => s.classList.contains('active'));
    return active ? active.dataset.screen : 'welcome';
  }

  // Order depends on choices — e.g. whisper path inserts the install screen.
  function computeScreenOrder() {
    const out = ['welcome', 'apikey', 'profile', 'speech'];
    if (state.speechProvider === 'whisper') out.push('whisper');
    if (state.speechProvider === 'whisper') out.push('model-download');
    out.push('finish');
    return out;
  }

  // Map a screen name to its position in the stepper (0..n).
  function orderScreenToStep(name) {
    return computeScreenOrder().indexOf(name);
  }

  // ── Validation gates before "Continue" ───────────────────────────
  function canAdvance() {
    const name = currentScreenName();
    switch (name) {
      case 'welcome':
        return true;
      case 'apikey':
        // Managed login, any optional BYOK key, or explicit Skip are enough.
        // Gemini is never required.
        return state.managedLoggedIn
          || state.skippedAccess
          || !!state.geminiKey.trim()
          || state.geminiConfigured
          || !!state.openaiKey.trim()
          || state.openaiConfigured;
      case 'profile':
        return true; // skippable; Skip / Continue both allowed
      case 'speech':
        if (state.speechProvider === 'azure') {
          return !!state.azureKey.trim() && !!state.azureRegion.trim();
        }
        return !!state.speechProvider;
      case 'whisper':
        // Allow advancing whether whisper is detected OR user skipped
        return state.whisperDetected || state.skippingWhisper;
      case 'model-download':
        return !!state.modelDownloadChoice && !state.modelDownloading;
      case 'finish':
        return true;
      default:
        return true;
    }
  }

  // ── Wire up: API key ──────────────────────────────────────────────
  const geminiInput = $('#geminiKey');
  const openaiInput = $('#openaiKey');
  const toggleOpenAIVis = $('#toggleOpenAIVis');
  const toggleVis = $('#toggleVis');
  const keyStatus = $('#keyStatus');

  function setKeyStatus(state_, text) {
    keyStatus.className = `status-pill ${state_}`;
    keyStatus.style.display = 'inline-flex';
    const icon = keyStatus.querySelector('i');
    const txt = keyStatus.querySelector('.text');
    if (state_ === 'testing') {
      icon.className = 'fas fa-circle-notch fa-spin';
    } else if (state_ === 'success') {
      icon.className = 'fas fa-check-circle';
    } else if (state_ === 'error') {
      icon.className = 'fas fa-circle-xmark';
    } else {
      icon.className = 'fas fa-circle-info';
    }
    txt.textContent = text;
  }

  geminiInput.addEventListener('input', () => {
    state.geminiKey = geminiInput.value.trim();
    if (!state.geminiKey) {
      keyStatus.style.display = 'none';
    } else {
      setKeyStatus('idle', 'Key entered; access is checked when you request an answer');
    }
  });
  openaiInput.addEventListener('input', () => { state.openaiKey = openaiInput.value.trim(); });
  toggleOpenAIVis.addEventListener('click', () => {
    const showing = openaiInput.type === 'text';
    openaiInput.type = showing ? 'password' : 'text';
    toggleOpenAIVis.innerHTML = showing ? '<i class="fas fa-eye"></i>' : '<i class="fas fa-eye-slash"></i>';
  });

  toggleVis.addEventListener('click', () => {
    const showing = geminiInput.type === 'text';
    geminiInput.type = showing ? 'password' : 'text';
    toggleVis.innerHTML = showing
      ? '<i class="fas fa-eye"></i>'
      : '<i class="fas fa-eye-slash"></i>';
  });

  // ── Wire up: Managed sign-in on Access step ───────────────────────
  const authLoginBtn = $('#authLoginBtn');
  const authStatus = $('#authStatus');

  function setAuthStatus(state_, text) {
    if (!authStatus) return;
    authStatus.className = `status-pill ${state_}`;
    const icon = authStatus.querySelector('i');
    const txt = authStatus.querySelector('.text');
    if (state_ === 'testing') icon.className = 'fas fa-circle-notch fa-spin';
    else if (state_ === 'success') icon.className = 'fas fa-check-circle';
    else if (state_ === 'error') icon.className = 'fas fa-circle-xmark';
    else icon.className = 'fas fa-circle-info';
    if (txt) txt.textContent = text;
  }

  function applyAuthPayload(payload) {
    if (payload && payload.success && payload.user) {
      state.managedLoggedIn = true;
      state.managedUserEmail = payload.user.email || null;
      state.skippedAccess = false;
      setAuthStatus('success', state.managedUserEmail
        ? `Signed in as ${state.managedUserEmail} — click Continue`
        : 'Signed in — click Continue');
      return;
    }
    if (payload && payload.pending) {
      setAuthStatus('testing', payload.error || 'Waiting for browser sign-in…');
      return;
    }
    state.managedLoggedIn = false;
    state.managedUserEmail = null;
    if (payload && payload.error) {
      setAuthStatus('error', payload.error);
    } else {
      setAuthStatus('idle', 'Not signed in');
    }
  }

  if (authLoginBtn && window.electronAPI && window.electronAPI.authLogin) {
    authLoginBtn.addEventListener('click', async () => {
      authLoginBtn.disabled = true;
      setAuthStatus('testing', 'Opening browser…');
      try {
        const result = await window.electronAPI.authLogin();
        applyAuthPayload(result);
      } catch (e) {
        applyAuthPayload({ success: false, error: e.message || 'Sign-in failed' });
      } finally {
        authLoginBtn.disabled = false;
      }
    });
  }

  if (window.electronAPI && window.electronAPI.onAuthChanged) {
    window.electronAPI.onAuthChanged((payload) => applyAuthPayload(payload));
  }

  if (window.electronAPI && window.electronAPI.authGetStatus) {
    window.electronAPI.authGetStatus().then((s) => {
      if (s && s.loggedIn && s.user) {
        applyAuthPayload({ success: true, user: s.user });
      }
    }).catch(() => {});
  }

  // ── Wire up: Profile context ──────────────────────────────────────
  const resumeInput = $('#onboardResume');
  const personalInput = $('#onboardPersonal');
  const jobInput = $('#onboardJob');
  const profileFileInput = $('#profileFileInput');
  let pendingProfileUpload = null;

  function setProfileChip(target, fileName) {
    const chip = $(`#chip-${target}`);
    if (!chip) return;
    const span = chip.querySelector('span');
    if (span) span.textContent = fileName || '';
    chip.classList.toggle('visible', !!fileName);
  }

  function setProfileStatus(target, message, isError = false) {
    const el = $(`#status-${target}`);
    if (!el) return;
    el.textContent = message || '';
    el.classList.toggle('error', !!isError);
  }

  function applyProfileText(target, text, fileName = '') {
    const key = PROFILE_FIELD_MAP[target];
    if (!key) return;
    let value = String(text || '');
    let note = fileName ? `Loaded ${fileName}.` : 'Updated.';
    if (value.length > CONTEXT_MAX_CHARS) {
      value = value.slice(0, CONTEXT_MAX_CHARS);
      note = `${note} Truncated to ${CONTEXT_MAX_CHARS.toLocaleString()} characters.`;
    }
    state.profile[key] = value;
    if (key === 'candidateResume' && resumeInput) resumeInput.value = value;
    if (key === 'personalDetails' && personalInput) personalInput.value = value;
    if (key === 'jobDescription' && jobInput) jobInput.value = value;
    setProfileChip(target, fileName);
    setProfileStatus(target, note, false);
  }

  if (resumeInput) {
    resumeInput.addEventListener('input', () => {
      state.profile.candidateResume = resumeInput.value;
    });
  }
  if (personalInput) {
    personalInput.addEventListener('input', () => {
      state.profile.personalDetails = personalInput.value;
    });
  }
  if (jobInput) {
    jobInput.addEventListener('input', () => {
      state.profile.jobDescription = jobInput.value;
    });
  }

  $$('.onboard-upload-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      pendingProfileUpload = btn.dataset.target;
      if (profileFileInput) {
        profileFileInput.value = '';
        profileFileInput.click();
      }
    });
  });

  if (profileFileInput) {
    profileFileInput.addEventListener('change', async () => {
      const target = pendingProfileUpload;
      const file = profileFileInput.files && profileFileInput.files[0];
      pendingProfileUpload = null;
      if (!target || !file) return;
      setProfileStatus(target, `Reading ${file.name}…`);
      try {
        if (!window.electronAPI || !window.electronAPI.parseContextFile) {
          throw new Error('File import is unavailable in this build.');
        }
        const buffer = await file.arrayBuffer();
        const result = await window.electronAPI.parseContextFile({
          name: file.name,
          mimeType: file.type || '',
          dataBase64: arrayBufferToBase64(buffer),
        });
        if (!result || !result.ok) {
          throw new Error((result && result.error) || 'Could not read file.');
        }
        applyProfileText(target, result.text, result.name || file.name);
        if (result.truncated) {
          setProfileStatus(
            target,
            `Loaded ${file.name}. Truncated to ${CONTEXT_MAX_CHARS.toLocaleString()} characters.`
          );
        }
      } catch (error) {
        setProfileStatus(target, error.message || 'Could not import file.', true);
      }
    });
  }

  async function persistProfileContext() {
    if (!window.electronAPI || !window.electronAPI.saveSettings) return;
    await window.electronAPI.saveSettings({
      personalDetails: state.profile.personalDetails || '',
      candidateResume: state.profile.candidateResume || '',
      jobDescription: state.profile.jobDescription || '',
    });
  }

  function profileHasAnyContent() {
    return !!(
      (state.profile.candidateResume || '').trim()
      || (state.profile.personalDetails || '').trim()
      || (state.profile.jobDescription || '').trim()
    );
  }

  // ── Wire up: Speech choices ───────────────────────────────────────
  $$('#speechChoices .choice-card').forEach((card) => {
    card.addEventListener('click', () => {
      const value = card.dataset.value;
      state.speechProvider = value;
      $$('#speechChoices .choice-card').forEach((c) => c.classList.remove('selected'));
      card.classList.add('selected');
      const azurePanel = $('#azurePanel');
      azurePanel.style.display = value === 'azure' ? 'block' : 'none';
      if (value !== 'azure') {
        state.azureKey = '';
        state.azureRegion = '';
      }
    });
  });

  $('#azureKey').addEventListener('input', (e) => { state.azureKey = e.target.value.trim(); });
  $('#azureRegion').addEventListener('input', (e) => { state.azureRegion = e.target.value.trim(); });

  // ── Wire up: Whisper screen ───────────────────────────────────────
  const installLog = $('#installLog');
  const detectCmd = $('#detectCmd');
  const detectStatus = $('#detectStatus');
  const installList = $('#installList');
  const installCardTitle = $('#installCardTitle');

  function appendLog(line) {
    installLog.textContent += (installLog.textContent ? '\n' : '') + line;
    installLog.scrollTop = installLog.scrollHeight;
  }

  function setDetectStatus(state_, text) {
    detectStatus.className = `status-pill ${state_}`;
    const icon = detectStatus.querySelector('i');
    if (state_ === 'success') icon.className = 'fas fa-check-circle';
    else if (state_ === 'error') icon.className = 'fas fa-circle-xmark';
    else if (state_ === 'idle') icon.className = 'fas fa-circle-info';
    else icon.className = 'fas fa-circle-notch fa-spin';
    detectStatus.querySelector('.text').textContent = text;
  }

  async function runWhisperDetect() {
    detectCmd.textContent = 'scanning…';
    setDetectStatus('testing', 'Probing');
    try {
      const r = await window.electronAPI.detectWhisper();
      if (r.found) {
        state.whisperDetected = true;
        state.whisperCmd = r.command;
        $('#whisperSubtitle').textContent = 'Whisper is already available. Its speech model will download when you first start voice input.';
        detectCmd.textContent = r.command;
        setDetectStatus('success', `Found v${r.version || '?'}`);
        appendLog(`✓ Detected Whisper CLI: ${r.command}`);
      } else {
        $('#whisperSubtitle').textContent = 'Whisper was not found. OpenCluely is setting it up now.';
        detectCmd.textContent = 'not found';
        setDetectStatus('error', 'Not installed');
        appendLog('✗ No Whisper CLI detected on PATH or in known venvs');
      }
    } catch (e) {
      setDetectStatus('error', 'Probe failed');
      appendLog(`! Detection error: ${e.message || e}`);
    }
  }

  async function runWhisperInstall() {
    const btn = document.getElementById('installWhisperBtn');
    installLog.textContent = '';
    $('#whisperSubtitle').textContent = 'Setting up Python, PyTorch, and Whisper automatically. Downloads may take several minutes.';
    setDetectStatus('testing', 'Installing');
    appendLog('Starting install…');

    // Lock the button while installing so the user can't double-click
    // and spawn parallel installs. Change the label to "Installing…"
    // with a spinner so they see real progress.
    if (btn) {
      btn.disabled = true;
      btn.dataset.originalHtml = btn.dataset.originalHtml || btn.innerHTML;
      btn.innerHTML = '<span class="spinner"></span> Installing…';
    }

    // Subscribe to streamed progress lines from the main process.
    // `installWhisper()` only returns once install completes; live
    // output comes through `onInstallProgress` events.
    let progressHandler = null;
    if (window.electronAPI && window.electronAPI.onInstallProgress) {
      progressHandler = (line) => appendLog(line);
      window.electronAPI.onInstallProgress(progressHandler);
    }

    try {
      const r = await window.electronAPI.installWhisper();
      if (r.ok) {
        state.whisperDetected = true;
        state.whisperCmd = r.command;
        detectCmd.textContent = r.command;
        setDetectStatus('success', 'Installed');
        $('#whisperSubtitle').textContent = 'Whisper is ready. Its speech model will download when you first start voice input, or you can download it now on the next screen.';
        appendLog(`\n✓ ${r.message}`);
        if (btn) {
          // Keep button disabled — install is done. Show a checkmark
          // so the user sees the final state at a glance.
          btn.innerHTML = '<i class="fas fa-check-circle"></i> Installed';
          btn.classList.remove('primary');
          btn.classList.add('success');
        }
      } else {
        setDetectStatus('error', 'Install failed');
        $('#whisperSubtitle').textContent = 'Automatic setup could not finish. Review the message below, fix anything requested, then retry.';
        appendLog(`\n✗ ${r.message}`);
        // Restore the button so the user can retry.
        if (btn) {
          btn.disabled = false;
          btn.innerHTML = '<i class="fas fa-rotate"></i> Retry Whisper setup';
        }
      }
    } catch (e) {
      setDetectStatus('error', 'Install error');
      $('#whisperSubtitle').textContent = 'Automatic setup could not finish. Review the message below, fix anything requested, then retry.';
      appendLog(`\n! ${e.message || e}`);
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '<i class="fas fa-rotate"></i> Retry Whisper setup';
      }
    } finally {
      if (progressHandler && window.electronAPI.removeAllListeners) {
        try { window.electronAPI.removeAllListeners('install-progress'); } catch (_) { /* ignore */ }
      }
    }
  }

  // Whisper screen logic
  let whisperInitialized = false;
  function enterWhisperScreen() {
    if (whisperInitialized) return;
    whisperInitialized = true;
    const hints = {
      win32: {
        title: "We'll download and set up everything Whisper needs",
        steps: [
          'If Python is missing, OpenCluely downloads a private Python runtime for this app.',
          'CPU-only PyTorch and Whisper are downloaded into your app data folder.',
          'No system Python installation or administrator access is required.',
          'The speech model downloads now or automatically the first time you use voice input.',
        ],
      },
      darwin: {
        title: "We'll download and set up everything Whisper needs",
        steps: [
          'If Python is missing, OpenCluely downloads a private Python runtime for this app.',
          'CPU-only PyTorch and Whisper are downloaded into your app data folder.',
          'No system Python installation or administrator access is required.',
          'The speech model downloads now or automatically the first time you use voice input.',
        ],
      },
      other: {
        title: "We'll download and set up everything Whisper needs",
        steps: [
          'If Python is missing, OpenCluely downloads a private Python runtime for this app.',
          'CPU-only PyTorch and Whisper are downloaded into your app data folder.',
          'No system Python, venv package, or administrator access is required.',
          'The speech model downloads now or automatically the first time you use voice input.',
        ],
      },
    };
    const plat = navigator.platform.toLowerCase().includes('win')
      ? 'win32'
      : navigator.platform.toLowerCase().includes('mac')
        ? 'darwin'
        : 'other';
    const h = hints[plat];
    installCardTitle.textContent = h.title;
    installList.innerHTML = h.steps.map((s) => `<li>${s}</li>`).join('');
    runWhisperDetect();
  }

  // ── Wire up: Model Download screen ───────────────────────────────
  const modelDownloadLog = $('#modelDownloadLog');
  const modelDownloadChoices = $('#modelDownloadChoices');

  function appendModelLog(line) {
    modelDownloadLog.textContent += (modelDownloadLog.textContent ? '\n' : '') + line;
    modelDownloadLog.scrollTop = modelDownloadLog.scrollHeight;
  }

  let modelDownloadInitialized = false;
  function enterModelDownloadScreen() {
    if (!modelDownloadInitialized) {
      modelDownloadInitialized = true;

      // Set up choice card click handlers once
      $$('#modelDownloadChoices .choice-card').forEach((card) => {
        card.addEventListener('click', () => {
          const value = card.dataset.value;
          state.modelDownloadChoice = value;
          $$('#modelDownloadChoices .choice-card').forEach((c) => c.classList.remove('selected'));
          card.classList.add('selected');
          
          if (value === 'now') {
            // Start downloading the model immediately
            startModelDownload();
          } else {
            nextBtn.disabled = false;
          }
        });
      });
    }

    // Restore selection state when navigating back
    $$('#modelDownloadChoices .choice-card').forEach((card) => {
      card.classList.toggle('selected', card.dataset.value === state.modelDownloadChoice);
    });

    // Re-enable continue button if a choice has been made and not actively downloading
    if (state.modelDownloadChoice && !state.modelDownloading) {
      nextBtn.disabled = false;
    }
  }

  async function startModelDownload() {
    state.modelDownloading = true;
    nextBtn.disabled = true;
    nextBtn.innerHTML = '<span class="spinner"></span> Downloading…';

    appendModelLog('Starting model download…');

    let progressHandler = null;
    if (window.electronAPI && window.electronAPI.onInstallProgress) {
      progressHandler = (line) => appendModelLog(line);
      window.electronAPI.onInstallProgress(progressHandler);
    }

    try {
      const r = await window.electronAPI.downloadWhisperModel('tiny');
      state.modelDownloading = false;
      if (r.ok) {
        state.modelDownloaded = true;
        appendModelLog(`\n✓ Model downloaded successfully: ${r.path}`);
        nextBtn.disabled = false;
        nextBtn.classList.remove('primary');
        nextBtn.classList.add('success');
        nextBtn.innerHTML = '<i class="fas fa-check-circle"></i> Continue';
      } else {
        appendModelLog(`\n✗ Download failed: ${r.message}`);
        // Let user continue anyway; they'll download on first use
        nextBtn.disabled = false;
      }
    } catch (e) {
      state.modelDownloading = false;
      appendModelLog(`\n! Error: ${e.message || e}`);
      nextBtn.disabled = false;
    } finally {
      if (progressHandler && window.electronAPI.removeAllListeners) {
        try { window.electronAPI.removeAllListeners('install-progress'); } catch (_) { /* ignore */ }
      }
    }
  }

  // ── Wire up: Finish screen ────────────────────────────────────────
  function populateSummary() {
    const rows = [];
    const aiConfigured = state.managedLoggedIn
      || state.geminiKey || state.geminiConfigured
      || state.openaiKey || state.openaiConfigured;
    rows.push({
      label: '<i class="fas fa-wand-magic-sparkles"></i> AI answers',
      value: state.managedLoggedIn
        ? `Managed AI${state.managedUserEmail ? ` (${state.managedUserEmail})` : ''} — ready`
        : (aiConfigured
          ? 'Provider key configured — ready to try'
          : 'Skipped — sign in or add a key in Settings'),
      cls: aiConfigured ? 'ok' : 'skip',
    });
    rows.push({
      label: '<i class="fas fa-key"></i> Gemini API',
      value: (state.geminiKey || state.geminiConfigured) ? 'Configured' : 'Not configured',
      cls: (state.geminiKey || state.geminiConfigured) ? 'ok' : 'skip',
    });
    rows.push({
      label: '<i class="fas fa-key"></i> OpenAI API',
      value: (state.openaiKey || state.openaiConfigured) ? 'Configured' : 'Not configured',
      cls: (state.openaiKey || state.openaiConfigured) ? 'ok' : 'skip',
    });
    rows.push({
      label: '<i class="fas fa-id-card"></i> Profile context',
      value: profileHasAnyContent() ? 'Added (edit anytime in Settings → Profile)' : 'Skipped — add later in Settings → Profile',
      cls: profileHasAnyContent() ? 'ok' : 'skip',
    });
    if (state.speechProvider === 'whisper') {
      rows.push({
        label: '<i class="fas fa-microphone"></i> Speech',
        value: state.whisperDetected ? `Whisper (${state.whisperCmd || 'cli'})` : 'Whisper (not installed)',
        cls: state.whisperDetected ? 'ok' : 'skip',
      });
    } else if (state.speechProvider === 'azure') {
      rows.push({
        label: '<i class="fas fa-cloud"></i> Speech',
        value: 'Azure',
        cls: 'ok',
      });
    } else {
      rows.push({
        label: '<i class="fas fa-microphone"></i> Speech',
        value: 'Skipped (configure later)',
        cls: 'skip',
      });
    }
    rows.push({
      label: '<i class="fas fa-file-lines"></i> Config saved to',
      value: '.env',
      cls: 'ok',
    });
    $('#summaryList').innerHTML = rows
      .map((r) => `
        <div class="summary-row">
          <div class="label">${r.label}</div>
          <div class="value ${r.cls}">${r.value}</div>
        </div>
      `)
      .join('');
  }

  $('#starBtn').addEventListener('click', () => {
    if (window.electronAPI && window.electronAPI.openExternal) {
      window.electronAPI.openExternal('https://github.com/siddhantraj756-ui/interview-helper');
    } else {
      window.open('https://github.com/siddhantraj756-ui/interview-helper', '_blank');
    }
  });
  $('#skipStarBtn').addEventListener('click', () => {
    // No-op — just visual closure
  });

  // ── Wire up: Hero CTA (welcome screen) ────────────────────────────
  // The big inline "Get Started" button on the welcome screen reuses
  // the existing nav-button handler so all validation, persistence,
  // and navigation logic stays in one place.
  const heroCtaBtn = $('#heroCtaBtn');
  if (heroCtaBtn) {
    heroCtaBtn.addEventListener('click', () => nextBtn.click());
  }

  // ── Wire up: nav buttons ──────────────────────────────────────────
  nextBtn.addEventListener('click', async () => {
    const name = currentScreenName();
    if (!canAdvance()) {
      // Lightly nudge the user
      if (name === 'apikey') {
        setKeyStatus('error', 'Sign in, add an optional key, or click Skip for now');
        setAuthStatus('idle', 'Sign in, add a key, or Skip');
      }
      return;
    }

    if (name === 'profile' && window.electronAPI) {
      try {
        await persistProfileContext();
      } catch (_) { /* ignore */ }
    }

    if (name === 'apikey' && window.electronAPI) {
      try {
        const keys = {};
        if (state.geminiKey) keys.geminiPaid = state.geminiKey;
        if (state.openaiKey) keys.openai = state.openaiKey;
        if (Object.keys(keys).length) {
          await window.electronAPI.saveProviderCredentials(keys);
          if (keys.geminiPaid) state.geminiConfigured = true;
          if (keys.openai) state.openaiConfigured = true;
        }
        state.geminiKey = '';
        state.openaiKey = '';
        geminiInput.value = '';
        openaiInput.value = '';
      } catch (error) {
        setKeyStatus('error', error.message || 'Could not store the API key securely');
        return;
      }
    }
    if (name === 'speech' && window.electronAPI) {
      try {
        const payload = {
          speechProvider:
            state.speechProvider === 'skip' ? 'whisper' : state.speechProvider,
        };
        if (state.speechProvider === 'azure') {
          payload.azureKey = state.azureKey;
          payload.azureRegion = state.azureRegion;
        }
        if (state.speechProvider === 'whisper' && state.whisperCmd) {
          payload.whisperCommand = quoteCommandIfNeeded(state.whisperCmd);
        }
        await window.electronAPI.saveSettings(payload);
      } catch (_) { /* surfaced elsewhere */ }
    }

    // Whisper screen: kick off detection on entry
    if (name === 'speech' && state.speechProvider === 'whisper') {
      // (deferred: will run via enterWhisperScreen)
    }

    // Whisper screen "Continue" — if user wants to skip install, mark and proceed
    if (name === 'whisper') {
      // Persist whatever whisper command we found (could be empty if skipped)
      if (window.electronAPI && state.whisperCmd) {
        try {
          await window.electronAPI.saveSettings({ whisperCommand: quoteCommandIfNeeded(state.whisperCmd) });
        } catch (_) { /* ignore */ }
      }
    }

    // Model download screen: persist choice
    if (name === 'model-download') {
      if (window.electronAPI && state.modelDownloadChoice) {
        try {
          await window.electronAPI.saveSettings({ whisperModelDownload: state.modelDownloadChoice });
        } catch (_) { /* ignore */ }
      }
    }

    // Finish: close onboarding
    if (name === 'finish') {
      try {
        await window.electronAPI.completeFirstRun();
      } catch (_) { /* ignore */ }
      try {
        await window.electronAPI.closeOnboarding();
      } catch (_) { /* ignore */ }
      state.finished = true;
      return;
    }

    // Move forward, with whisper-screen insertion handled by order logic
    const order = computeScreenOrder();
    const idx = order.indexOf(name);
    const nextName = order[idx + 1];
    if (!nextName) return;

    // Compute new step index
    state.step = orderScreenToStep(nextName);
    showScreen(nextName);
    if (nextName === 'whisper') enterWhisperScreen();
    if (nextName === 'model-download') enterModelDownloadScreen();
    if (nextName === 'finish') populateSummary();

    // Re-render stepper with new total
    refreshStepper();
  });

  backBtn.addEventListener('click', () => {
    const name = currentScreenName();
    const order = computeScreenOrder();
    const idx = order.indexOf(name);
    const prevName = order[idx - 1];
    if (!prevName) return;
    state.step = orderScreenToStep(prevName);
    showScreen(prevName);
  });

  // Skip: access keys, profile, or whisper install.
  function refreshSkipVisibility() {
    const name = currentScreenName();
    const showAccessSkip = name === 'apikey' && !state.managedLoggedIn;
    const showProfileSkip = name === 'profile';
    const showWhisperSkip = name === 'whisper' && !state.whisperDetected;
    skipBtn.style.display = (showAccessSkip || showProfileSkip || showWhisperSkip)
      ? 'inline-flex'
      : 'none';
    if (showAccessSkip || showProfileSkip) skipBtn.textContent = 'Skip for now';
    else skipBtn.textContent = 'Skip';
  }

  // Hook into showScreen to keep skip visibility in sync
  const _origShowScreen = showScreen;
  showScreen = function (name) {
    _origShowScreen(name);
    refreshSkipVisibility();
    refreshStepper();
  };

  skipBtn.addEventListener('click', async () => {
    const name = currentScreenName();
    if (name === 'apikey') {
      state.skippedAccess = true;
      const order = computeScreenOrder();
      const idx = order.indexOf('apikey');
      const nextName = order[idx + 1];
      if (!nextName) return;
      state.step = orderScreenToStep(nextName);
      showScreen(nextName);
      return;
    }
    if (name === 'profile') {
      // Advance without writing profile fields; clear local draft so Finish summary stays honest.
      state.profile = { personalDetails: '', candidateResume: '', jobDescription: '' };
      if (resumeInput) resumeInput.value = '';
      if (personalInput) personalInput.value = '';
      if (jobInput) jobInput.value = '';
      ['resume', 'personal', 'job'].forEach((target) => {
        setProfileChip(target, '');
        setProfileStatus(target, '');
      });
      const order = computeScreenOrder();
      const idx = order.indexOf('profile');
      const nextName = order[idx + 1];
      if (!nextName) return;
      state.step = orderScreenToStep(nextName);
      showScreen(nextName);
      return;
    }

    state.skippingWhisper = true;
    // Jump to finish without installing
    const order = computeScreenOrder();
    const finishName = order[order.length - 1];
    state.step = orderScreenToStep(finishName);
    showScreen(finishName);
    populateSummary();
  });

  // ── Manual install button (added dynamically) ─────────────────────
  function addManualInstallButton() {
    if (document.getElementById('installWhisperBtn')) return;
    const btn = document.createElement('button');
    btn.id = 'installWhisperBtn';
    btn.type = 'button';
    btn.className = 'btn primary';
    btn.style.marginTop = '12px';
    btn.innerHTML = '<i class="fas fa-rotate"></i> Retry Whisper setup';
    btn.addEventListener('click', runWhisperInstall);
    document.querySelector('[data-screen="whisper"]').appendChild(btn);
  }

  // Start setup automatically when the user selects local Whisper. If it
  // fails, keep a retry button and show the specific error in the log.
  const _origDetect = runWhisperDetect;
  runWhisperDetect = async function () {
    await _origDetect();
    if (!state.whisperDetected) {
      addManualInstallButton();
      const btn = document.getElementById('installWhisperBtn');
      if (btn && !btn.dataset.autoStarted) {
        btn.dataset.autoStarted = 'true';
        runWhisperInstall();
      }
    }
  };

  // ── Boot ──────────────────────────────────────────────────────────
  showScreen('welcome');

  // Pre-populate Gemini key from existing .env (if any) so users with
  // a partial config don't have to retype.
  if (window.electronAPI && window.electronAPI.getFirstRunStatus) {
    window.electronAPI.getFirstRunStatus().then((s) => {
      if (s && s.geminiConfigured) {
        // We can't read the key back (settings returns empty for keys),
        // but we can mark status as success if the env file already has one
        // and let the user advance without retyping it.
        state.geminiConfigured = true;
        setKeyStatus('success', 'Key configured; access is checked when you request an answer');
        geminiInput.placeholder = '•••••••••••••••• (already set)';
      }
      if (s && s.openaiConfigured) {
        state.openaiConfigured = true;
        if (!state.geminiConfigured) {
          setKeyStatus('success', 'OpenAI key configured; access is checked when you request an answer');
        }
      }
    }).catch(() => {});
  }
})();
