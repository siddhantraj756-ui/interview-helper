(function () {
    const instances = new Map();
    let activeInstance = null;

    function notifyVisibilityChange() {
        window.dispatchEvent(new Event('app-dropdown-visibility-change'));
    }

    function getAccessibleLabel(select) {
        if (select.getAttribute('aria-label')) {
            return { ariaLabel: select.getAttribute('aria-label') };
        }

        const settingsItem = select.closest('.settings-item');
        const label = settingsItem && settingsItem.querySelector('.settings-item-label');
        if (label) {
            if (!label.id) label.id = `${select.id || 'select'}-label`;
            return { labelledBy: label.id };
        }

        return { ariaLabel: select.id === 'codingLanguage' ? 'Preferred code language' : 'Choose an option' };
    }

    function copySelectAppearance(select, trigger) {
        const computed = window.getComputedStyle(select);
        const properties = [
            'fontFamily', 'fontWeight', 'letterSpacing',
            'color', 'backgroundColor', 'backgroundImage', 'backgroundRepeat',
            'backgroundPosition', 'backgroundSize', 'borderTopWidth', 'borderRightWidth',
            'borderBottomWidth', 'borderLeftWidth', 'borderTopStyle', 'borderRightStyle',
            'borderBottomStyle', 'borderLeftStyle', 'borderTopColor', 'borderRightColor',
            'borderBottomColor', 'borderLeftColor', 'borderTopLeftRadius',
            'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius',
            'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'minWidth',
            'maxWidth', 'textAlign', 'boxShadow'
        ];

        properties.forEach((property) => {
            trigger.style[property] = computed[property];
        });
    }

    function createStyles() {
        if (document.getElementById('custom-select-styles')) return;

        const style = document.createElement('style');
        style.id = 'custom-select-styles';
        style.textContent = `
            .custom-select-native {
                position: absolute !important;
                width: 1px !important;
                height: 1px !important;
                padding: 0 !important;
                margin: -1px !important;
                overflow: hidden !important;
                clip: rect(0, 0, 0, 0) !important;
                white-space: nowrap !important;
                border: 0 !important;
            }
            .custom-select-trigger {
                position: relative;
                display: inline-flex;
                align-items: center;
                justify-content: flex-start;
                flex: 0 1 auto;
                box-sizing: border-box;
                gap: 8px;
                cursor: default;
                text-align: left;
                appearance: none;
                -webkit-appearance: none;
                -webkit-app-region: no-drag;
            }
            .custom-select-trigger:hover {
                filter: brightness(1.15);
            }
            .custom-select-trigger:focus-visible {
                outline: 2px solid rgba(76, 175, 80, 0.8);
                outline-offset: 2px;
            }
            .custom-select-menu {
                position: fixed;
                z-index: 2147483000;
                box-sizing: border-box;
                min-width: 120px;
                max-width: calc(100vw - 16px);
                max-height: min(240px, calc(100vh - 16px));
                overflow-x: hidden;
                overflow-y: auto;
                padding: 4px;
                color: rgba(255, 255, 255, 0.95);
                background: rgba(24, 24, 28, 0.98);
                border: 1px solid rgba(255, 255, 255, 0.18);
                border-radius: 6px;
                box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
                font: 1rem -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
            }
            .custom-select-menu[hidden] {
                display: none;
            }
            .custom-select-option {
                display: block;
                width: 100%;
                min-height: 28px;
                padding: 6px 9px;
                box-sizing: border-box;
                overflow: hidden;
                color: inherit;
                background: transparent;
                border: 0;
                border-radius: 4px;
                font: inherit;
                text-align: left;
                text-overflow: ellipsis;
                white-space: nowrap;
                cursor: default;
            }
            .custom-select-option[aria-selected="true"],
            .custom-select-option[data-active="true"] {
                color: #fff;
                background: rgba(76, 175, 80, 0.3);
            }
            .custom-select-option:disabled {
                opacity: 0.45;
                cursor: default;
            }
        `;
        document.head.appendChild(style);
    }

    function enhanceSelect(select) {
        if (instances.has(select) || !select.options.length) return;

        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = `${select.className} custom-select-trigger`.trim();
        trigger.id = select.id ? `${select.id}-custom-trigger` : '';
        trigger.setAttribute('role', 'combobox');
        trigger.setAttribute('aria-haspopup', 'listbox');
        trigger.setAttribute('aria-expanded', 'false');
        const accessibleLabel = getAccessibleLabel(select);
        if (accessibleLabel.ariaLabel) {
            trigger.setAttribute('aria-label', accessibleLabel.ariaLabel);
        } else {
            trigger.setAttribute('aria-labelledby', accessibleLabel.labelledBy);
        }

        const menu = document.createElement('div');
        menu.className = 'custom-select-menu';
        menu.id = `${select.id || `custom-select-${instances.size}`}-options`;
        menu.setAttribute('role', 'listbox');
        if (accessibleLabel.ariaLabel) {
            menu.setAttribute('aria-label', accessibleLabel.ariaLabel);
        } else {
            menu.setAttribute('aria-labelledby', accessibleLabel.labelledBy);
        }
        menu.hidden = true;

        trigger.setAttribute('aria-controls', menu.id);
        copySelectAppearance(select, trigger);

        const options = [];
        Array.from(select.options).forEach((option, index) => {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'custom-select-option';
            item.id = `${menu.id}-option-${index}`;
            item.setAttribute('role', 'option');
            item.tabIndex = -1;
            item.dataset.value = option.value;
            item.textContent = option.textContent.trim();
            item.disabled = option.disabled;
            menu.appendChild(item);
            options.push({ source: option, item });

            item.addEventListener('mousedown', (event) => event.preventDefault());
            item.addEventListener('click', (event) => {
                event.stopPropagation();
                if (item.disabled) return;
                select.value = option.value;
                select.dispatchEvent(new Event('change', { bubbles: true }));
                refresh();
                close(true);
            });
        });

        select.classList.add('custom-select-native');
        select.tabIndex = -1;
        select.setAttribute('aria-hidden', 'true');
        select.insertAdjacentElement('afterend', trigger);
        document.body.appendChild(menu);

        let activeIndex = -1;
        let typeahead = '';
        let typeaheadTimer = null;

        function refresh() {
            const selectedIndex = Array.from(select.options).findIndex((option) => option.value === select.value);
            const selected = select.options[selectedIndex];
            trigger.disabled = select.disabled;
            trigger.firstChild && trigger.removeChild(trigger.firstChild);
            trigger.insertBefore(document.createTextNode(selected ? selected.textContent.trim() : ''), trigger.firstChild);

            options.forEach(({ source, item }, index) => {
                const isSelected = index === selectedIndex;
                item.setAttribute('aria-selected', String(isSelected));
                item.dataset.active = String(index === activeIndex);
            });
        }

        function positionMenu() {
            if (menu.hidden) return;

            const rect = trigger.getBoundingClientRect();
            const compactOverlay = select.closest('#languageSelector');
            const maxHeight = compactOverlay
                ? 240
                : Math.max(80, Math.min(240, window.innerHeight - 16));
            menu.style.maxHeight = `${maxHeight}px`;
            menu.style.width = `${Math.min(Math.max(rect.width, 160), window.innerWidth - 16)}px`;
            menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 8))}px`;

            const menuHeight = Math.min(menu.scrollHeight, maxHeight);
            const below = window.innerHeight - rect.bottom - 8;
            const above = rect.top - 8;
            const top = compactOverlay
                ? rect.bottom + 4
                : below >= Math.min(menuHeight, maxHeight)
                ? rect.bottom + 4
                : above >= Math.min(menuHeight, maxHeight)
                    ? rect.top - menuHeight - 4
                    : Math.max(8, window.innerHeight - menuHeight - 8);
            menu.style.top = `${top}px`;
        }

        function open() {
            if (!menu.hidden) return;
            if (activeInstance && activeInstance !== instance) activeInstance.close(false);

            refresh();
            menu.hidden = false;
            trigger.setAttribute('aria-expanded', 'true');
            activeIndex = Math.max(0, Array.from(select.options).findIndex((option) => option.value === select.value));
            refresh();
            trigger.setAttribute('aria-activedescendant', options[activeIndex].item.id);
            positionMenu();
            options[activeIndex].item.scrollIntoView({ block: 'nearest' });
            activeInstance = instance;
            notifyVisibilityChange();
        }

        function close(restoreFocus) {
            if (menu.hidden) return;
            menu.hidden = true;
            trigger.setAttribute('aria-expanded', 'false');
            trigger.removeAttribute('aria-activedescendant');
            activeIndex = -1;
            refresh();
            if (activeInstance === instance) activeInstance = null;
            if (restoreFocus) trigger.focus();
            notifyVisibilityChange();
        }

        function moveActive(direction) {
            let index = activeIndex;
            for (let count = 0; count < options.length; count += 1) {
                index = (index + direction + options.length) % options.length;
                if (!options[index].item.disabled) {
                    activeIndex = index;
                    options.forEach(({ item }, optionIndex) => {
                        item.dataset.active = String(optionIndex === activeIndex);
                    });
                    trigger.setAttribute('aria-activedescendant', options[index].item.id);
                    options[index].item.scrollIntoView({ block: 'nearest' });
                    return;
                }
            }
        }

        const instance = { close };
        instances.set(select, instance);
        select.addEventListener('change', refresh);

        trigger.addEventListener('click', (event) => {
            event.stopPropagation();
            if (menu.hidden) open();
            else close(false);
        });

        trigger.addEventListener('keydown', (event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                if (menu.hidden) {
                    open();
                    moveActive(event.key === 'ArrowDown' ? 1 : -1);
                }
                else moveActive(event.key === 'ArrowDown' ? 1 : -1);
            } else if (event.key === 'Home' && !menu.hidden) {
                event.preventDefault();
                activeIndex = -1;
                moveActive(1);
            } else if (event.key === 'End' && !menu.hidden) {
                event.preventDefault();
                activeIndex = 0;
                moveActive(-1);
            } else if ((event.key === 'Enter' || event.key === ' ') && menu.hidden) {
                event.preventDefault();
                open();
            } else if ((event.key === 'Enter' || event.key === ' ') && !menu.hidden) {
                event.preventDefault();
                options[activeIndex].item.click();
            } else if (event.key === 'Escape' && !menu.hidden) {
                event.preventDefault();
                close(true);
            } else if (event.key === 'Tab' && !menu.hidden) {
                close(false);
            } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
                typeahead += event.key.toLocaleLowerCase();
                window.clearTimeout(typeaheadTimer);
                typeaheadTimer = window.setTimeout(() => { typeahead = ''; }, 700);
                const start = Math.max(0, activeIndex + 1);
                for (let offset = 0; offset < options.length; offset += 1) {
                    const index = (start + offset) % options.length;
                    if (!options[index].item.disabled
                        && options[index].source.textContent.trim().toLocaleLowerCase().startsWith(typeahead)) {
                        if (menu.hidden) open();
                        activeIndex = index;
                        options.forEach(({ item }, optionIndex) => {
                            item.dataset.active = String(optionIndex === activeIndex);
                        });
                        trigger.setAttribute('aria-activedescendant', options[index].item.id);
                        break;
                    }
                }
            }
        });

        refresh();

        const onOutsideClick = (event) => {
            if (!menu.hidden && !menu.contains(event.target) && event.target !== trigger) close(false);
        };
        document.addEventListener('click', onOutsideClick);
        window.addEventListener('blur', () => close(false));
        window.addEventListener('resize', positionMenu);
        window.addEventListener('app-font-change', positionMenu);
        window.addEventListener('scroll', positionMenu, true);

        instance.refresh = refresh;
    }

    function initialize() {
        createStyles();
        document.querySelectorAll('select').forEach(enhanceSelect);
    }

    window.refreshCustomSelect = (select) => {
        const instance = instances.get(select);
        if (instance) instance.refresh();
    };
    window.refreshCustomSelects = () => {
        instances.forEach((instance) => instance.refresh());
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initialize, { once: true });
    } else {
        initialize();
    }
})();
