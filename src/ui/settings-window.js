document.addEventListener('DOMContentLoaded', () => {
    const logger = {
        info: (...args) => console.log('[SettingsWindowUI]', ...args)
    };

    const CONTEXT_MAX_CHARS = 50000;

    const arrayBufferToBase64 = (arrayBuffer) => {
        const bytes = new Uint8Array(arrayBuffer);
        const chunk = 0x8000;
        let binary = '';
        for (let i = 0; i < bytes.length; i += chunk) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
        }
        return btoa(binary);
    };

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
    const windowGapInput = document.getElementById('windowGap');
    const codingLanguageSelect = document.getElementById('codingLanguage');
    const activeSkillSelect = document.getElementById('activeSkill');
    const iconGrid = document.getElementById('iconGrid');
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
                const result = await window.electronAPI.parseContextFile({
                    name: file.name,
                    mimeType: file.type || '',
                    dataBase64: arrayBufferToBase64(buffer),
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
            window.api.send('close-settings');
        });
    }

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
        if (windowGapInput) windowGapInput.value = settings.windowGap || '';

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

        const selectedIcon = settings.selectedIcon || settings.appIcon;
        if (selectedIcon && iconGrid) {
            const iconOptions = iconGrid.querySelectorAll('.icon-option');
            iconOptions.forEach(option => {
                if (option.dataset.icon === selectedIcon) {
                    option.classList.add('selected');
                } else {
                    option.classList.remove('selected');
                }
            });
        }

        updateSpeechFieldStates();
        if (window.refreshCustomSelects) window.refreshCustomSelects();

        if (settings && settings._openTab) {
            showPanel(settings._openTab);
        }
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
        if (windowGapInput) settings.windowGap = windowGapInput.value;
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
        windowGapInput,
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

    const initializeIconGrid = () => {
        if (!iconGrid) return;

        const icons = [
            { key: 'terminal', name: 'Terminal', src: './assests/icons/terminal.png' },
            { key: 'activity', name: 'Activity', src: './assests/icons/activity.png' },
            { key: 'settings', name: 'Settings', src: './assests/icons/settings.png' }
        ];

        iconGrid.innerHTML = '';

        icons.forEach(icon => {
            const iconElement = document.createElement('div');
            iconElement.className = 'icon-option';
            iconElement.dataset.icon = icon.key;

            const img = document.createElement('img');
            img.src = icon.src;
            img.alt = icon.name;
            img.onerror = () => {
                const altPaths = [
                    `./assests/${icon.key}.png`,
                    `./assets/icons/${icon.key}.png`,
                    `./assets/${icon.key}.png`
                ];
                let pathIndex = 0;
                const tryNextPath = () => {
                    if (pathIndex < altPaths.length) {
                        img.src = altPaths[pathIndex];
                        pathIndex++;
                    } else {
                        img.style.display = 'none';
                    }
                };
                img.onerror = tryNextPath;
                tryNextPath();
            };

            const label = document.createElement('div');
            label.textContent = icon.name;

            iconElement.appendChild(img);
            iconElement.appendChild(label);

            iconElement.addEventListener('click', () => {
                iconGrid.querySelectorAll('.icon-option').forEach(opt => {
                    opt.classList.remove('selected');
                });
                iconElement.classList.add('selected');
                window.api.send('save-settings', { selectedIcon: icon.key });
            });

            iconGrid.appendChild(iconElement);
        });
    };

    initializeIconGrid();

    const authStatusEl = document.getElementById('authStatus');
    const planStatusEl = document.getElementById('planStatus');
    const authLoginButton = document.getElementById('authLoginButton');
    const authLogoutButton = document.getElementById('authLogoutButton');
    const authSubscribeButton = document.getElementById('authSubscribeButton');
    const authRefreshButton = document.getElementById('authRefreshButton');

    const renderAuthStatus = (status) => {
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
                if (entitlements.complimentary) {
                    planStatusEl.textContent = `AI + Speech: Managed · Plan: ${sub?.planCode || 'tester'} (full access)`;
                } else if (sub?.status === 'active') {
                    planStatusEl.textContent = `AI + Speech: Managed · Plan: ${sub.planCode || 'pro'} · active`;
                } else {
                    planStatusEl.textContent = 'AI mode: Your keys (BYOK) · managed access not active for this account';
                }
            }
            if (authLoginButton) authLoginButton.style.display = 'none';
            if (authLogoutButton) authLogoutButton.style.display = 'inline-flex';
            if (authSubscribeButton) {
                const needsSubscribe = !entitlements.managedAi;
                authSubscribeButton.style.display = needsSubscribe ? 'inline-flex' : 'none';
            }
        } else if (status.sessionPresent || status.loggedIn) {
            // Token still on device; /v1/me just failed (API down / wrong URL).
            authStatusEl.textContent = status.error
                ? `Signed in (session saved). ${status.error}`
                : 'Signed in (session saved). Could not refresh account details.';
            if (planStatusEl) {
                planStatusEl.style.display = 'block';
                planStatusEl.textContent = status.apiReachable === false
                    ? 'API offline — start local server or check OPENCLUELY_API_URL.'
                    : 'Account refresh failed — try Refresh after the API is reachable.';
            }
            if (authLoginButton) authLoginButton.style.display = 'none';
            if (authLogoutButton) authLogoutButton.style.display = 'inline-flex';
            if (authSubscribeButton) authSubscribeButton.style.display = 'none';
        } else {
            const apiNote = status.apiReachable === false
                ? ' API offline — check Railway / local server.'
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

    const refreshAuthStatus = async () => {
        if (!window.electronAPI?.authGetStatus) return;
        try {
            if (authStatusEl) authStatusEl.textContent = 'Checking account…';
            if (window.electronAPI.authClearEntitlementCache) {
                await window.electronAPI.authClearEntitlementCache();
            }
            const status = await window.electronAPI.authGetStatus();
            renderAuthStatus(status);
        } catch (error) {
            console.error('Failed to load auth status', error);
            if (authStatusEl) authStatusEl.textContent = error.message || 'Could not load account status.';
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
                if (result.user) {
                    renderAuthStatus({
                        loggedIn: true,
                        user: result.user,
                        apiReachable: true,
                    });
                } else {
                    await refreshAuthStatus();
                }
            } catch (error) {
                if (authStatusEl) authStatusEl.textContent = error.message || 'Login failed.';
                if (authLoginButton) authLoginButton.style.display = 'inline-flex';
                if (authLogoutButton) authLogoutButton.style.display = 'none';
            } finally {
                authLoginButton.disabled = false;
            }
        });
    }

    if (authLogoutButton) {
        authLogoutButton.addEventListener('click', async () => {
            try {
                await window.electronAPI.authLogout();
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
                if (planStatusEl) {
                    planStatusEl.style.display = 'block';
                    planStatusEl.textContent = 'Opening checkout…';
                }
                const result = await window.electronAPI.authStartCheckout();
                if (!result?.ok) throw new Error(result?.message || 'Checkout failed');
                if (result.complimentary) {
                    await refreshAuthStatus();
                    return;
                }
                if (planStatusEl) {
                    planStatusEl.textContent = 'Complete payment in the browser, then click Refresh.';
                }
            } catch (error) {
                if (planStatusEl) {
                    planStatusEl.style.display = 'block';
                    planStatusEl.textContent = error.message || 'Checkout failed.';
                }
            } finally {
                authSubscribeButton.disabled = false;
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
                renderAuthStatus({ loggedIn: true, user: payload.user, apiReachable: true });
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
