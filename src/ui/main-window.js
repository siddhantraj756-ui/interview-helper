// Simple logger for renderer process
const logger = {
    info: (...args) => console.log('[MainWindowUI]', ...args),
    debug: (...args) => console.log('[MainWindowUI DEBUG]', ...args),
    error: (...args) => console.error('[MainWindowUI ERROR]', ...args),
    warn: (...args) => console.warn('[MainWindowUI WARN]', ...args)
};

class MainWindowUI {
    constructor() {
        this.isInteractive = false;
        this.isHidden = false;
        this.currentSkill = 'dsa'; // Default, will be updated from settings
        this.statusDot = null;
        this.skillIndicator = null;
        this.micButton = null;
        this.isRecording = false;
        this.speechAvailable = false; // track availability
        this._popoverHideTimeout = null;
        // Renderer-side audio capture state (used for Whisper on Windows)
        this._audioContext = null;
        this._mediaStream = null;
        this._scriptNode = null;
        this._captureInterval = null;
        this._captureGeneration = 0;
        this._captureStarting = false;
        this._captureActive = false;
        this._captureRequestPending = false;
        this._captureRetryRequested = false;
        this._audioRequestId = null;
        this._captureRequestId = null;
        this.hubExpanded = false;
        this.hubTab = 'conversation';
        
        // Define available skills for navigation
        this.availableSkills = [
            'dsa',
            'interview'
        ];
        
        this.init();
    }

    async init() {
        try {
            this.setupElements();
            this.setupEventListeners();
            window.addEventListener('app-dropdown-visibility-change', () => this.resizeWindowToContent());
            
            // Load current skill from settings
            await this.loadCurrentSkill();
            
            // Load current interaction state
            await this.loadCurrentInteractionState();
            
            // Fetch speech availability
            await this.loadSpeechAvailability();
            
            this.updateSkillIndicator();
            this.updateAllElementStates(); // Update all elements with current state
            this.resizeWindowToContent();
            
            logger.info('Main window UI initialized', {
                component: 'MainWindowUI',
                skill: this.currentSkill,
                interactive: this.isInteractive
            });

            // Notify the main process that the overlay renderer is ready
            // so it can push the latest speech availability state.
            if (window.electronAPI && window.electronAPI.notifyMainWindowReady) {
                window.electronAPI.notifyMainWindowReady();
            }

            this.setupAppUpdateBanner();
            
        } catch (error) {
            logger.error('Failed to initialize main window UI', {
                component: 'MainWindowUI',
                error: error.message
            });
        }
    }

    async loadCurrentSkill() {
        try {
            if (window.electronAPI && window.electronAPI.getSettings) {
                const settings = await window.electronAPI.getSettings();
                if (settings && settings.activeSkill) {
                    this.currentSkill = settings.activeSkill;
                    logger.debug('Loaded current skill from settings', {
                        component: 'MainWindowUI',
                        skill: this.currentSkill
                    });
                }
            }
        } catch (error) {
            logger.warn('Failed to load current skill from settings', {
                component: 'MainWindowUI',
                error: error.message
            });
        }
    }

    async loadCurrentInteractionState() {
        try {
            // Request current interaction state from main process
            if (window.electronAPI && window.electronAPI.getWindowStats) {
                const stats = await window.electronAPI.getWindowStats();
                if (stats && typeof stats.isInteractive === 'boolean') {
                    this.isInteractive = stats.isInteractive;
                    logger.debug('Loaded current interaction state', {
                        component: 'MainWindowUI',
                        interactive: this.isInteractive
                    });
                }
            }
        } catch (error) {
            // If we can't get the state, assume non-interactive (safer default)
            this.isInteractive = false;
            logger.warn('Failed to load current interaction state, defaulting to non-interactive', {
                component: 'MainWindowUI',
                error: error.message
            });
        }
    }

    async loadSpeechAvailability() {
        try {
            if (window.electronAPI && window.electronAPI.getSpeechAvailability) {
                this.speechAvailable = await window.electronAPI.getSpeechAvailability();
                this.applyMicVisibility();
            }
        } catch (e) {
            this.speechAvailable = false;
            this.applyMicVisibility();
        }
    }

    applyMicVisibility() {
        if (this.micButton) {
            if (this.speechAvailable) {
                this.micButton.style.display = '';
            } else {
                this.micButton.style.display = 'none';
            }
            // Resize to reflect layout change
            setTimeout(() => this.resizeWindowToContent(), 50);
        }
    }

    updateAllElementStates() {
        // Update all interactive elements with current state
        this.updateStatusDot();
        this.updateSkillIndicatorState();
        this.updateMicButtonState();
        this.updateSettingsIndicatorState();
    }

    updateStatusDot() {
        if (this.statusDot) {
            logger.debug('Updating status dot', {
                component: 'MainWindowUI',
                isInteractive: this.isInteractive,
                currentClasses: this.statusDot.className
            });
            
            // Remove both classes first
            this.statusDot.classList.remove('interactive', 'non-interactive');
            
            // Add the appropriate class
            if (this.isInteractive) {
                this.statusDot.classList.add('interactive');
            } else {
                this.statusDot.classList.add('non-interactive');
            }
            
            logger.debug('Status dot updated', {
                component: 'MainWindowUI',
                interactive: this.isInteractive,
                newClasses: this.statusDot.className
            });
        } else {
            logger.error('Status dot element not found');
        }
    }

    updateSkillIndicatorState() {
        if (this.skillIndicator) {
            // Remove both classes first
            this.skillIndicator.classList.remove('interactive', 'non-interactive');
            
            // Add the appropriate class
            if (this.isInteractive) {
                this.skillIndicator.classList.add('interactive');
            } else {
                this.skillIndicator.classList.add('non-interactive');
            }
            
            logger.debug('Skill indicator state updated', {
                component: 'MainWindowUI',
                interactive: this.isInteractive,
                classes: this.skillIndicator.className
            });
        }
    }

    updateMicButtonState() {
        if (this.micButton) {
            // Also hide when unavailable
            this.applyMicVisibility();
            // Remove both classes first
            this.micButton.classList.remove('interactive', 'non-interactive');
            
            // Add the appropriate class
            if (this.isInteractive) {
                this.micButton.classList.add('interactive');
            } else {
                this.micButton.classList.add('non-interactive');
            }
            
            // Update button state
            this.micButton.disabled = !this.isInteractive;
            
            logger.debug('Mic button state updated', {
                component: 'MainWindowUI',
                interactive: this.isInteractive,
                disabled: !this.isInteractive
            });
        }
    }

    updateSettingsIndicatorState() {
        if (this.settingsIndicator) {
            // Remove both classes first
            this.settingsIndicator.classList.remove('interactive', 'non-interactive');
            
            // Add the appropriate class
            if (this.isInteractive) {
                this.settingsIndicator.classList.add('interactive');
            } else {
                this.settingsIndicator.classList.add('non-interactive');
            }
            
            logger.debug('Settings indicator state updated', {
                component: 'MainWindowUI',
                interactive: this.isInteractive
            });
        } else {
            logger.debug('Settings indicator not found, skipping state update');
        }
    }

    resizeWindowToContent() {
        // Wait for DOM to fully render
        setTimeout(() => {
            const hubRoot = document.getElementById('hubRoot') || document.body;
            if (!hubRoot || !window.electronAPI || !window.electronAPI.resizeWindow) return;

            const rootRect = hubRoot.getBoundingClientRect();
            let width = Math.ceil(rootRect.width);
            let height = Math.ceil(rootRect.height);

            // If shortcuts popover is visible, extend height to fit it
            if (this.shortcutsPopover && this.shortcutsPopover.classList.contains('is-open')) {
                const popRect = this.shortcutsPopover.getBoundingClientRect();
                height = Math.max(height, Math.ceil(36 + popRect.height + 8));
            }

            const openDropdown = document.querySelector('.custom-select-menu:not([hidden])');
            if (openDropdown) {
                const dropdownRect = openDropdown.getBoundingClientRect();
                height = Math.max(height, Math.ceil(dropdownRect.bottom + 8));
            }

            if (this.hubExpanded) {
                width = this.hubTab === 'settings' ? 720 : 840;
                height = Math.max(height, this.hubTab === 'settings' ? 600 : 520);
            }
                
            logger.debug('Resizing window to content', {
                width,
                height,
                hubExpanded: this.hubExpanded,
                hubTab: this.hubTab,
                component: 'MainWindowUI'
            });
                
            window.electronAPI.resizeWindow(width, height);
        }, 100);
    }

    applyHubUi(tab, { expanded = true } = {}) {
        const nextTab = tab === 'settings' ? 'settings' : 'conversation';
        this.hubExpanded = !!expanded;
        this.hubTab = nextTab;

        const hubPanel = document.getElementById('hubPanel');
        const conversationPanel = document.getElementById('hub-panel-conversation');
        const settingsPanel = document.getElementById('hub-panel-settings');
        const collapseBtn = document.getElementById('hubCollapseButton');
        const collapseSep = document.getElementById('hubCollapseSep');
        const chatBtn = document.getElementById('hubChatButton');
        const settingsBtn = document.getElementById('hubSettingsButton');

        if (hubPanel) {
            hubPanel.classList.toggle('is-open', this.hubExpanded);
            hubPanel.dataset.tab = nextTab;
            hubPanel.setAttribute('aria-hidden', this.hubExpanded ? 'false' : 'true');
        }
        if (conversationPanel) conversationPanel.classList.toggle('is-active', this.hubExpanded && nextTab === 'conversation');
        if (settingsPanel) settingsPanel.classList.toggle('is-active', this.hubExpanded && nextTab === 'settings');
        if (collapseBtn) collapseBtn.style.display = this.hubExpanded ? '' : 'none';
        if (collapseSep) collapseSep.style.display = this.hubExpanded ? '' : 'none';
        if (chatBtn) chatBtn.classList.toggle('is-active-hub', this.hubExpanded && nextTab === 'conversation');
        if (settingsBtn) settingsBtn.classList.toggle('is-active-hub', this.hubExpanded && nextTab === 'settings');

        if (this.hubExpanded && nextTab === 'settings') {
            window.dispatchEvent(new CustomEvent('hub-settings-opened'));
        }

        this.resizeWindowToContent();
    }

    setHubTab(tab, { forceExpand = true, syncMain = true } = {}) {
        const nextTab = tab === 'settings' ? 'settings' : 'conversation';
        if (!forceExpand && this.hubExpanded && this.hubTab === nextTab) {
            this.collapseHub();
            return;
        }

        this.applyHubUi(nextTab, { expanded: true });

        // Keep main-process hubExpanded/hubTab in sync (shortcuts + showAllWindows).
        // Skip when applying an open-hub-tab event from main to avoid a loop.
        if (syncMain && window.electronAPI && window.electronAPI.expandHub) {
            window.electronAPI.expandHub(nextTab).catch((error) => {
                logger.warn('Failed to sync hub expand with main process', {
                    error: error && error.message,
                });
            });
        }
    }

    collapseHub({ syncMain = true } = {}) {
        this.applyHubUi(this.hubTab || 'conversation', { expanded: false });

        if (syncMain && window.electronAPI && window.electronAPI.collapseHub) {
            window.electronAPI.collapseHub().catch((error) => {
                logger.warn('Failed to sync hub collapse with main process', {
                    error: error && error.message,
                });
            });
        }
    }

    toggleHubTab(tab) {
        const nextTab = tab === 'settings' ? 'settings' : 'conversation';
        if (this.hubExpanded && this.hubTab === nextTab) {
            this.collapseHub();
            return;
        }
        this.setHubTab(nextTab, { forceExpand: true });
    }

    setupElements() {
        this.statusDot = document.getElementById('statusDot');
        this.skillIndicator = document.getElementById('skillIndicator');
        this.settingsIndicator = document.getElementById('settingsIndicator'); // Optional
        // Overlay mic removed — listening is chat mic + Alt+R only (avoids parallel Azure sessions).
        this.micButton = null;
        this.infoButton = document.getElementById('infoButton');
        this.shortcutsPopover = document.getElementById('shortcutsPopover');
        this.hubChatButton = document.getElementById('hubChatButton');
        this.hubSettingsButton = document.getElementById('hubSettingsButton');
        this.hubCollapseButton = document.getElementById('hubCollapseButton');

        // NEW: Screenshot button is the first .command-item without id
        const commandItems = document.querySelectorAll('.command-tab > .command-item');
        this.screenshotButton = commandItems && commandItems[0];

    if (!this.statusDot || !this.skillIndicator || !this.screenshotButton) {
            throw new Error('Required UI elements not found');
        }

        // Screenshot click handler
        this.screenshotButton.addEventListener('click', () => {
            if (this.isInteractive && window.electronAPI && window.electronAPI.takeScreenshot) {
                window.electronAPI.takeScreenshot();
            }
        });

        if (this.hubChatButton) {
            this.hubChatButton.addEventListener('click', () => {
                if (!this.isInteractive) return;
                this.toggleHubTab('conversation');
            });
        }
        if (this.hubSettingsButton) {
            this.hubSettingsButton.addEventListener('click', () => {
                if (!this.isInteractive) return;
                this.toggleHubTab('settings');
            });
        }
        if (this.hubCollapseButton) {
            this.hubCollapseButton.addEventListener('click', () => {
                if (!this.isInteractive) return;
                this.collapseHub();
            });
        }

        if (window.electronAPI && window.electronAPI.receive) {
            // electronAPI.receive forwards (event, ...args) — unwrap payload.
            // syncMain:false avoids expandHub → open-hub-tab → setHubTab loops.
            window.electronAPI.receive('open-hub-tab', (_event, payload) => {
                const tab = payload && payload.tab === 'settings' ? 'settings' : 'conversation';
                this.setHubTab(tab, { forceExpand: true, syncMain: false });
            });
            window.electronAPI.receive('hub-collapse', () => {
                this.collapseHub({ syncMain: false });
            });
        }

        // Skill indicator click handler switches between the two supported modes.
        this.skillIndicator.addEventListener('click', () => {
            if (!this.isInteractive) return;
            const newSkill = this.currentSkill === 'dsa' ? 'interview' : 'dsa';
            if (window.electronAPI && window.electronAPI.updateActiveSkill) {
                window.electronAPI.updateActiveSkill(newSkill).then(() => {
                    this.handleSkillActivated(newSkill);
                }).catch(error => {
                    logger.error('Failed to toggle active skill', {
                        component: 'MainWindowUI',
                        error: error.message
                    });
                });
            } else {
                this.handleSkillActivated(newSkill);
            }
        });

        // Check for required elements (settingsIndicator is optional)
        if (this.settingsIndicator) {
            this.settingsIndicator.addEventListener('click', () => {
                if (this.isInteractive) {
                    this.showSettingsMenu();
                }
            });
        }

        // Language dropdown
        this.languageSelect = document.getElementById('codingLanguage');
        if (this.languageSelect) {
            // Set default to C++ if no value is set
            this.languageSelect.value = 'cpp';
            
            // Initialize with current setting
            if (window.electronAPI && window.electronAPI.getSettings) {
                window.electronAPI.getSettings().then(settings => {
                    if (settings && settings.codingLanguage) {
                        this.languageSelect.value = settings.codingLanguage;
                        window.refreshCustomSelect(this.languageSelect);
                    } else {
                        // Save C++ as default if no language is set
                        this.languageSelect.value = 'cpp';
                        window.refreshCustomSelect(this.languageSelect);
                        window.electronAPI.saveSettings({ codingLanguage: 'cpp' });
                    }
                }).catch(() => {
                    // Fallback to C++ on error
                    this.languageSelect.value = 'cpp';
                    window.refreshCustomSelect(this.languageSelect);
                });
            }

            this.languageSelect.addEventListener('change', (e) => {
                const lang = e.target.value;
                if (window.electronAPI && window.electronAPI.saveSettings) {
                    window.electronAPI.saveSettings({ codingLanguage: lang });
                }
                // Resize for any width change
                setTimeout(() => {
                    const commandTab = document.querySelector('.command-tab');
                    if (commandTab && window.electronAPI && window.electronAPI.resizeWindow) {
                        const rect = commandTab.getBoundingClientRect();
                        window.electronAPI.resizeWindow(Math.ceil(rect.width), Math.ceil(rect.height));
                    }
                }, 50);
            });
        }

        // Info button / shortcuts popover
        if (this.infoButton && this.shortcutsPopover) {
            this.infoButton.addEventListener('click', (e) => {
                if (!this.isInteractive) return;
                e.stopPropagation();
                this.toggleShortcutsPopover();
            });

            // Hover to show
            this.infoButton.addEventListener('mouseenter', () => {
                if (!this.isInteractive) return;
                this.showShortcutsPopover();
            });
            // Queue hide when leaving the button
            this.infoButton.addEventListener('mouseleave', () => this.queueHideShortcutsPopover());

            // Keep open when hovering popover
            this.shortcutsPopover.addEventListener('mouseenter', () => {
                if (this._popoverHideTimeout) {
                    clearTimeout(this._popoverHideTimeout);
                    this._popoverHideTimeout = null;
                }
            });
            // Hide after a small delay when leaving popover
            this.shortcutsPopover.addEventListener('mouseleave', () => this.queueHideShortcutsPopover());

            // Close on outside click
            document.addEventListener('click', (e) => {
                if (!this.shortcutsPopover) return;
                const isClickInside = this.shortcutsPopover.contains(e.target) || this.infoButton.contains(e.target);
                if (!isClickInside && this.shortcutsPopover.classList.contains('is-open')) {
                    this.hideShortcutsPopover();
                }
            });

            // Close on Escape
            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape' && this.shortcutsPopover && this.shortcutsPopover.classList.contains('is-open')) {
                    this.hideShortcutsPopover();
                }
            });
        }
    }

    setupEventListeners() {
        if (window.electronAPI) {
            // Fix interaction mode change listener
            window.electronAPI.onInteractionModeChanged((event, interactive) => {
                logger.debug('Interaction mode changed received:', interactive);
                this.handleInteractionModeChanged(interactive);
            });

            window.electronAPI.onRecordingStarted(() => {
                this.handleRecordingStarted();
            });

            window.electronAPI.onSystemAudioCaptureRequested((_event, data) => {
                this._captureRequestId = data && data.requestId || this._audioRequestId;
                this._startRendererAudioCapture(this._captureRequestId);
            });

            window.electronAPI.onRecordingStopped(() => {
                this.handleRecordingStopped();
            });

            window.electronAPI.onSkillChanged((event, data) => {
                if (data && data.skill) {
                    this.handleSkillChanged(data);
                }
            });

            window.electronAPI.onSpeechAvailability((event, data) => {
                this.speechAvailable = !!(data && data.available);
                this.applyMicVisibility();
            });

            // Listen for coding language changes from other windows
            window.electronAPI.onCodingLanguageChanged((event, data) => {
                if (data && data.language && this.languageSelect) {
                    // avoid clobbering if same value
                    if (this.languageSelect.value !== data.language) {
                        this.languageSelect.value = data.language;
                        window.refreshCustomSelect(this.languageSelect);
                    }
                    logger.debug('Language updated from other window', {
                        component: 'MainWindowUI',
                        language: data.language
                    });
                }
            });

            // Listen for main window shown event to refresh speech availability
            window.electronAPI.onMainWindowShown(() => {
                logger.debug('Main window shown - refreshing speech availability', {
                    component: 'MainWindowUI'
                });
                this.loadSpeechAvailability();
            });
            
            // Alt+R is handled only by the main-process global shortcut so we
            // never double-start Azure speech (error 4429) from overlay + global.
        }
        
        // Also listen via the api interface for backup
        if (window.api) {
            
            window.api.receive('interaction-mode-changed', (interactive) => {
                logger.debug('Interaction mode changed via api:', interactive);
                this.handleInteractionModeChanged(interactive);
            });
            
            window.api.receive('skill-updated', (data) => {
                logger.info('Skill updated event received from main process:', data);
                if (data && data.skill) {
                    this.handleSkillChanged(data);
                } else if (typeof data === 'string') {
                    // Handle case where skill is passed directly as string
                    this.handleSkillChanged({ skill: data });
                } else {
                    logger.warn('Skill updated event received but no skill data found:', data);
                }
            });
            
            // Listen for skill updates from settings window  
            window.api.receive('update-skill', (skill) => {
                logger.info('Direct skill update received from settings:', skill);
                this.handleSkillChanged({ skill: skill });
            });
        } else {
            logger.error('window.api not available - event listeners not set up!');
        }
        
        // Keyboard shortcuts
        this.setupKeyboardShortcuts();
        
        // Settings shortcut
        this.setupSettingsShortcut();
    }

    handleLLMResponse(data) {
        const skill = data.skill || data.metadata?.skill || 'General';
        const skillNames = {
            'dsa': 'DSA',
            'interview': 'Interview',
            'behavioral': 'Behavioral', 
            'sales': 'Sales',
            'presentation': 'Presentation',
            'data-science': 'Data Science',
            'programming': 'Programming',
            'devops': 'DevOps',
            'system-design': 'System Design',
            'negotiation': 'Negotiation'
        };
        
        const displaySkill = skillNames[skill] || skill.toUpperCase();
        
        logger.info('LLM response received', {
            component: 'MainWindowUI',
            skill: skill,
            displaySkill: displaySkill
        });
    }

    handleLLMError(data) {
        logger.error('LLM error received', {
            component: 'MainWindowUI',
            error: data.error
        });
    }

    setupKeyboardShortcuts() {
        document.addEventListener('keydown', (e) => {
            if (e.metaKey && e.key === '\\') {
                this.isHidden = !this.isHidden;
                if (this.isHidden) {
                    this.showHiddenIndicator();
                }
            }
            
            // Handle Cmd + Arrow keys based on interaction mode
            if (e.metaKey && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
                e.preventDefault();

                if (this.isInteractive) {
                    // Interactive mode: Cmd + Up/Down for skill navigation
                    if (e.key === 'ArrowUp') {
                        this.navigateSkill(-1); // Previous skill
                    } else if (e.key === 'ArrowDown') {
                        this.navigateSkill(1); // Next skill
                    } else {
                    }
                    // Left/Right arrows do nothing in interactive mode
                } else {
                    // Non-interactive mode: Cmd + Arrow keys for window movement
                    this.moveWindow(e.key);
                }
            }
            
            // Alt+A is handled globally by the main process
            // No need to handle it here since it needs to work even when windows are non-interactive
        });
    }

    handleInteractionModeChanged(interactive) {
        logger.info('Handling interaction mode change', {
            component: 'MainWindowUI',
            newState: interactive,
            previousState: this.isInteractive
        });
        
        // Update the internal state
        this.isInteractive = interactive;
        
        // Update all UI elements to reflect the new state
        this.updateAllElementStates();

        // Auto-hide popover when leaving interactive mode
        if (!this.isInteractive && this.shortcutsPopover && this.shortcutsPopover.style.display !== 'none') {
            this.hideShortcutsPopover();
        }
        
        // Update skill indicator tooltip
        this.updateSkillIndicator();
        
        logger.info('Interaction mode change completed', {
            component: 'MainWindowUI',
            interactive: this.isInteractive,
            statusDotClass: this.statusDot ? this.statusDot.className : 'not found',
            skillIndicatorClass: this.skillIndicator ? this.skillIndicator.className : 'not found'
        });
    }

    handleSkillChanged(data) {
        const oldSkill = this.currentSkill;
        this.currentSkill = data.skill;
        
        logger.info('Handling skill change', {
            component: 'MainWindowUI',
            oldSkill: oldSkill,
            newSkill: data.skill,
            skillIndicatorExists: !!this.skillIndicator
        });
        
        this.updateSkillIndicator();
        
        logger.info('Skill changed successfully', {
            component: 'MainWindowUI',
            skill: data.skill
        });
    }

    handleSkillActivated(skillName) {
        this.currentSkill = skillName;
        this.updateSkillIndicator();
        
        logger.info('Skill activated', {
            component: 'MainWindowUI',
            skill: skillName
        });
    }

    handleScreenshotRequest() {
        logger.debug('Screenshot request received', { component: 'MainWindowUI' });
    }

    handleRecordingStarted() {
        this.isRecording = true;
        if (this.micButton) {
            this.micButton.classList.add('recording');
        }
        logger.debug('Recording started', { component: 'MainWindowUI' });
    }

    handleRecordingStopped() {
        this.isRecording = false;
        if (this.micButton) {
            this.micButton.classList.remove('recording');
        }
        this._stopRendererAudioCapture();
        if (this._captureRequestId && window.electronAPI?.reportSystemAudioCaptureStopped) {
            window.electronAPI.reportSystemAudioCaptureStopped(this._captureRequestId);
        }
        this._captureRequestId = null;
        logger.debug('Recording stopped', { component: 'MainWindowUI' });
    }

    _usesWindowsLoopback() {
        return navigator.platform.toLowerCase().includes('win');
    }

    _windowsSystemAudioHelp() {
        return 'OpenCluely listens to system audio on Windows (not the microphone). Allow OpenCluely when prompted to share your screen/system audio, then tap the mic again.';
    }

    _friendlyAudioCaptureError(error, { microphoneRequested = false } = {}) {
        const name = String(error?.name || '');
        const message = String(error?.message || error || 'Audio capture failed');
        const denied = name === 'NotAllowedError'
            || /notallowed|permission|denied|not allowed/i.test(`${name} ${message}`);
        if (this._usesWindowsLoopback() && !microphoneRequested) {
            if (denied) return this._windowsSystemAudioHelp();
            if (/did not provide a live audio track|ended before capture was ready|system audio capture permissions/i.test(message)) {
                return `${message} ${this._windowsSystemAudioHelp()}`;
            }
            return message;
        }
        if (denied) {
            return 'Microphone access was blocked. Allow microphone permission for OpenCluely in System Settings, then try again.';
        }
        return message;
    }

    /**
     * Acquire audio for speech: Windows uses system-wide display-media loopback;
     * macOS/Linux use the microphone via getUserMedia (Electron has no loopback).
     */
    async _acquireSpeechAudioStream() {
        if (this._usesWindowsLoopback()) {
            logger.info('Requesting Windows display audio loopback', {
                component: 'MainWindowUI',
                audioRoute: 'system loopback',
                microphoneRequested: false
            });
            const stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
            return {
                stream,
                audioRoute: 'Windows system loopback',
                microphoneRequested: false,
                stopVideoTracks: true
            };
        }

        logger.info('Requesting microphone for speech capture', {
            component: 'MainWindowUI',
            audioRoute: 'microphone',
            microphoneRequested: true,
            platform: navigator.platform
        });
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true
            },
            video: false
        });
        return {
            stream,
            audioRoute: 'Microphone',
            microphoneRequested: true,
            stopVideoTracks: false
        };
    }

    async _startRendererAudioCapture(requestId = this._audioRequestId) {
        let generation = null;
        try {
            if (this._captureRequestPending) {
                this._captureRetryRequested = true;
                return;
            }
            if (this._captureStarting || this._mediaStream) return;
            this._captureStarting = true;
            generation = ++this._captureGeneration;
            this._captureRequestPending = true;

            const { stream, audioRoute, microphoneRequested, stopVideoTracks } =
                await this._acquireSpeechAudioStream();
            this._captureRequestPending = false;

            if (generation !== this._captureGeneration) {
                logger.info('Discarding late audio stream after toggle was turned off', {
                    component: 'MainWindowUI',
                    audioRoute
                });
                stream.getTracks().forEach((track) => track.stop());
                return;
            }

            const audioTracks = stream.getAudioTracks();
            if (!audioTracks.length || audioTracks.some((track) => track.readyState !== 'live')) {
                stream.getTracks().forEach((track) => track.stop());
                throw new Error(
                    microphoneRequested
                        ? 'Microphone did not provide a live audio track. Check microphone permissions in System Settings.'
                        : `System audio loopback did not provide a live audio track. ${this._windowsSystemAudioHelp()}`
                );
            }
            if (stopVideoTracks) {
                stream.getVideoTracks().forEach((track) => track.stop());
            }

            this._mediaStream = stream;
            const audioTrack = audioTracks[0];
            const trackSettings = typeof audioTrack.getSettings === 'function' ? audioTrack.getSettings() : {};
            logger.info('Speech audio track received', {
                component: 'MainWindowUI',
                audioRoute,
                trackLabel: audioTrack.label,
                trackState: audioTrack.readyState,
                trackSettings,
                microphoneRequested
            });
            audioTrack.addEventListener('ended', () => {
                if (generation === this._captureGeneration && this._captureActive) {
                    logger.warn('Speech audio track ended unexpectedly', {
                        component: 'MainWindowUI',
                        audioRoute
                    });
                    window.electronAPI.stopSpeechRecognition();
                }
            }, { once: true });

            const audioContext = new (window.AudioContext || window.webkitAudioContext)({
                sampleRate: 16000
            });
            this._audioContext = audioContext;
            if (audioContext.state === 'suspended') {
                await audioContext.resume();
            }
            if (audioContext.state !== 'running') {
                throw new Error(`Audio processing context did not start (state: ${audioContext.state}).`);
            }

            const source = audioContext.createMediaStreamSource(new MediaStream(audioTracks));
            const bufferSize = 1024;
            const scriptNode = audioContext.createScriptProcessor(bufferSize, 1, 1);
            this._scriptNode = scriptNode;

            scriptNode.onaudioprocess = (event) => {
                if (!this._captureActive || !window.electronAPI || !window.electronAPI.sendAudioChunk) {
                    return;
                }
                const inputData = event.inputBuffer.getChannelData(0);
                const targetRate = 16000;
                const sourceRate = audioContext.sampleRate;
                const outputLength = sourceRate === targetRate
                    ? inputData.length
                    : Math.floor(inputData.length * targetRate / sourceRate);
                const pcm16 = new Int16Array(outputLength);
                for (let i = 0; i < outputLength; i++) {
                    const sourcePosition = i * sourceRate / targetRate;
                    const left = Math.floor(sourcePosition);
                    const right = Math.min(left + 1, inputData.length - 1);
                    const fraction = sourcePosition - left;
                    const sample = sourceRate === targetRate
                        ? inputData[i]
                        : inputData[left] * (1 - fraction) + inputData[right] * fraction;
                    const s = Math.max(-1, Math.min(1, sample));
                    pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
                }
                window.electronAPI.sendAudioChunk(pcm16.buffer);
            };

            source.connect(scriptNode);
            const silentOutput = audioContext.createGain();
            silentOutput.gain.value = 0;
            scriptNode.connect(silentOutput);
            silentOutput.connect(audioContext.destination);

            if (generation !== this._captureGeneration || audioTracks.some((track) => track.readyState !== 'live')) {
                throw new Error(
                    microphoneRequested
                        ? 'Microphone ended before capture was ready.'
                        : `System audio loopback ended before capture was ready. ${this._windowsSystemAudioHelp()}`
                );
            }
            this._captureActive = true;
            window.electronAPI.reportSystemAudioCaptureReady({
                requestId,
                audioRoute,
                microphoneRequested,
                audioTrackLabel: audioTrack.label,
                audioTrackSettings: trackSettings,
                audioContextSampleRate: audioContext.sampleRate,
                outputSampleRate: 16000,
                trackState: audioTrack.readyState
            });

            logger.info('Renderer speech audio capture started', {
                component: 'MainWindowUI',
                audioRoute,
                microphoneRequested,
                audioContextSampleRate: audioContext.sampleRate,
                outputSampleRate: 16000
            });
        } catch (error) {
            const aborted = error?.name === 'AbortError'
              || /AbortError|Error starting capture/i.test(String(error?.message || ''));
            // A superseded/aborted getDisplayMedia (e.g. rapid re-request) should not
            // tear down an in-flight listen session — that caused the AbortError storm.
            const stillCurrent = generation === this._captureGeneration;
            logger.error('Failed to start renderer audio capture', {
                component: 'MainWindowUI',
                errorName: error.name,
                error: error.message,
                aborted,
                stillCurrent,
                stack: error.stack
            });
            if (stillCurrent && !aborted && window.electronAPI && window.electronAPI.reportAudioCaptureError) {
                const friendly = this._friendlyAudioCaptureError(error, {
                    microphoneRequested: !this._usesWindowsLoopback(),
                });
                window.electronAPI.reportAudioCaptureError(friendly, requestId || this._captureRequestId);
            }
            if (stillCurrent && !aborted) {
                try {
                    await window.electronAPI.stopSpeechRecognition();
                } catch (_) { /* ignore */ }
            }
        } finally {
            this._captureStarting = false;
            this._captureRequestPending = false;
            if (this._captureRetryRequested) {
                this._captureRetryRequested = false;
                this._startRendererAudioCapture();
            }
        }
    }

    _stopRendererAudioCapture() {
        try {
            this._captureGeneration++;
            // Always clear starting flags. Leaving _captureStarting true when a
            // getDisplayMedia was pending stranded the next mic-on attempt.
            this._captureStarting = false;
            this._captureRequestPending = false;
            this._captureActive = false;
            this._captureRetryRequested = false;
            if (this._scriptNode) {
                this._scriptNode.disconnect();
                this._scriptNode.onaudioprocess = null;
                this._scriptNode = null;
            }
            if (this._mediaStream) {
                this._mediaStream.getTracks().forEach((track) => track.stop());
                this._mediaStream = null;
            }
            if (this._audioContext) {
                this._audioContext.close().catch(() => {});
                this._audioContext = null;
            }
            if (this._captureInterval) {
                clearInterval(this._captureInterval);
                this._captureInterval = null;
            }
        } catch (error) {
            logger.error('Error stopping renderer audio capture', {
                component: 'MainWindowUI',
                error: error.message
            });
        }
    }

    updateSkillIndicator() {
        const skillNames = {
            'dsa': 'DSA',
            'interview': 'Interview',
            'behavioral': 'Behavioral', 
            'sales': 'Sales',
            'presentation': 'Presentation',
            'data-science': 'Data Science',
            'programming': 'Programming',
            'devops': 'DevOps',
            'system-design': 'System Design',
            'negotiation': 'Negotiation'
        };
        
        logger.info('Updating skill indicator', {
            component: 'MainWindowUI',
            currentSkill: this.currentSkill,
            skillIndicatorExists: !!this.skillIndicator
        });
        
        if (!this.skillIndicator) {
            logger.error('Skill indicator element not found!');
            return;
        }
        
        const skillName = skillNames[this.currentSkill] || this.currentSkill.toUpperCase();
        const skillSpan = this.skillIndicator.querySelector('span');
        
        logger.info('Looking for skill span element', {
            component: 'MainWindowUI',
            spanExists: !!skillSpan,
            skillName: skillName
        });
        
        if (skillSpan) {
            const oldText = skillSpan.textContent;
            skillSpan.textContent = skillName;
                        
            this.skillIndicator.removeAttribute('title');
            
            // Add visual feedback for skill change
            this.animateSkillChange();
            
            logger.info('Skill indicator updated successfully', {
                component: 'MainWindowUI',
                oldText: oldText,
                newText: skillName,
                interactive: this.isInteractive
            });
        } else {
            logger.error('Skill span element not found within skill indicator!');
        }
    }

    animateSkillChange() {
        if (this.skillIndicator) {
            this.skillIndicator.style.transform = 'scale(1.1)';
            this.skillIndicator.style.transition = 'transform 0.2s ease';
            
            setTimeout(() => {
                this.skillIndicator.style.transform = 'scale(1)';
            }, 200);
        }
    }

    navigateSkill(direction) {
        
        if (!this.isInteractive) {
            return;
        }
        
        const currentIndex = this.availableSkills.indexOf(this.currentSkill);
        if (currentIndex === -1) {
            logger.error('Current skill not found in available skills array');
            return;
        }
        
        // Calculate new index with wrapping
        let newIndex = currentIndex + direction;
        if (newIndex >= this.availableSkills.length) {
            newIndex = 0; // Wrap to beginning
        } else if (newIndex < 0) {
            newIndex = this.availableSkills.length - 1; // Wrap to end
        }
        
        const newSkill = this.availableSkills[newIndex];
        
        // Update skill locally and notify main process
        this.currentSkill = newSkill;
        this.updateSkillIndicator();
        
        // Save the skill change via IPC
        if (window.electronAPI && window.electronAPI.updateActiveSkill) {
            window.electronAPI.updateActiveSkill(newSkill).then(() => {
                logger.info('Skill navigation completed', {
                    component: 'MainWindowUI',
                    newSkill,
                    direction: direction > 0 ? 'down' : 'up'
                });
            }).catch(error => {
                logger.error('Failed to update skill via navigation', {
                    component: 'MainWindowUI',
                    error: error.message
                });
            });
        }
        
        // Show visual feedback
        this.showSkillChangeNotification(newSkill, direction);
    }

    showSkillChangeNotification(skill, direction) {
        const skillNames = {
            'dsa': 'DSA',
            'interview': 'Interview',
            'behavioral': 'Behavioral', 
            'sales': 'Sales',
            'presentation': 'Presentation',
            'data-science': 'Data Science',
            'programming': 'Programming',
            'devops': 'DevOps',
            'system-design': 'System Design',
            'negotiation': 'Negotiation'
        };
        
        const displayName = skillNames[skill] || skill.toUpperCase();
        const arrow = direction > 0 ? '↓' : '↑';
        
        // Create temporary notification
        const notification = document.createElement('div');
        notification.className = 'skill-change-notification';
        notification.innerHTML = `${arrow} ${displayName}`;
        notification.style.cssText = `
            position: fixed;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            background: rgba(0, 0, 0, 0.8);
            color: white;
            padding: 8px 16px;
            border-radius: 6px;
            font-size: 14px;
            font-weight: 600;
            z-index: 1000;
            opacity: 0;
            transition: opacity 0.2s ease;
        `;
        
        document.body.appendChild(notification);
        
        // Animate in
        setTimeout(() => {
            notification.style.opacity = '1';
        }, 10);
        
        // Remove after 1 second
        setTimeout(() => {
            notification.style.opacity = '0';
            setTimeout(() => {
                if (notification.parentNode) {
                    notification.parentNode.removeChild(notification);
                }
            }, 200);
        }, 1000);
    }

    showHiddenIndicator() {
        const indicator = document.querySelector('.hidden-indicator');
        if (indicator) {
            indicator.classList.add('show');
            setTimeout(() => {
                indicator.classList.remove('show');
            }, 3000);
        }
    }

    toggleInteractiveMode() {
        this.isInteractive = !this.isInteractive;
        this.updateAllElementStates();
        
        logger.debug('Interactive mode toggled', {
            component: 'MainWindowUI',
            interactive: this.isInteractive
        });
    }

    moveWindow(direction) {
        const moveDistance = 20; // pixels
        
        if (window.electronAPI && window.electronAPI.moveWindow) {
            let deltaX = 0, deltaY = 0;
            
            switch(direction) {
                case 'ArrowUp':
                    deltaY = -moveDistance;
                    break;
                case 'ArrowDown':
                    deltaY = moveDistance;
                    break;
                case 'ArrowLeft':
                    deltaX = -moveDistance;
                    break;
                case 'ArrowRight':
                    deltaX = moveDistance;
                    break;
            }
            
            window.electronAPI.moveWindow(deltaX, deltaY);
            logger.debug('Moving window', {
                component: 'MainWindowUI',
                direction: direction,
                deltaX: deltaX,
                deltaY: deltaY,
                interactive: this.isInteractive
            });
        } else {
            logger.warn('moveWindow API not available', { component: 'MainWindowUI' });
        }
    }

    showNotification(message, type = 'info') {
        const notification = document.createElement('div');
        notification.className = `fixed top-4 right-4 p-4 rounded-lg text-white z-50 ${
            type === 'error' ? 'bg-red-600' : 
            type === 'success' ? 'bg-green-600' :
            'bg-blue-600'
        }`;
        notification.textContent = message;
        
        document.body.appendChild(notification);
        
        setTimeout(() => {
            if (notification.parentNode) {
                notification.parentNode.removeChild(notification);
            }
        }, 5000);
        
        logger.debug('Notification shown', {
            component: 'MainWindowUI',
            message,
            type
        });
    }

    async showGeminiConfig() {
        try {
            const status = await window.electronAPI.getGeminiStatus();
            
            const modal = this.createGeminiConfigModal(status);
            document.body.appendChild(modal);
            
            logger.debug('Gemini config modal shown', { component: 'MainWindowUI' });
        } catch (error) {
            logger.error('Failed to show Gemini config', {
                component: 'MainWindowUI',
                error: error.message
            });
            this.showNotification('Failed to load Gemini configuration', 'error');
        }
    }

    createGeminiConfigModal(status) {
        const modal = document.createElement('div');
        modal.className = 'fixed inset-0 bg-black bg-opacity-75 flex items-center justify-center z-50';
        modal.innerHTML = `
            <div class="bg-gray-900 text-white p-6 rounded-lg max-w-md w-full">
                <div class="flex justify-between items-center mb-4">
                    <h2 class="text-xl font-bold">🤖 Gemini Flash 1.5 Configuration</h2>
                    <button class="text-gray-400 hover:text-white" onclick="this.closest('.fixed').remove()">✕</button>
                </div>
                
                <div class="mb-4 p-3 rounded ${status.hasApiKey ? 'bg-green-900' : 'bg-red-900'}">
                    <p><strong>Status:</strong> ${status.hasApiKey ? 'Key configured — ready to try' : 'Not configured — AI answers unavailable'}</p>
                    <p><strong>Model:</strong> ${status.model}</p>
                    <p class="text-xs text-gray-400 mt-2">Provider access is checked when you request an answer.</p>
                </div>
                
                <div class="mb-4">
                    <label class="block text-sm font-medium mb-2">API Key:</label>
                    <input type="password" id="geminiApiKey" placeholder="Enter your Gemini API key" 
                           class="w-full p-2 bg-gray-800 border border-gray-600 rounded text-white">
                    <p class="text-xs text-gray-400 mt-1">
                        Get your API key from: <a href="https://aistudio.google.com/app/apikey" target="_blank" class="text-blue-400">Google AI Studio</a>
                    </p>
                </div>
                
                <div class="flex space-x-2">
                    <button onclick="mainWindowUI.configureGemini()" class="flex-1 bg-blue-600 hover:bg-blue-700 px-4 py-2 rounded">
                        Configure
                    </button>
                </div>
                
                <div class="mt-4 text-center">
                    <button class="bg-gray-600 hover:bg-gray-700 px-4 py-2 rounded" onclick="this.closest('.fixed').remove()">
                        Close
                    </button>
                </div>
            </div>
        `;
        return modal;
    }

    async configureGemini() {
        const apiKey = document.getElementById('geminiApiKey').value.trim();
        if (!apiKey) {
            this.showNotification('Please enter an API key', 'error');
            return;
        }
        
        try {
            const result = await window.electronAPI.setGeminiApiKey(apiKey);
            if (result.success) {
                this.showNotification('Gemini API key configured successfully!', 'success');
                document.querySelector('.fixed').remove();
                
                logger.info('Gemini API key configured', { component: 'MainWindowUI' });
            } else {
                this.showNotification(`Configuration failed: ${result.error}`, 'error');
                logger.error('Gemini configuration failed', {
                    component: 'MainWindowUI',
                    error: result.error
                });
            }
        } catch (error) {
            this.showNotification(`Error: ${error.message}`, 'error');
            logger.error('Gemini configuration error', {
                component: 'MainWindowUI',
                error: error.message
            });
        }
    }

    setupSettingsShortcut() {
        document.addEventListener('keydown', (e) => {
            // Cmd+, or Ctrl+, for settings
            if ((e.metaKey || e.ctrlKey) && e.key === ',') {
                logger.debug('Settings keyboard shortcut pressed');
                e.preventDefault();
                this.openSettings();
            }
        });
    }

    openSettings() {
        try {
            this.setHubTab('settings', { forceExpand: true });
            logger.info('Settings panel opened in hub', { component: 'MainWindowUI' });
        } catch (error) {
            logger.error('Failed to open settings', {
                component: 'MainWindowUI',
                error: error.message
            });
            this.showNotification('Failed to open settings', 'error');
        }
    }

    showSettingsMenu() {
        const menu = document.createElement('div');
        menu.className = 'settings-menu';
        menu.style.cssText = `
            position: absolute;
            right: 10px;
            top: 35px;
            background: rgba(0, 0, 0, 0.8);
            backdrop-filter: blur(20px);
            border-radius: 8px;
            border: 1px solid rgba(255, 255, 255, 0.15);
            padding: 8px 0;
            min-width: 150px;
            z-index: 1000;
        `;

        const settingsOption = this.createMenuItem('Settings', 'fa-cog', () => {
            this.openSettings();
            document.body.removeChild(menu);
        });

        const quitOption = this.createMenuItem('Quit OpenCluely', 'fa-power-off', () => {
            if (window.electronAPI && window.electronAPI.quit) {
                window.electronAPI.quit();
            }
        });

        menu.appendChild(settingsOption);
        menu.appendChild(this.createMenuSeparator());
        menu.appendChild(quitOption);

        // Add click outside listener to close menu
        const closeMenu = (e) => {
            if (!menu.contains(e.target) && !this.settingsIndicator.contains(e.target)) {
                document.body.removeChild(menu);
                document.removeEventListener('click', closeMenu);
            }
        };
        document.addEventListener('click', closeMenu);

        document.body.appendChild(menu);
    }

    createMenuItem(text, iconClass, onClick) {
        const item = document.createElement('div');
        item.style.cssText = `
            padding: 8px 16px;
            color: rgba(255, 255, 255, 0.9);
            font-size: 13px;
            cursor: default;
            display: flex;
            align-items: center;
            gap: 8px;
            transition: all 0.2s ease;
        `;
        item.innerHTML = `<i class="fas ${iconClass}"></i>${text}`;
        item.addEventListener('mouseover', () => {
            item.style.background = 'rgba(255, 255, 255, 0.1)';
        });
        item.addEventListener('mouseout', () => {
            item.style.background = 'transparent';
        });
        item.addEventListener('click', onClick);
        return item;
    }

    createMenuSeparator() {
        const separator = document.createElement('div');
        separator.style.cssText = `
            height: 1px;
            background: rgba(255, 255, 255, 0.1);
            margin: 8px 0;
        `;
        return separator;
    }

    toggleShortcutsPopover() {
        if (!this.shortcutsPopover) return;
    const isOpen = this.shortcutsPopover.classList.contains('is-open');
    if (!isOpen) {
            this.showShortcutsPopover();
        } else {
            this.hideShortcutsPopover();
        }
    }

    showShortcutsPopover() {
        if (!this.shortcutsPopover) return;
        if (this._popoverHideTimeout) {
            clearTimeout(this._popoverHideTimeout);
            this._popoverHideTimeout = null;
        }
    this.shortcutsPopover.classList.add('is-open');
        // Resize main window to fit popover
        setTimeout(() => this.resizeWindowToContent(), 50);
    }

    hideShortcutsPopover() {
        if (!this.shortcutsPopover) return;
    this.shortcutsPopover.classList.remove('is-open');
    // resize back to compact after transition
    setTimeout(() => this.resizeWindowToContent(), 130);
    }

    queueHideShortcutsPopover() {
        if (!this.shortcutsPopover) return;
        if (this._popoverHideTimeout) clearTimeout(this._popoverHideTimeout);
        this._popoverHideTimeout = setTimeout(() => this.hideShortcutsPopover(), 180);
    }


    setupAppUpdateBanner() {
        const banner = document.getElementById('appUpdateBanner');
        const titleEl = document.getElementById('appUpdateTitle');
        const messageEl = document.getElementById('appUpdateMessage');
        const actionBtn = document.getElementById('appUpdateActionBtn');
        const laterBtn = document.getElementById('appUpdateLaterBtn');
        if (!banner || !window.electronAPI) return;

        this._updateSoftDismissedVersion = null;

        const runAction = async (status) => {
            try {
                if (status && status.downloaded && window.electronAPI.appUpdateInstall) {
                    await window.electronAPI.appUpdateInstall();
                    return;
                }
                if (window.electronAPI.appUpdateDownload) {
                    await window.electronAPI.appUpdateDownload();
                } else if (window.electronAPI.appUpdateOpenRelease) {
                    await window.electronAPI.appUpdateOpenRelease();
                }
            } catch (error) {
                logger.warn('Update action failed', { error: error.message });
            }
        };

        const render = (status) => {
            if (!status) return;
            const level = status.updateRequired || 'none';
            if (level === 'none') {
                banner.hidden = true;
                banner.dataset.level = 'none';
                this.resizeWindowToContent();
                return;
            }
            if (
                level === 'soft'
                && this._updateSoftDismissedVersion
                && status.latestVersion
                && this._updateSoftDismissedVersion === status.latestVersion
            ) {
                banner.hidden = true;
                this.resizeWindowToContent();
                return;
            }

            banner.hidden = false;
            banner.dataset.level = level;
            if (titleEl) {
                titleEl.textContent = level === 'hard'
                    ? 'Update required'
                    : (status.downloaded ? 'Update ready' : 'Update available');
            }
            if (messageEl) {
                const versionBit = status.latestVersion ? (' (' + status.latestVersion + ')') : '';
                if (status.downloading) {
                    const pct = status.downloadProgress && status.downloadProgress.percent;
                    messageEl.textContent = Number.isFinite(pct)
                        ? ('Downloading… ' + Math.round(pct) + '%')
                        : 'Downloading update…';
                } else if (status.downloaded) {
                    messageEl.textContent = 'Restart to install the new version.';
                } else {
                    messageEl.textContent = (status.message || 'A newer OpenCluely release is available.') + versionBit;
                }
            }
            if (actionBtn) {
                actionBtn.textContent = status.downloaded
                    ? 'Restart & install'
                    : (status.downloading ? 'Downloading…' : 'Update');
                actionBtn.disabled = !!status.downloading;
            }
            if (laterBtn) {
                laterBtn.style.display = level === 'hard' ? 'none' : 'inline-flex';
            }
            this.resizeWindowToContent();
        };

        if (actionBtn) {
            actionBtn.addEventListener('click', async () => {
                const status = window.electronAPI.appUpdateGetStatus
                    ? await window.electronAPI.appUpdateGetStatus()
                    : null;
                await runAction(status);
            });
        }
        if (laterBtn) {
            laterBtn.addEventListener('click', async () => {
                const status = window.electronAPI.appUpdateGetStatus
                    ? await window.electronAPI.appUpdateGetStatus()
                    : null;
                this._updateSoftDismissedVersion = (status && status.latestVersion) || 'soft';
                banner.hidden = true;
                this.resizeWindowToContent();
            });
        }

        if (window.electronAPI.onAppUpdateStatus) {
            window.electronAPI.onAppUpdateStatus(render);
        }
        if (window.electronAPI.appUpdateGetStatus) {
            window.electronAPI.appUpdateGetStatus().then(render).catch(() => {});
        }
    }

}

// Initialize when DOM is ready
let mainWindowUI;
if (typeof document !== 'undefined') {
    // Add immediate visual indicator that script is loading
    const style = document.createElement('style');
    document.head.appendChild(style);
    
    document.addEventListener('DOMContentLoaded', () => {
                
        mainWindowUI = new MainWindowUI();
        // Make it globally accessible for debugging
        window.mainWindowUI = mainWindowUI;
        logger.info('MainWindowUI initialized and available as window.mainWindowUI');
    });
}

// module.exports = MainWindowUI; // Not needed in browser context
