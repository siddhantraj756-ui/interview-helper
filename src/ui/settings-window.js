document.addEventListener('DOMContentLoaded', () => {
    const logger = {
        info: (...args) => console.log('[SettingsWindowUI]', ...args)
    };

    const CONTEXT_MAX_CHARS = 50000;

    const closeButton = document.getElementById('closeButton');
    const quitButton = document.getElementById('quitButton');
    const speechProviderSelect = document.getElementById('speechProvider');
    const azureKeyInput = document.getElementById('azureKey');
    const azureRegionInput = document.getElementById('azureRegion');
    const whisperCommandInput = document.getElementById('whisperCommand');
    const whisperModelInput = document.getElementById('whisperModel');
    const whisperLanguageInput = document.getElementById('whisperLanguage');
    const whisperDeviceSelect = document.getElementById('whisperDevice');
    const whisperCaptureModeSelect = document.getElementById('whisperCaptureMode');
    const whisperResponseTargetSelect = document.getElementById('whisperResponseTarget');
    const whisperSegmentMsInput = document.getElementById('whisperSegmentMs');
    const geminiKeyInput = document.getElementById('geminiKey');
    const openaiKeyInput = document.getElementById('openaiKey');
    const geminiPaidKeyInput = document.getElementById('geminiPaidKey');
    const geminiFreeKeyInput = document.getElementById('geminiFreeKey');
    const openaiModelInput = document.getElementById('openaiModel');
    const candidateResumeInput = document.getElementById('candidateResume');
    const jobDescriptionInput = document.getElementById('jobDescription');
    const codingLanguageSelect = document.getElementById('codingLanguage');
    const activeSkillSelect = document.getElementById('activeSkill');
    const personalDetailsInput = document.getElementById('personalDetails');
    const clearPersonalDataButton = document.getElementById('clearPersonalData');
    const clearPersonalDataStatus = document.getElementById('clearPersonalDataStatus');
    const contextFileInput = document.getElementById('contextFileInput');
    const speechAdvancedToggle = document.getElementById('speechAdvancedToggle');
    const speechAdvancedBody = document.getElementById('speechAdvancedBody');
    const speechAdvancedChevron = document.getElementById('speechAdvancedChevron');

    const contextInputs = {
        personalDetails: personalDetailsInput,
        candidateResume: candidateResumeInput,
        jobDescription: jobDescriptionInput,
    };

    let pendingContextTarget = null;
    const contextFileNames = {
        personalDetails: '',
        candidateResume: '',
        jobDescription: '',
    };

    if (!window.api) {
        console.error('window.api not available');
        return;
    }

    // ── Tabs ──────────────────────────────────────────────────────────
    const navButtons = Array.from(document.querySelectorAll('.settings-nav-btn'));
    const panels = Array.from(document.querySelectorAll('.settings-panel'));

    const showPanel = (panelId) => {
        navButtons.forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.panel === panelId);
        });
        panels.forEach((panel) => {
            panel.classList.toggle('active', panel.id === `panel-${panelId}`);
        });
    };

    navButtons.forEach((btn) => {
        btn.addEventListener('click', () => showPanel(btn.dataset.panel));
    });

    // ── Advanced speech collapse ──────────────────────────────────────
    if (speechAdvancedToggle && speechAdvancedBody) {
        speechAdvancedToggle.addEventListener('click', () => {
            const open = speechAdvancedBody.classList.toggle('open');
            if (speechAdvancedChevron) {
                speechAdvancedChevron.className = open ? 'fas fa-chevron-up' : 'fas fa-chevron-down';
            }
        });
    }

    // ── Context file upload ───────────────────────────────────────────
    const setContextStatus = (target, message, isError = false) => {
        const el = document.getElementById(`status-${target}`);
        if (!el) return;
        el.textContent = message || '';
        el.classList.toggle('error', !!isError);
    };

    const setFileChip = (target, fileName) => {
        const chip = document.getElementById(`chip-${target}`);
        const clearBtn = document.querySelector(`.context-clear-file[data-target="${target}"]`);
        contextFileNames[target] = fileName || '';
        if (chip) {
            const span = chip.querySelector('span');
            if (span) span.textContent = fileName || '';
            chip.classList.toggle('visible', !!fileName);
        }
        if (clearBtn) clearBtn.style.display = fileName ? 'inline-flex' : 'none';
    };

    const applyContextText = (target, text, fileName = '') => {
        const input = contextInputs[target];
        if (!input) return;
        let value = String(text || '');
        let note = fileName ? `Loaded ${fileName}.` : 'Updated.';
        if (value.length > CONTEXT_MAX_CHARS) {
            value = value.slice(0, CONTEXT_MAX_CHARS);
            note = `${note} Truncated to ${CONTEXT_MAX_CHARS.toLocaleString()} characters.`;
        }
        input.value = value;
        setFileChip(target, fileName);
        setContextStatus(target, note, false);
        saveSettings();
    };

    document.querySelectorAll('.context-upload-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            pendingContextTarget = btn.dataset.target;
            if (contextFileInput) {
                contextFileInput.value = '';
                contextFileInput.click();
            }
        });
    });

    document.querySelectorAll('.context-clear-file').forEach((btn) => {
        btn.addEventListener('click', () => {
            const target = btn.dataset.target;
            setFileChip(target, '');
            setContextStatus(target, 'File label cleared. Edit or clear the text as needed.');
        });
    });

    if (contextFileInput) {
        contextFileInput.addEventListener('change', async () => {
            const target = pendingContextTarget;
            const file = contextFileInput.files && contextFileInput.files[0];
            pendingContextTarget = null;
            if (!target || !file) return;

            setContextStatus(target, `Reading ${file.name}…`);
            try {
                const buffer = await file.arrayBuffer();
                if (!window.electronAPI?.parseContextFile) {
                    throw new Error('File import is unavailable in this build.');
                }
                // Prefer base64 over raw ArrayBuffer — more reliable across Electron IPC.
                const bytes = new Uint8Array(buffer);
                let binary = '';
                const chunk = 0x8000;
                for (let i = 0; i < bytes.length; i += chunk) {
                    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
                }
                const result = await window.electronAPI.parseContextFile({
                    name: file.name,
                    mimeType: file.type,
                    base64: btoa(binary),
                });
                if (!result?.ok) {
                    throw new Error(result?.error || 'Could not read file.');
                }
                let noteExtra = '';
                if (result.truncated) {
                    noteExtra = ` Truncated to ${CONTEXT_MAX_CHARS.toLocaleString()} characters.`;
                }
                applyContextText(target, result.text, result.name || file.name);
                if (noteExtra) {
                    setContextStatus(target, `Loaded ${file.name}.${noteExtra}`);
                }
            } catch (error) {
                console.error('Context file import failed', error);
                setContextStatus(target, error.message || 'Could not import file.', true);
            }
        });
    }

    if (clearPersonalDataButton) {
        clearPersonalDataButton.addEventListener('click', async () => {
            if (!window.confirm('Clear the current chat, personal details, resume, and job description? This cannot be undone.')) return;
            clearPersonalDataButton.disabled = true;
            if (clearPersonalDataStatus) clearPersonalDataStatus.textContent = 'Clearing…';
            try {
                const result = await window.electronAPI.clearPersonalData();
                if (!result || !result.success) {
                    throw new Error(result?.error || 'Could not clear personal data.');
                }
                if (personalDetailsInput) personalDetailsInput.value = '';
                if (candidateResumeInput) candidateResumeInput.value = '';
                if (jobDescriptionInput) jobDescriptionInput.value = '';
                ['personalDetails', 'candidateResume', 'jobDescription'].forEach((key) => {
                    setFileChip(key, '');
                    setContextStatus(key, '');
                });
                if (clearPersonalDataStatus) clearPersonalDataStatus.textContent = 'Chat and personal data cleared.';
            } catch (error) {
                console.error('Failed to clear personal data:', error);
                if (clearPersonalDataStatus) clearPersonalDataStatus.textContent = error.message || 'Could not clear personal data.';
            } finally {
                clearPersonalDataButton.disabled = false;
            }
        });
    }

    const requestCurrentSettings = () => {
        if (window.electronAPI && window.electronAPI.getSettings) {
            window.electronAPI.getSettings().then(settings => {
                loadSettingsIntoUI(settings);
            }).catch(error => {
                console.error('Failed to get settings:', error);
            });
        }
    };

    if (closeButton) {
        closeButton.addEventListener('click', () => {
            if (window.electronAPI && window.electronAPI.collapseHub) {
                window.electronAPI.collapseHub();
            } else if (window.api && window.api.send) {
                window.api.send('close-settings');
            }
        });
    }

    window.addEventListener('hub-settings-opened', () => {
        requestCurrentSettings();
    });

    if (quitButton) {
        quitButton.addEventListener('click', () => {
            try {
                if (window.api && window.api.send) {
                    window.api.send('quit-app');
                }
                if (window.electronAPI && window.electronAPI.quit) {
                    window.electronAPI.quit();
                }
                setTimeout(() => {
                    window.close();
                }, 500);
            } catch (error) {
                console.error('Error quitting app:', error);
                window.close();
            }
        });
    }

    const loadSettingsIntoUI = (settings) => {
        if (settings.speechProvider && speechProviderSelect) speechProviderSelect.value = settings.speechProvider;
        if (azureKeyInput) azureKeyInput.value = settings.azureKey || '';
        if (azureRegionInput) azureRegionInput.value = settings.azureRegion || '';
        if (whisperCommandInput) whisperCommandInput.value = settings.whisperCommand || '';
        if (whisperModelInput) whisperModelInput.value = settings.whisperModel || 'tiny';
        if (whisperLanguageInput) whisperLanguageInput.value = settings.whisperLanguage || 'en';
        if (whisperDeviceSelect) whisperDeviceSelect.value = settings.whisperDevice || 'auto';
        if (whisperCaptureModeSelect) whisperCaptureModeSelect.value = settings.whisperCaptureMode || 'vad';
        if (whisperResponseTargetSelect) whisperResponseTargetSelect.value = settings.whisperResponseTarget || 'both';
        if (whisperSegmentMsInput) whisperSegmentMsInput.value = settings.whisperSegmentMs || '2000';
        if (geminiKeyInput) geminiKeyInput.value = '';
        if (openaiKeyInput) openaiKeyInput.value = '';
        if (geminiPaidKeyInput) geminiPaidKeyInput.value = '';
        if (geminiFreeKeyInput) geminiFreeKeyInput.value = '';
        if (openaiModelInput) openaiModelInput.value = settings.openaiModel || 'gpt-6.2-sol';

        if (codingLanguageSelect) {
            codingLanguageSelect.value = settings.codingLanguage || 'cpp';
        }

        if (settings.activeSkill && activeSkillSelect) activeSkillSelect.value = settings.activeSkill;
        if (personalDetailsInput) personalDetailsInput.value = settings.personalDetails || '';
        if (candidateResumeInput) candidateResumeInput.value = settings.candidateResume || '';
        if (jobDescriptionInput) jobDescriptionInput.value = settings.jobDescription || '';
        setConfiguredStatus('openaiStatus', !!settings.openaiConfigured);
        setConfiguredStatus('geminiPaidStatus', !!settings.geminiPaidConfigured);
        setConfiguredStatus('geminiFreeStatus', !!settings.geminiFreeConfigured);
        updateProviderSummary(settings.providerStatus);

        updateSpeechFieldStates();
        if (window.refreshCustomSelects) window.refreshCustomSelects();
    };

    window.api.receive('load-settings', (settings) => {
        loadSettingsIntoUI(settings);
    });

    if (window.electronAPI && window.electronAPI.receive) {
        window.electronAPI.receive('settings-window-shown', () => {
            requestCurrentSettings();
        });

        window.electronAPI.onCodingLanguageChanged((event, data) => {
            if (data && data.language && codingLanguageSelect) {
                codingLanguageSelect.value = data.language;
                if (window.refreshCustomSelect) window.refreshCustomSelect(codingLanguageSelect);
                console.log('Language updated from overlay window:', data.language);
            }
        });
    }

    const saveSettings = () => {
        const settings = {};
        if (speechProviderSelect) settings.speechProvider = speechProviderSelect.value;
        if (azureKeyInput) settings.azureKey = azureKeyInput.value;
        if (azureRegionInput) settings.azureRegion = azureRegionInput.value;
        if (whisperCommandInput) settings.whisperCommand = whisperCommandInput.value;
        if (whisperModelInput) settings.whisperModel = whisperModelInput.value;
        if (whisperLanguageInput) settings.whisperLanguage = whisperLanguageInput.value;
        if (whisperDeviceSelect) settings.whisperDevice = whisperDeviceSelect.value;
        if (whisperCaptureModeSelect) settings.whisperCaptureMode = whisperCaptureModeSelect.value;
        if (whisperResponseTargetSelect) settings.whisperResponseTarget = whisperResponseTargetSelect.value;
        if (whisperSegmentMsInput) settings.whisperSegmentMs = whisperSegmentMsInput.value;
        if (openaiModelInput) settings.openaiModel = openaiModelInput.value;
        if (codingLanguageSelect) settings.codingLanguage = codingLanguageSelect.value;
        if (activeSkillSelect) settings.activeSkill = activeSkillSelect.value;
        if (personalDetailsInput) settings.personalDetails = personalDetailsInput.value;
        if (candidateResumeInput) settings.candidateResume = candidateResumeInput.value;
        if (jobDescriptionInput) settings.jobDescription = jobDescriptionInput.value;

        window.api.send('save-settings', settings);
    };

    function setConfiguredStatus(id, configured, detail = '') {
        const element = document.getElementById(id);
        if (element) element.textContent = detail || (configured ? 'Configured — ready to try' : 'Not configured — unavailable');
    }

    function updateProviderSummary(status) {
        const summary = document.getElementById('providerSummary');
        if (!summary) return;

        const configured = Object.values(status?.configured || {}).some(Boolean);
        if (!configured) {
            summary.textContent = 'Optional for managed login. Add an OpenAI or Gemini key for BYOK answers.';
            return;
        }

        const provider = status?.preferredProvider || 'AI provider';
        summary.textContent = `${provider} key configured — ready for BYOK answers.`;
    }

    const providerInputs = { openai: openaiKeyInput, geminiPaid: geminiPaidKeyInput, geminiFree: geminiFreeKeyInput };
    const providerStatusIds = { openai: 'openaiStatus', geminiPaid: 'geminiPaidStatus', geminiFree: 'geminiFreeStatus' };
    for (const [provider, input] of Object.entries(providerInputs)) {
        if (!input) continue;
        document.getElementById(`save${provider === 'openai' ? 'OpenAI' : provider === 'geminiPaid' ? 'GeminiPaid' : 'GeminiFree'}`)
            ?.addEventListener('click', async () => {
                if (!input.value.trim()) { setConfiguredStatus(providerStatusIds[provider], false, 'Enter a key to save or update.'); return; }
                try {
                    await window.electronAPI.saveProviderCredentials({ [provider]: input.value });
                    input.value = '';
                    const statuses = await window.electronAPI.getSettings();
                    setConfiguredStatus(providerStatusIds[provider], !!statuses[`${provider}Configured`]);
                    updateProviderSummary(statuses.providerStatus);
                } catch (error) { setConfiguredStatus(providerStatusIds[provider], false, error.message || 'Could not save key securely.'); }
            });
        document.getElementById(`remove${provider === 'openai' ? 'OpenAI' : provider === 'geminiPaid' ? 'GeminiPaid' : 'GeminiFree'}`)
            ?.addEventListener('click', async () => {
                try {
                    await window.electronAPI.saveProviderCredentials({ [provider]: null });
                    const statuses = await window.electronAPI.getSettings();
                    setConfiguredStatus(providerStatusIds[provider], !!statuses[`${provider}Configured`]);
                    updateProviderSummary(statuses.providerStatus);
                } catch (error) { setConfiguredStatus(providerStatusIds[provider], true, error.message || 'Could not remove key.'); }
            });
    }
    document.querySelectorAll('.key-toggle').forEach(button => button.addEventListener('click', () => {
        const input = document.getElementById(button.dataset.target);
        if (!input) return;
        input.type = input.type === 'password' ? 'text' : 'password';
        button.textContent = input.type === 'password' ? 'Show' : 'Hide';
    }));

    const updateSpeechFieldStates = () => {
        const provider = speechProviderSelect ? speechProviderSelect.value : 'azure';
        const azureGroup = document.getElementById('azureFields');
        const whisperGroup = document.getElementById('whisperFields');
        const azureNote = document.getElementById('azureFieldsNote');

        if (azureGroup) azureGroup.style.display = provider === 'azure' ? '' : 'none';
        if (whisperGroup) whisperGroup.style.display = provider === 'whisper' ? '' : 'none';
        if (azureNote) azureNote.style.display = provider === 'azure' ? '' : 'none';

        [azureKeyInput, azureRegionInput].forEach(input => {
            if (input) input.disabled = provider !== 'azure';
        });
        [whisperCommandInput, whisperModelInput, whisperLanguageInput, whisperDeviceSelect,
            whisperCaptureModeSelect, whisperResponseTargetSelect, whisperSegmentMsInput].forEach(input => {
            if (input) input.disabled = provider !== 'whisper';
        });
        if (window.refreshCustomSelects) window.refreshCustomSelects();
    };

    const inputs = [
        azureKeyInput,
        azureRegionInput,
        whisperCommandInput,
        whisperModelInput,
        whisperLanguageInput,
        whisperDeviceSelect,
        whisperCaptureModeSelect,
        whisperResponseTargetSelect,
        whisperSegmentMsInput,
        geminiKeyInput,
        openaiModelInput,
        personalDetailsInput,
        candidateResumeInput,
        jobDescriptionInput
    ];

    inputs.forEach(input => {
        if (input) {
            input.addEventListener('change', saveSettings);
            input.addEventListener('blur', saveSettings);
        }
    });

    if (speechProviderSelect) {
        speechProviderSelect.addEventListener('change', () => {
            updateSpeechFieldStates();
            saveSettings();
        });
    }

    if (codingLanguageSelect) {
        codingLanguageSelect.addEventListener('change', (e) => {
            const lang = e.target.value;
            if (window.electronAPI && window.electronAPI.saveSettings) {
                window.electronAPI.saveSettings({ codingLanguage: lang });
            } else {
                saveSettings();
            }
        });
    }

    if (activeSkillSelect) {
        activeSkillSelect.addEventListener('change', (e) => {
            saveSettings();
            window.api.send('update-skill', e.target.value);
        });
    }

    updateSpeechFieldStates();

    const authStatusEl = document.getElementById('authStatus');
    const planStatusEl = document.getElementById('planStatus');
    const authLoginButton = document.getElementById('authLoginButton');
    const authLogoutButton = document.getElementById('authLogoutButton');
    const authSubscribeButton = document.getElementById('authSubscribeButton');
    const authRefreshButton = document.getElementById('authRefreshButton');
    const showSession = window.createSessionPanel?.(authSubscribeButton, () => refreshAuthStatus());

    const picker = document.createElement('div');
    picker.className = 'account-modes';
    picker.innerHTML = '<button type="button" class="btn" data-choice="personal">Use my keys</button><button type="button" class="btn" data-choice="managed">Managed</button>';
    authStatusEl?.after(picker);
    const showChoice = mode => {
        for (const b of picker.children) b.setAttribute('aria-pressed', String(b.dataset.choice === mode));
    };
    window.addEventListener('usage-mode', e => {
        if (e.detail) showChoice(e.detail === 'byok' ? 'personal' : 'managed');
    });
    let afterLogin = false;
    picker.addEventListener('click', async event => {
        const mode = event.target.dataset.choice;
        if (!mode) return;
        for (const b of picker.children) b.disabled = true;
        try {
            const result = await window.electronAPI.changeAccountMode(mode);
            if (result.error === 'AUTH_REQUIRED') {
                afterLogin = true;
                authLoginButton.click();
            } else if (!result.ok) {
                authStatusEl.textContent = result.error === 'STOP_UNCONFIRMED'
                    ? 'Could not confirm the session ended. Personal keys are blocked until the connection recovers.'
                    : 'Account unavailable. Check your connection and retry.';
            } else {
                showChoice(mode);
                await refreshAuthStatus();
            }
        } catch { authStatusEl.textContent = 'Mode change failed. Refresh and try again.'; }
        finally { for (const b of picker.children) b.disabled = false; }
    });
    const renderAuthStatus = (status, reopened) => {
        picker.hidden = !!status?.needsReauth;
        picker.style.display = picker.hidden ? 'none' : '';
        showChoice(status?.preference || (status?.user?.entitlements?.managedAi ? 'managed' : 'personal'));
        showSession?.(status, reopened);
        if (!authStatusEl) return;
        if (!status) {
            authStatusEl.textContent = 'Could not load account status.';
            return;
        }
        if (status.loggedIn && status.user) {
            const sub = status.user.subscription;
            const entitlements = status.user.entitlements || {};
            authStatusEl.textContent = `Signed in as ${status.user.email || status.user.id}`;
            if (planStatusEl) {
                planStatusEl.style.display = 'block';
                if (status.preference === 'personal' && entitlements.managedAi) {
                    planStatusEl.textContent = 'Using personal keys. Managed access is also available.';
                } else if (entitlements.complimentary) {
                    planStatusEl.textContent = `AI + Speech: Managed · Plan: ${sub?.planCode || 'tester'} (full access)`;
                } else if (sub?.status === 'active') {
                    planStatusEl.textContent = `AI + Speech: Managed · Plan: ${sub.planCode || 'pro'} · valid until ${new Date(sub.periodEnd).toLocaleString()}`;
                } else {
                    planStatusEl.textContent = 'AI mode: Your keys (BYOK) · managed access not active for this account';
                }
            }
            if (authLoginButton) authLoginButton.style.display = 'none';
            if (authLogoutButton) authLogoutButton.style.display = 'inline-flex';
            if (authSubscribeButton) {
                const needsSubscribe = status.testCheckout && !entitlements.managedAi;
                if (needsSubscribe && !showSession) {
                    authSubscribeButton.textContent = 'Test checkout';
                    if (planStatusEl && Number.isFinite(status.availableSeconds)) {
                        planStatusEl.textContent += ' · Test balance: ' + Math.floor(status.availableSeconds / 60) + ' min';
                    }
                }
                authSubscribeButton.style.display = needsSubscribe ? 'inline-flex' : 'none';
            }
        } else if (status.sessionPresent || status.loggedIn) {
            // Token still on device; /v1/me just failed (API down / needs re-login for new session format).
            if (status.needsReauth) {
                authStatusEl.textContent = status.error || 'Session expired. Please log in again.';
            } else {
                authStatusEl.textContent = status.error
                    ? `Signed in (session saved). ${status.error}`
                    : 'Signed in (session saved). Could not refresh account details.';
            }
            if (planStatusEl) {
                planStatusEl.style.display = 'block';
                planStatusEl.textContent = status.apiReachable === false
                    ? 'API offline — wait a moment and refresh (hosted server may be waking up), or check your network.'
                    : (status.needsReauth
                        ? 'Session expired — click Log in to refresh your managed access.'
                        : 'If managed AI stopped working, Sign out and Log in once to refresh your session.');
            }
            if (authLoginButton) authLoginButton.style.display = status.needsReauth ? 'inline-flex' : 'none';
            if (authLogoutButton) authLogoutButton.style.display = status.needsReauth ? 'none' : 'inline-flex';
            if (authSubscribeButton) authSubscribeButton.style.display = 'none';
        } else {
            const apiNote = status.apiReachable === false
                ? ' API offline — retry in ~30s (server may be cold-starting).'
                : '';
            authStatusEl.textContent = status.error
                ? `Not signed in (${status.error}).${apiNote}`
                : `Not signed in. Log in for managed AI, or use your own API keys.${apiNote}`;
            if (planStatusEl) {
                planStatusEl.style.display = 'none';
                planStatusEl.textContent = '';
            }
            if (authLoginButton) authLoginButton.style.display = 'inline-flex';
            if (authLogoutButton) authLogoutButton.style.display = 'none';
            if (authSubscribeButton) authSubscribeButton.style.display = 'none';
        }
    };

    const refreshNote = document.createElement('div');
    refreshNote.className = 'settings-note account-refresh-note';
    refreshNote.setAttribute('role', 'status');
    authRefreshButton?.parentElement.after(refreshNote);
    const finishRefresh = ok => {
        if (!authRefreshButton) return;
        authRefreshButton.disabled = false;
        authRefreshButton.removeAttribute('aria-busy');
        authRefreshButton.textContent = ok ? 'Refresh' : 'Retry';
        refreshNote.textContent = ok ? 'Last updated ' + new Date().toLocaleTimeString()
            : 'Could not refresh all account details. Check your connection and retry.';
    };
    let refreshingAccount = false, refreshAgain = false;
    const refreshAuthStatus = async (reopened = false) => {
        if (!window.electronAPI?.authGetStatus) return;
        if (refreshingAccount) { refreshAgain = true; return; }
        refreshingAccount = true;
        if (authRefreshButton) {
            authRefreshButton.disabled = true;
            authRefreshButton.setAttribute('aria-busy', 'true');
            authRefreshButton.textContent = 'Refreshing…';
            refreshNote.textContent = '';
        }
        try {
            if (authStatusEl && !authStatusEl.textContent) authStatusEl.textContent = 'Checking account…';
            if (window.electronAPI.authClearEntitlementCache) {
                await window.electronAPI.authClearEntitlementCache();
            }
            const status = await window.electronAPI.authGetStatus();
            renderAuthStatus(status, reopened);
            finishRefresh(status?.apiReachable && !status.error && !status.refreshFailed);
            if (status?.needsReauth && authRefreshButton) {
                authRefreshButton.hidden = true;
                authRefreshButton.style.display = 'none';
                refreshNote.textContent = 'Log in again to renew your session.';
            } else if (authRefreshButton) {
                authRefreshButton.hidden = false;
                authRefreshButton.style.display = '';
            }
        } catch (error) {
            finishRefresh(false);
            console.error('Failed to load auth status', error);
            if (authStatusEl) authStatusEl.textContent = error.message || 'Could not load account status.';
        } finally {
            refreshingAccount = false;
            if (refreshAgain) {
                refreshAgain = false;
                await refreshAuthStatus();
            }
        }
    };

    if (authLoginButton) {
        authLoginButton.addEventListener('click', async () => {
            try {
                authLoginButton.disabled = true;
                if (authStatusEl) {
                    authStatusEl.textContent = 'Opening browser… finish Google sign-in there. Waiting for session…';
                }
                const result = await window.electronAPI.authLogin();
                if (!result?.success) throw new Error(result?.error || 'Could not complete login');
                if (afterLogin) await window.electronAPI.changeAccountMode('managed');
                await refreshAuthStatus();
            } catch (error) {
                if (authStatusEl) authStatusEl.textContent = error.message || 'Login failed.';
                if (authLoginButton) authLoginButton.style.display = 'inline-flex';
                if (authLogoutButton) authLogoutButton.style.display = 'none';
            } finally {
                afterLogin = false;
                authLoginButton.disabled = false;
            }
        });
    }

    if (authLogoutButton) {
        authLogoutButton.addEventListener('click', async () => {
            try {
                await window.electronAPI.authLogout();
                showSession?.(null);
                await refreshAuthStatus();
            } catch (error) {
                if (authStatusEl) authStatusEl.textContent = error.message || 'Logout failed.';
            }
        });
    }

    if (authSubscribeButton) {
        authSubscribeButton.addEventListener('click', async () => {
            try {
                authSubscribeButton.disabled = true;
                authSubscribeButton.setAttribute('aria-busy','true');
                const checkoutNote = document.querySelector('.usage-notice');
                if (checkoutNote) {
                    delete checkoutNote.dataset.kind;
                    checkoutNote.textContent = 'Opening Razorpay test checkout…';
                }
                if (planStatusEl) {
                    planStatusEl.style.display = 'block';
                    planStatusEl.textContent = 'Opening checkout…';
                }
                const result = await window.electronAPI.authStartCheckout(authSubscribeButton.dataset.planId);
                if (!result?.ok) throw new Error(result?.message || 'Checkout failed');
                if (showSession) {
                    await refreshAuthStatus(true);
                    return;
                }
                if (result.complimentary) {
                    await refreshAuthStatus();
                    return;
                }
                if (planStatusEl) {
                    planStatusEl.textContent = result.status === 'paid'
                        ? 'Already paid. Click Refresh to check your minutes.'
                        : 'Complete the test payment in the browser, then click Refresh.';
                }
            } catch (error) {
                if (planStatusEl) {
                    planStatusEl.style.display = 'block';
                    planStatusEl.textContent = error.message || 'Checkout failed.';
                    const note = document.querySelector('.usage-notice');
                    if (note) note.textContent = planStatusEl.textContent;
                }
            } finally {
                authSubscribeButton.removeAttribute('aria-busy');
                authSubscribeButton.disabled = !!showSession && !authSubscribeButton.dataset.planId;
            }
        });
    }

    if (authRefreshButton) {
        authRefreshButton.addEventListener('click', () => refreshAuthStatus());
    }

    if (window.electronAPI?.onAuthChanged) {
        window.electronAPI.onAuthChanged((payload) => {
            if (payload?.pending && authStatusEl) {
                authStatusEl.textContent = payload.error || 'Waiting for browser sign-in…';
                if (authLoginButton) authLoginButton.style.display = 'inline-flex';
                if (authLogoutButton) authLogoutButton.style.display = 'none';
                return;
            }
            if (payload?.success && payload.user) {
                refreshAuthStatus();
                return;
            }
            if (payload?.error && !payload.success) {
                if (authStatusEl) authStatusEl.textContent = `Not signed in (${payload.error})`;
                if (authLoginButton) authLoginButton.style.display = 'inline-flex';
                if (authLogoutButton) authLogoutButton.style.display = 'none';
                return;
            }
            refreshAuthStatus();
        });
    }

    const appUpdateStatusNote = document.getElementById('appUpdateStatusNote');
    const appUpdateCheckBtn = document.getElementById('appUpdateCheckBtn');
    const appUpdateSettingsActionBtn = document.getElementById('appUpdateSettingsActionBtn');
    const appUpdateOpenReleaseBtn = document.getElementById('appUpdateOpenReleaseBtn');

    const renderAppUpdateStatus = (status) => {
        if (!appUpdateStatusNote || !status) return;
        const current = status.currentVersion || '—';
        if (status.installerOpened) {
            appUpdateStatusNote.textContent = status.message;
        } else if (status.error && status.updateRequired !== 'none') {
            appUpdateStatusNote.textContent = 'Update failed. Retry or open the releases page.';
        } else if (status.updateRequired === 'hard') {
            appUpdateStatusNote.textContent = `v${current} — update required${status.minimumVersion ? ` (min ${status.minimumVersion})` : ''}. ${status.message || ''}`.trim();
        } else if (status.updateRequired === 'soft') {
            appUpdateStatusNote.textContent = `v${current} — newer build available${status.latestVersion ? ` (${status.latestVersion})` : ''}.`;
        } else if (status.error) {
            appUpdateStatusNote.textContent = `v${current} — could not check for updates. Try again later.`;
        } else if (!status.checkedAt) {
            appUpdateStatusNote.textContent = 'Checking for updates…';
        } else {
            appUpdateStatusNote.textContent = `v${current} — up to date.`;
        }
        if (appUpdateSettingsActionBtn) {
            const show = status.updateRequired === 'soft' || status.updateRequired === 'hard';
            appUpdateSettingsActionBtn.style.display = show ? 'inline-flex' : 'none';
            appUpdateSettingsActionBtn.textContent = status.downloaded
                ? 'Restart & install'
                : (status.downloading ? 'Downloading…' : 'Update now');
            appUpdateSettingsActionBtn.disabled = !!status.downloading;
        }
    };

    if (appUpdateCheckBtn && window.electronAPI?.appUpdateCheck) {
        appUpdateCheckBtn.addEventListener('click', async () => {
            appUpdateCheckBtn.disabled = true;
            try {
                const status = await window.electronAPI.appUpdateCheck();
                renderAppUpdateStatus(status);
            } catch (error) {
                if (appUpdateStatusNote) appUpdateStatusNote.textContent = error.message || 'Update check failed.';
            } finally {
                appUpdateCheckBtn.disabled = false;
            }
        });
    }
    if (appUpdateSettingsActionBtn && window.electronAPI) {
        appUpdateSettingsActionBtn.addEventListener('click', async () => {
            try {
                const status = window.electronAPI.appUpdateGetStatus
                    ? await window.electronAPI.appUpdateGetStatus()
                    : null;
                if (status?.downloaded && window.electronAPI.appUpdateInstall) {
                    await window.electronAPI.appUpdateInstall();
                } else if (window.electronAPI.appUpdateDownload) {
                    await window.electronAPI.appUpdateDownload();
                }
            } catch (error) {
                if (appUpdateStatusNote) appUpdateStatusNote.textContent = error.message || 'Update failed.';
            }
        });
    }
    if (appUpdateOpenReleaseBtn && window.electronAPI?.appUpdateOpenRelease) {
        appUpdateOpenReleaseBtn.addEventListener('click', () => {
            window.electronAPI.appUpdateOpenRelease();
        });
    }
    let receivedUpdateStatus = false;
    if (window.electronAPI?.onAppUpdateStatus) {
        window.electronAPI.onAppUpdateStatus(status => {
            receivedUpdateStatus = true;
            renderAppUpdateStatus(status);
        });
    }
    if (window.electronAPI?.appUpdateGetStatus) {
        window.electronAPI.appUpdateGetStatus().then(status => {
            if (!receivedUpdateStatus) renderAppUpdateStatus(status);
        }).catch(() => {});
    }

    setTimeout(() => {
        requestCurrentSettings();
        refreshAuthStatus();
    }, 200);

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            window.api.send('close-settings');
        }
    });

    logger.info('Settings UI ready (tabbed layout)');
});
