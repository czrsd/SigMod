class AuthController extends FeatureController {
    constructor(app, name) {
        super(app, name);
        this.userObserved = false;
    }
    async mount() {
        const controller = this;
        const originalFetch = window.fetch;
        const fetchFacade = function (...args) {
            const url = typeof args[0] === 'string' ? args[0] : args[0] instanceof URL ? args[0].href : args[0]?.url || '';
            if (controller.app.adProtection?.enabled && isBlockedAdOrTrackerUrl(url)) {
                controller.app.adProtection.stats.networkRequests += 1;
                controller.app.adProtection.stats.totalBlocked += 1;
                return Promise.resolve(
                    new Response('{}', {
                        status: 200,
                        statusText: 'OK',
                        headers: { 'Content-Type': 'application/json' },
                    })
                );
            }
            return originalFetch.apply(this, args).then((response) => {
                controller.inspectResponse(args[0], response);
                return response;
            });
        };
        this.resources.patch(window, 'fetch', fetchFacade);
        this.resources.add(this.app.backend.on('sid', (sid) => this.handleSid(sid)));
        this.resources.add(this.app.backend.on('open', () => this.publishUser()));
        this.resources.listen(document, 'click', (event) => this.handleHourlyClick(event), true);
    }
    getHourlyHandler(target) {
        const hourly = typeof target.hourly === 'function' ? target.hourly : Element.prototype.hourly;
        return typeof hourly === 'function' ? hourly : null;
    }
    handleHourlyClick(event) {
        const target = event.target instanceof Element ? event.target.closest('#free-chest-button') : null;
        if (!(target instanceof HTMLElement) || !this.getHourlyHandler(target)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        this.runHourlyWithoutAdblockGuard(target);
    }
    runHourlyWithoutAdblockGuard(button) {
        const hourly = this.getHourlyHandler(button);
        if (!hourly) return;
        try {
            executeHourlyWithAdGuardBypass(hourly, button, []);
        } catch (error) {
            this.app.logger.warnOnce('hourly-reward-bypass', 'Unable to open the daily reward directly', error);
        }
    }
    inspectResponse(input, response) {
        const url = typeof input === 'string' || input instanceof URL ? String(input) : input instanceof Request ? input.url : '';
        if (!url.includes('/server/auth')) return;
        response
            .clone()
            .json()
            .then((payload) => {
                const user = payload?.body?.user;
                if (!isObject(user)) return;
                this.app.state.user = user;
                if (isObject(window.gameSettings)) window.gameSettings.user = user;
                const firstUser = !this.userObserved;
                this.userObserved = true;
                this.publishUser();
                if (firstUser && this.app.settings.settings.autoClaimCoins) {
                    const claim = document.querySelector('#free-chest-button');
                    if (claim instanceof HTMLElement && getComputedStyle(claim).display !== 'none') {
                        this.resources.timeout(() => claim.click(), 500);
                    }
                }
                this.app.backend.emit('sigmally-user', user);
            })
            .catch((error) => {
                this.app.logger.warnOnce('host-auth-response', 'Unable to read the Sigmally auth response', error);
            });
    }
    handleSid(sid) {
        if (!this.app.settings.modAccount.authorized || !sid) return;
        this.app.backend.emit('auth-required', sid);
    }
    publishUser() {
        if (!this.app.state.user) return;
        const user = { ...this.app.state.user };
        this.app.backend.send('user', {
            ...user,
            s: localStorage.getItem('save') || '',
            nick: this.app.state.nickname,
        });
    }
}
class EmojiPicker {
    constructor(app, resources, getInput) {
        this.app = app;
        this.resources = resources;
        this.getInput = typeof getInput === 'function' ? getInput : () => null;
        this.emojiPanel = null;
        this.emojis = null;
        this.emojiByValue = new Map();
        this.emojiRequest = null;
        this.emojiCategory = 'All';
        this.emojiRenderState = null;
        this.emojiScrollFrame = 0;
        this.emojiBatchSize = 49;
        this.recentEmojis = this.loadRecentEmojis();
    }
    message(source, parameters = null) {
        return this.app.i18n?.message(source, parameters) ?? source;
    }
    get input() {
        return this.getInput();
    }
    get panel() {
        return this.emojiPanel;
    }
    syncLocalizedView() {
        const panel = this.emojiPanel;
        if (!panel) return;
        const title = panel.querySelector('.emoji-picker-header span');
        const close = panel.querySelector('.emoji-picker-close');
        const search = panel.querySelector('#searchEmoji');
        if (title) title.textContent = this.message('Emojis');
        if (close instanceof HTMLButtonElement) close.setAttribute('aria-label', this.message('Close emoji picker'));
        if (search instanceof HTMLInputElement) search.placeholder = this.message('Search emojis...');
        this.renderEmojiCategoryTabs();
        this.renderEmojis(search instanceof HTMLInputElement ? search.value : '', this.emojiCategory);
    }
    set panel(value) {
        this.emojiPanel = value;
    }
    loadRecentEmojis() {
        try {
            const value = JSON.parse(localStorage.getItem('sigmod_recent_emojis') || '[]');
            return Array.isArray(value) ? value.filter((item) => typeof item === 'string').slice(0, 14) : [];
        } catch {
            return [];
        }
    }
    rememberEmoji(value) {
        const emoji = String(value || '');
        if (!emoji) return;
        this.recentEmojis = [emoji, ...this.recentEmojis.filter((item) => item !== emoji)].slice(0, 14);
        try {
            localStorage.setItem('sigmod_recent_emojis', JSON.stringify(this.recentEmojis));
        } catch {
            // Recent emojis are optional; chat remains usable if storage is unavailable.
        }
    }
    createEmojiMenu(emojiButton) {
        const panel = createElement('div', {
            className: 'chatAddedContainer emojisContainer hidden_full',
            attributes: { 'data-sigmod-localize': '' },
        });
        const header = createElement('div', {
            className: 'emoji-picker-header',
        });
        const title = createElement('span', { text: 'Emojis' });
        const close = createElement('button', {
            className: 'emoji-picker-close',
            attributes: {
                type: 'button',
                'aria-label': 'Close emoji picker',
            },
            text: '×',
        });
        header.append(title, close);
        const searchWrap = createElement('div', {
            className: 'emoji-search-wrap',
        });
        searchWrap.innerHTML = icon('search', 18);
        const search = createElement('input', {
            className: 'chatInput',
            attributes: {
                id: 'searchEmoji',
                type: 'search',
                placeholder: 'Search emojis...',
                autocomplete: 'off',
                spellcheck: 'false',
            },
        });
        searchWrap.append(search);
        const categoryTabs = createElement('div', {
            className: 'emoji-category-tabs',
            attributes: { id: 'emoji-category-tabs' },
        });
        const categories = createElement('div', {
            className: 'emoji-picker-content',
            attributes: { id: 'categories' },
        });
        panel.append(header, searchWrap, categoryTabs, categories);
        document.body.append(panel);
        this.app.i18n?.translateTree(panel);
        this.emojiPanel = panel;
        this.resources.add(() => {
            panel.remove();
            if (this.emojiPanel === panel) this.emojiPanel = null;
        });
        const refresh = () => this.renderEmojis(search.value, this.emojiCategory);
        this.resources.listen(search, 'input', refresh);
        this.resources.listen(search, 'keydown', (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                panel.classList.add('hidden_full');
                this.input?.focus();
                return;
            }
            if (event.key === 'Enter') {
                event.preventDefault();
                const first = categories.querySelector('[data-emoji-value]');
                if (first instanceof HTMLButtonElement) {
                    first.click();
                }
            }
        });
        this.resources.listen(close, 'click', () => {
            panel.classList.add('hidden_full');
            this.input?.focus();
        });
        this.resources.listen(panel, 'keydown', (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                panel.classList.add('hidden_full');
                this.input?.focus();
            }
        });
        this.resources.listen(document, 'pointerdown', (event) => {
            if (panel.classList.contains('hidden_full')) return;
            const target = event.target instanceof Element ? event.target : null;
            if (!target) return;
            if (panel.contains(target) || emojiButton.contains(target)) return;
            panel.classList.add('hidden_full');
        });
        this.resources.listen(categoryTabs, 'click', (event) => {
            const button = event.target instanceof Element ? event.target.closest('[data-emoji-category]') : null;
            if (!(button instanceof HTMLButtonElement)) return;
            this.emojiCategory = button.dataset.emojiCategory || 'All';
            for (const item of categoryTabs.querySelectorAll('[data-emoji-category]')) {
                item.classList.toggle('active', item === button);
            }
            this.renderEmojis(search.value, this.emojiCategory);
        });
        // Prevent clicking emoji from stealing input focus so cursor position remains intact
        this.resources.listen(categories, 'mousedown', (event) => {
            const button = event.target instanceof Element ? event.target.closest('[data-emoji-value]') : null;
            if (button) {
                event.preventDefault();
            }
        });
        // One listener handles every rendered emoji. This avoids retaining a
        // listener/disposer for each button whenever search results are rebuilt.
        this.resources.listen(categories, 'click', (event) => {
            const button = event.target instanceof Element ? event.target.closest('[data-emoji-value]') : null;
            if (!(button instanceof HTMLButtonElement)) return;
            const value = button.dataset.emojiValue;
            const input = this.input;
            if (!value || !(input instanceof HTMLInputElement)) return;
            const start = input.selectionStart ?? input.value.length;
            const end = input.selectionEnd ?? start;
            input.setRangeText(value, start, end, 'end');
            input.dispatchEvent(new Event('input', { bubbles: true }));
            this.rememberEmoji(value);
            this.renderEmojiCategoryTabs();
            if (this.emojiCategory === 'Recent') {
                this.renderEmojis(search.value, 'Recent');
            }
            input.focus();
        });
        // Only append the next batch when the user gets close to the bottom.
        // requestAnimationFrame keeps the scroll handler cheap during fast scrolling.
        this.resources.listen(categories, 'scroll', () => {
            if (this.emojiScrollFrame) return;
            this.emojiScrollFrame = requestAnimationFrame(() => {
                this.emojiScrollFrame = 0;
                const remaining = categories.scrollHeight - categories.scrollTop - categories.clientHeight;
                if (remaining <= 96) this.appendEmojiBatch();
            });
        });
        this.resources.add(() => {
            if (this.emojiScrollFrame) cancelAnimationFrame(this.emojiScrollFrame);
            this.emojiScrollFrame = 0;
        });
        this.resources.listen(emojiButton, 'click', async () => {
            const opening = panel.classList.contains('hidden_full');
            panel.classList.toggle('hidden_full', !opening);
            if (!opening) return;
            categories.replaceChildren(
                createElement('div', {
                    className: 'emoji-picker-state',
                    text: this.message('Loading emojis...'),
                })
            );
            if (!this.emojis) await this.loadEmojis();
            this.renderEmojiCategoryTabs();
            this.renderEmojis(search.value, this.emojiCategory);
            search.focus();
        });
    }
    renderEmojiCategoryTabs() {
        const root = this.emojiPanel?.querySelector('#emoji-category-tabs');
        if (!(root instanceof HTMLElement) || !Array.isArray(this.emojis)) return;
        const categories = [
            ...new Set(
                this.emojis
                    .filter((item) => isObject(item))
                    .map((item) => String(item.category ?? 'Other'))
                    .filter(Boolean)
            ),
        ];
        const available = ['All'];
        if (this.recentEmojis.length) available.push('Recent');
        available.push(...categories);
        root.replaceChildren();
        if (!available.includes(this.emojiCategory)) this.emojiCategory = 'All';
        for (const category of available) {
            root.append(
                createElement('button', {
                    className: `emoji-category-tab${category === this.emojiCategory ? ' active' : ''}`,
                    text: this.message(category),
                    attributes: {
                        type: 'button',
                        'data-emoji-category': category,
                    },
                })
            );
        }
    }
    async loadEmojis() {
        if (this.emojis) return this.emojis;
        if (this.emojiRequest) return this.emojiRequest;
        this.emojiRequest = fetch('https://czrsd.com/static/sigmod/emojis.json')
            .then((response) => {
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                return response.json();
            })
            .then((data) => {
                // Normalize once after download so searching/rendering does not
                // rebuild thousands of small objects on every keystroke.
                this.emojis = (Array.isArray(data) ? data : [])
                    .filter((item) => isObject(item))
                    .map((item) => {
                        const emoji = String(item.emoji ?? '');
                        const description = String(item.description ?? '');
                        const category = String(item.category ?? 'Other');
                        const tags = Array.isArray(item.tags) ? item.tags.map((tag) => String(tag)) : [];
                        return {
                            emoji,
                            description,
                            category,
                            tags,
                            searchText: [emoji, description, category, ...tags].join(' ').toLowerCase(),
                        };
                    })
                    .filter((item) => item.emoji);
                this.emojiByValue = new Map(this.emojis.map((item) => [item.emoji, item]));
                return this.emojis;
            })
            .catch((error) => {
                this.app.logger.warnOnce('emoji-list', 'Unable to load the emoji list', error);
                this.emojis = [];
                this.emojiByValue = new Map();
                return this.emojis;
            })
            .finally(() => {
                this.emojiRequest = null;
            });
        return this.emojiRequest;
    }
    renderEmojis(searchTerm = '', selectedCategory = 'All') {
        const root = this.emojiPanel?.querySelector('#categories');
        if (!(root instanceof HTMLElement) || !Array.isArray(this.emojis)) return;
        const query = String(searchTerm).trim().toLowerCase();
        const terms = query.split(/\s+/).filter(Boolean);
        const category = String(selectedCategory || 'All');
        let items;
        if (category === 'Recent') {
            items = this.recentEmojis.map((emoji) => this.emojiByValue.get(emoji)).filter(Boolean);
        } else {
            items = category === 'All' ? this.emojis : this.emojis.filter((item) => item.category === category);
        }
        if (terms.length) {
            items = items.filter((item) => terms.every((term) => item.searchText.includes(term)));
        }
        root.replaceChildren();
        root.scrollTop = 0;
        this.emojiRenderState = {
            items,
            offset: 0,
            category,
            query,
            currentGroup: null,
            currentGrid: null,
        };
        if (!items.length) {
            root.append(
                createElement('div', {
                    className: 'emoji-picker-state',
                    text: query
                        ? this.message('No emojis found for "{query}".', { query: searchTerm.trim() })
                        : this.message('No emojis in this category.'),
                })
            );
            return;
        }

        this.appendEmojiBatch();
    }
    appendEmojiBatch() {
        const root = this.emojiPanel?.querySelector('#categories');
        const state = this.emojiRenderState;
        if (!(root instanceof HTMLElement) || !state || !Array.isArray(state.items)) return;
        if (state.offset >= state.items.length) return;
        const end = Math.min(state.offset + this.emojiBatchSize, state.items.length);
        let buttons = document.createDocumentFragment();
        const flushButtons = () => {
            if (state.currentGrid instanceof HTMLElement && buttons.childNodes.length) {
                state.currentGrid.append(buttons);
                buttons = document.createDocumentFragment();
            }
        };
        for (let index = state.offset; index < end; index += 1) {
            const item = state.items[index];
            const group = state.category === 'All' && !state.query ? item.category : '';
            if (group !== state.currentGroup || !(state.currentGrid instanceof HTMLElement)) {
                flushButtons();
                const section = createElement('div', {
                    className: 'emoji-picker-section',
                });
                if (group) {
                    section.append(
                        createElement('div', {
                            className: 'emoji-picker-section-title',
                            text: this.message(group),
                        })
                    );
                }
                const grid = createElement('div', {
                    className: 'emojiContainer',
                });
                section.append(grid);
                root.append(section);
                state.currentGroup = group;
                state.currentGrid = grid;
            }
            buttons.append(
                createElement('button', {
                    className: 'emoji',
                    text: item.emoji,
                    attributes: {
                        type: 'button',
                        title: item.description || item.emoji,
                        'aria-label': item.description || item.emoji,
                        'data-emoji-value': item.emoji,
                    },
                })
            );
        }
        flushButtons();
        state.offset = end;
    }
}
class ChatController extends FeatureController {
    constructor(app, name) {
        super(app, name);
        this.root = null;
        this.messages = null;
        this.input = null;
        this.mode = app.settings.chat.showClientChat ? 'party' : 'main';
        this.muted = new Set();
        this.blocked = { names: [], messages: [] };
        this.sendQueue = Promise.resolve();
        this.onContext = null;
        this.settingsPanel = null;
        this.unreadCount = 0;
        this.scrollStateFrame = 0;
        this.nativeChatBlocks = new Map();
        this.nativeChatSyncQueued = false;
        this.blockedRequest = null;
        this.history = [];
        this.historyIndex = -1;
        this.historyDraft = '';
        this.emojiPicker = new EmojiPicker(app, this.resources, () => this.input);
    }
    blurChat() {
        if (this.input) {
            this.input.blur();
        }
        this.emojiPicker?.panel?.classList.add('hidden_full');
        const canvas = document.querySelector(SELECTORS.canvas);
        if (canvas instanceof HTMLElement) {
            canvas.focus();
        } else {
            window.focus();
        }
    }
    async mount() {
        this.createView();
        this.overrideNativeChat();
        this.bindHost(this.app.host.adapter);
        this.resources.add(this.app.host.on('change', (adapter) => this.bindHost(adapter)));
        this.resources.add(this.app.backend.on('chat-message', (message) => this.renderBackendMessage(message)));
        this.loadBlockedData();
        this.setMode(this.mode, false);
    }
    createView() {
        const root = createElement('aside', {
            className: 'modChat',
            attributes: { 'data-sigmod-localize': '' },
        });
        const inner = createElement('div', { className: 'modChat__inner' });
        const scrollButton = createElement('button', {
            attributes: {
                id: 'scroll-down-btn',
                type: 'button',
                'aria-label': 'Jump to latest messages',
                title: 'Jump to latest messages',
            },
        });
        scrollButton.innerHTML = icon('caretDown', 18) + '<span class="chat-new-count"></span>';
        const tabs = createElement('div', {
            className: 'modchat-chatbuttons',
        });
        const main = createElement('button', {
            className: 'chatButton',
            attributes: { id: 'mainchat', type: 'button' },
            text: 'Main',
        });
        const party = createElement('button', {
            className: 'chatButton',
            attributes: { id: 'partychat', type: 'button' },
            text: 'Party',
        });
        const tag = createElement('span', { className: 'tagText' });
        const messages = createElement('div', {
            className: 'scroll',
            attributes: { id: 'mod-messages' },
        });
        const inputContainer = createElement('div', {
            attributes: { id: 'chatInputContainer' },
        });
        const input = createElement('input', {
            className: 'chatInput',
            attributes: {
                id: 'chatSendInput',
                type: 'text',
                maxlength: '250',
                autocomplete: 'off',
                placeholder: 'Message...',
            },
        });
        const settings = createElement('button', {
            className: 'chatButton chat-icon-btn',
            attributes: {
                id: 'openChatSettings',
                type: 'button',
                'aria-label': 'Chat settings',
                title: 'Chat settings',
            },
        });
        settings.innerHTML = icon('gear', 15);
        const emoji = createElement('button', {
            className: 'chatButton chat-icon-btn',
            attributes: {
                id: 'openEmojiMenu',
                type: 'button',
                'aria-label': 'Emojis',
                title: 'Emojis',
            },
        });
        emoji.innerHTML = icon('smiley', 16);
        const send = createElement('button', {
            className: 'chatButton chat-send-btn',
            attributes: {
                id: 'sendButton',
                type: 'button',
                'aria-label': 'Send message',
            },
        });
        send.innerHTML = icon('send', 16);
        tabs.append(main, party, tag);
        inputContainer.append(input, settings, emoji, send);
        inner.append(scrollButton, tabs, messages, inputContainer);
        root.append(inner);
        document.body.append(root);
        this.app.i18n?.translateTree(root);
        this.root = root;
        this.messages = messages;
        this.input = input;
        this.createChatSettings(settings);
        this.createEmojiMenu(emoji);
        this.applyChatPreferences();
        this.applyColors();
        this.updateInputAvailability();
        this.resources.listen(document, 'sigmod:languagechange', () => {
            const setLabel = (selector, key, replaceText = false) => {
                const element = this.root?.querySelector(selector);
                if (!(element instanceof HTMLElement)) return;
                if (replaceText) element.textContent = this.message(key);
                element.setAttribute('aria-label', this.message(key));
                if (element.hasAttribute('title')) element.title = this.message(key);
            };
            setLabel('#mainchat', 'Main', true);
            setLabel('#partychat', 'Party', true);
            setLabel('#sendButton', 'Send message');
            setLabel('#openChatSettings', 'Chat settings');
            setLabel('#openEmojiMenu', 'Emojis');
            const scrollButton = this.root?.querySelector('#scroll-down-btn');
            if (scrollButton instanceof HTMLElement) scrollButton.title = this.message('Jump to latest messages');
            this.updateInputAvailability();
            this.updateScrollState();
            this.emojiPicker.syncLocalizedView();
        });
        this.resources.add(
            this.app.settingsStore.onChange((path) => {
                if (!path || path.startsWith('chat.')) {
                    this.applyChatPreferences();
                    this.applyColors();
                }
            })
        );
        this.resources.add(this.app.backend.on('sigmally-user', () => this.updateInputAvailability()));
        this.resources.listen(main, 'click', () => this.setMode('main'));
        this.resources.listen(party, 'click', () => this.setMode('party'));
        this.resources.listen(send, 'click', () => this.submit());
        this.resources.listen(scrollButton, 'click', () => this.scrollToBottom(true));
        this.resources.listen(messages, 'scroll', () => this.scheduleScrollStateUpdate());
        this.resources.timeout(() => this.updateScrollState(), 0);
        this.resources.listen(input, 'keydown', (event) => {
            event.stopPropagation();
            if (event.key === 'Escape') {
                event.preventDefault();
                this.blurChat();
                return;
            }
            if (event.key === 'Enter') {
                event.preventDefault();
                this.submit();
                return;
            }
            if (event.key === 'ArrowUp') {
                if (this.history.length > 0) {
                    if (this.historyIndex === -1) {
                        this.historyDraft = input.value;
                    }
                    if (this.historyIndex + 1 < this.history.length) {
                        this.historyIndex += 1;
                        input.value = this.history[this.historyIndex];
                        input.setSelectionRange(input.value.length, input.value.length);
                        event.preventDefault();
                    }
                }
                return;
            }
            if (event.key === 'ArrowDown') {
                if (this.historyIndex > 0) {
                    this.historyIndex -= 1;
                    input.value = this.history[this.historyIndex];
                    input.setSelectionRange(input.value.length, input.value.length);
                    event.preventDefault();
                } else if (this.historyIndex === 0) {
                    this.historyIndex = -1;
                    input.value = this.historyDraft;
                    input.setSelectionRange(input.value.length, input.value.length);
                    event.preventDefault();
                }
                return;
            }
        });
        this.resources.listen(document, 'keydown', (event) => {
            if (event.key !== 'Enter' || isTyping() || input.disabled) return;
            event.preventDefault();
            // Sigmally handles Enter on window and would otherwise focus its hidden textbox.
            event.stopPropagation();
            input.focus();
        });
        const canvas = document.querySelector(SELECTORS.canvas);
        if (canvas) {
            this.resources.listen(canvas, 'pointerdown', () => {
                if (document.activeElement === this.input) {
                    this.blurChat();
                }
            });
        }
        this.resources.listen(messages, 'contextmenu', (event) => this.openMessageMenu(event));
        this.resources.add(() => root.remove());
    }
    /**
     * Hide Sigmally's canvas-rendered chat while preserving its DOM and handlers.
     * The host can replace or restyle this node after startup, so CSS is the
     * authority and the observer only reapplies accessibility metadata.
     */
    overrideNativeChat() {
        const style = createElement('style', {
            attributes: {
                'data-sigmod-native-chat-override': BUILD.release,
            },
        });
        style.textContent = `${SELECTORS.chatBlock} { display: none !important; visibility: hidden !important; pointer-events: none !important; }`;
        (document.head || document.documentElement).append(style);
        this.resources.add(() => style.remove());

        this.resources.timeout(() => {
            const showChat = document.querySelector('#showChat');
            if (showChat instanceof HTMLInputElement && showChat.checked) {
                showChat.click();
            }
            if (showChat) {
                const li = showChat.closest('li');
                if (li) li.style.display = 'none';
            }
        }, 1000);

        this.resources.listen(window, 'beforeunload', () => {
            try {
                const settingsStr = localStorage.getItem('settings');
                if (settingsStr) {
                    const settings = JSON.parse(settingsStr);
                    settings.showChat = true;
                    localStorage.setItem('settings', JSON.stringify(settings));
                }
            } catch {}
        });

        const sync = () => {
            this.nativeChatSyncQueued = false;
            const chatBlock = document.querySelector(SELECTORS.chatBlock);
            if (!(chatBlock instanceof HTMLElement) || this.nativeChatBlocks.has(chatBlock)) return;
            this.nativeChatBlocks.set(chatBlock, {
                ariaHidden: chatBlock.getAttribute('aria-hidden'),
                marker: chatBlock.getAttribute('data-sigmod-native-chat'),
            });
            chatBlock.setAttribute('data-sigmod-native-chat', 'overridden');
            chatBlock.setAttribute('aria-hidden', 'true');
        };
        const scheduleSync = () => {
            if (this.nativeChatSyncQueued) return;
            this.nativeChatSyncQueued = true;
            queueMicrotask(sync);
        };
        sync();
        const observer = new MutationObserver(() => {
            const current = document.querySelector(SELECTORS.chatBlock);
            if (!(current instanceof HTMLElement) || !this.nativeChatBlocks.has(current)) scheduleSync();
        });
        this.resources.observe(observer, document.documentElement, {
            childList: true,
            subtree: true,
        });
        this.resources.add(() => {
            for (const [chatBlock, previous] of this.nativeChatBlocks) {
                if (!chatBlock.isConnected) continue;
                if (previous.marker === null) chatBlock.removeAttribute('data-sigmod-native-chat');
                else chatBlock.setAttribute('data-sigmod-native-chat', previous.marker);
                if (previous.ariaHidden === null) chatBlock.removeAttribute('aria-hidden');
                else chatBlock.setAttribute('aria-hidden', previous.ariaHidden);
            }
            this.nativeChatBlocks.clear();
        });
    }
    createChatSettings(settingsButton) {
        const menu = this.app.features.get('menu');
        const panel = menu?.root?.querySelector('#mod_chat_settings');
        if (!(panel instanceof HTMLElement)) return;
        this.settingsPanel = panel;

        const bindDisplay = (selector, path) => {
            const value = unwrapSettingScalar(this.app.settingsStore.get(path));
            const input = panel.querySelector(selector);
            if (!(input instanceof HTMLInputElement)) return;
            input.value = menu?.bindingDisplay(value) ?? '';
            input.dataset.bindingValue = typeof value === 'string' ? value : '';
        };
        bindDisplay('#chat-location-key', 'macros.keys.location');
        bindDisplay('#chat-toggle-key', 'macros.keys.toggle.chat');

        const bindBoolean = (id, path) => {
            const input = panel.querySelector(`#${id}`);
            if (!(input instanceof HTMLInputElement)) return;
            input.checked = Boolean(unwrapSettingScalar(this.app.settingsStore.get(path)));
            this.resources.listen(input, 'change', () => {
                this.app.settingsStore.set(path, input.checked);
                this.applyChatPreferences();
            });
        };
        bindBoolean('showChatTime', 'chat.showTime');
        bindBoolean('showNameColors', 'chat.showNameColors');
        bindBoolean('showPartyMain', 'chat.showChatButtons');
        bindBoolean('blurTag', 'chat.blurTag');
        bindBoolean('compactChat', 'chat.compact');

        const locationText = panel.querySelector('#locationText');
        if (locationText instanceof HTMLInputElement) {
            locationText.value = this.app.settings.chat.locationText || '{pos}';
            this.resources.listen(locationText, 'input', () => {
                this.app.settingsStore.set('chat.locationText', locationText.value || '{pos}');
            });
        }

        const normalizePickerColor = (value, fallback) =>
            /^#[0-9a-f]{6}/i.test(String(value ?? '')) ? String(value).slice(0, 7) : fallback;
        for (const [id, path, fallback] of [
            ['chatTextColorInput', 'chat.textColor', '#ffffff'],
            ['chatBackgroundInput', 'chat.bgColor', '#000000'],
            ['chatThemeColorInput', 'chat.themeColor', '#8a25e5'],
        ]) {
            const input = panel.querySelector(`#${id}`);
            if (!(input instanceof HTMLInputElement)) continue;
            input.value = normalizePickerColor(unwrapSettingScalar(this.app.settingsStore.get(path)), fallback);
            this.resources.listen(input, 'input', () => {
                this.app.settingsStore.set(path, input.value);
                this.applyColors();
            });
        }
        this.app.dependencies
            .load('colorPicker')
            .then((Alwan) => this.upgradeChatColorPickers(Alwan))
            .catch((error) => this.app.logger.warnOnce('chat-color-picker', 'Unable to load chat color pickers', error));

        this.resources.listen(settingsButton, 'click', () => {
            const menuController = this.app.features.get('menu');
            if (!menuController?.root) return;
            this.emojiPanel?.classList.add('hidden_full');
            menuController.open();
            menuController.openTab('mod_chat_settings');
        });
    }
    upgradeChatColorPickers(Alwan) {
        if (this.resources.disposed || typeof Alwan !== 'function' || !(this.settingsPanel instanceof HTMLElement)) return;
        const definitions = [
            ['chatTextColor', 'chat.textColor', true, DEFAULT_SETTINGS.chat.textColor],
            ['chatBackground', 'chat.bgColor', true, DEFAULT_SETTINGS.chat.bgColor],
            ['chatThemeChanger', 'chat.themeColor', true, DEFAULT_SETTINGS.chat.themeColor],
        ];
        for (const [id, path, opacity, fallback] of definitions) {
            const container = this.settingsPanel.querySelector(`#${id}`);
            if (!(container instanceof HTMLElement)) continue;
            const fallbackChildren = [...container.childNodes].map((node) => node.cloneNode(true));
            container.replaceChildren();
            let picker;
            try {
                picker = new Alwan(`#${id}`, {
                    id: `edit-${id}`,
                    color: unwrapSettingScalar(this.app.settingsStore.get(path)) || fallback,
                    theme: 'dark',
                    opacity,
                    format: 'hex',
                    default: fallback,
                    swatches: ['black', 'white', 'red', 'blue', 'green'],
                });
            } catch (error) {
                container.replaceChildren(...fallbackChildren);
                this.app.logger.warnOnce(`chat-color-picker-${id}`, `Unable to initialize ${id}`, error);
                continue;
            }
            const pickerElement = document.getElementById(`edit-${id}`);
            if (pickerElement instanceof HTMLElement) {
                const reset = createColorPickerReset(`Reset ${id}`);
                pickerElement.append(reset.container);
                this.resources.listen(reset.button, 'click', () => {
                    if (typeof picker.setColor === 'function') picker.setColor(fallback);
                    this.app.settingsStore.set(path, fallback);
                    this.applyColors();
                });
            }
            if (typeof picker.on === 'function') {
                picker.on('change', (event) => {
                    if (typeof event?.hex !== 'string') return;
                    this.app.settingsStore.set(path, event.hex);
                    this.applyColors();
                });
            }
            this.resources.add(() => {
                if (typeof picker.destroy === 'function') picker.destroy();
            });
        }
    }
    get emojiPanel() {
        return this.emojiPicker.panel;
    }
    get recentEmojis() {
        return this.emojiPicker.recentEmojis;
    }
    loadRecentEmojis() {
        return this.emojiPicker.loadRecentEmojis();
    }
    rememberEmoji(value) {
        return this.emojiPicker.rememberEmoji(value);
    }
    createEmojiMenu(emojiButton) {
        return this.emojiPicker.createEmojiMenu(emojiButton);
    }
    renderEmojiCategoryTabs() {
        return this.emojiPicker.renderEmojiCategoryTabs();
    }
    loadEmojis() {
        return this.emojiPicker.loadEmojis();
    }
    renderEmojis(searchTerm = '', selectedCategory = 'All') {
        return this.emojiPicker.renderEmojis(searchTerm, selectedCategory);
    }
    appendEmojiBatch() {
        return this.emojiPicker.appendEmojiBatch();
    }
    applyChatPreferences() {
        if (!(this.root instanceof HTMLElement)) return;
        const settings = this.app.settings.chat;
        const compact = Boolean(settings.compact);
        this.root.classList.toggle('mod-compact', compact);
        this.emojiPanel?.classList.toggle('mod-compact', compact);
        const emojiButton = this.root.querySelector('#openEmojiMenu');
        if (emojiButton instanceof HTMLElement) emojiButton.style.display = 'flex';
        const showButtons = settings.showChatButtons !== false;
        const header = this.root.querySelector('.modchat-chatbuttons');
        if (header instanceof HTMLElement) header.style.display = showButtons ? 'flex' : 'none';
        this.root.style.maxHeight = showButtons ? '285px' : '250px';
        this.root.style.minHeight = showButtons ? '285px' : '250px';
        const inner = this.root.querySelector('.modChat__inner');
        if (inner instanceof HTMLElement) {
            inner.style.maxHeight = showButtons ? '265px' : '230px';
            inner.style.minHeight = showButtons ? '265px' : '230px';
        }
        const blur = Boolean(settings.blurTag);
        this.root.querySelector('.tagText')?.classList.toggle('blur', blur);
        document.querySelector('#tag')?.classList.toggle('blur', blur);
        for (const time of this.root.querySelectorAll('.time')) {
            if (time instanceof HTMLElement) time.style.display = settings.showTime === false ? 'none' : '';
        }
        for (const author of this.root.querySelectorAll('.message_name')) {
            if (!(author instanceof HTMLElement)) continue;
            author.style.color = settings.showNameColors === false ? '#fafafa' : author.dataset.sigmodColor || '#fafafa';
        }
    }
    bindHost(adapter) {
        this.resources.children.get('host-chat')?.dispose();
        if (!adapter) return;
        const events = this.resources.child('host-chat');
        events.add(
            adapter.on('chat', (message) => {
                if (this.mode === 'main') this.addMessage(message);
            })
        );
    }
    setMode(mode, persist = true) {
        this.mode = mode === 'party' ? 'party' : 'main';
        if (persist) this.app.settingsStore.set('chat.showClientChat', this.mode === 'party');
        if (this.messages) this.messages.replaceChildren();
        this.unreadCount = 0;
        const mainButton = this.root?.querySelector('#mainchat');
        const partyButton = this.root?.querySelector('#partychat');
        mainButton?.classList.toggle('active', this.mode === 'main');
        partyButton?.classList.toggle('active', this.mode === 'party');
        const tag = this.root?.querySelector('.tagText');
        if (tag)
            tag.textContent =
                this.mode === 'party' && this.app.settings.settings.tag
                    ? this.message('Tag: {tag}', { tag: this.app.settings.settings.tag })
                    : '';
        if (this.mode === 'party') {
            this.addMessage({
                name: '[SERVER]',
                color: '#5a44eb',
                message: this.app.settings.settings.tag
                    ? this.message('Welcome to the SigMod party chat!')
                    : this.message('You need to be in a tag to use the SigMod party chat.'),
            });
        }
        this.updateInputAvailability();
        this.resources.timeout(() => {
            this.scrollToBottom(false);
            this.updateScrollState();
        }, 0);
    }
    updateInputAvailability() {
        if (!(this.input instanceof HTMLInputElement)) return;
        const user = this.app.state.user || (isObject(window.gameSettings) ? window.gameSettings.user : null);
        const requiresLogin = this.mode === 'main' && !user;
        const partyUnavailable = this.mode === 'party' && !this.app.settings.settings.tag;
        this.input.disabled = partyUnavailable;
        this.input.placeholder = requiresLogin
            ? this.message('Login to use the chat')
            : partyUnavailable
              ? this.message('Join a tag to use party chat')
              : this.message('Message...');
        const send = this.root?.querySelector('#sendButton');
        if (send instanceof HTMLButtonElement) send.disabled = this.input.disabled;
    }
    submit() {
        const value = this.input?.value.trim();
        if (!value) {
            this.blurChat();
            return;
        }
        this.input.value = '';
        this.historyDraft = '';
        this.historyIndex = -1;
        if (!this.history.length || this.history[0] !== value) {
            this.history.unshift(value);
            if (this.history.length > 50) this.history.pop();
        }
        const lower = value.toLowerCase();
        if (lower === '/clear' || lower === '/c') {
            this.messages?.replaceChildren();
            this.unreadCount = 0;
            this.updateScrollState();
            return;
        }
        if (lower === '/party' || lower === '/p') {
            this.setMode('party');
            return;
        }
        if (lower === '/main' || lower === '/m') {
            this.setMode('main');
            return;
        }
        if (lower.startsWith('/p ') || lower.startsWith('/party ')) {
            const partyMsg = value.replace(/^\/(?:party|p)\s+/, '').trim();
            if (partyMsg && this.app.settings.settings.tag) {
                this.app.backend.send('chat-message', { message: partyMsg });
                this.scrollToBottom(true);
            }
            return;
        }
        if (this.mode === 'party') {
            if (this.app.settings.settings.tag) {
                this.app.backend.send('chat-message', { message: value });
            }
        } else {
            this.queueGameChat(value);
        }
        this.scrollToBottom(true);
    }
    queueGameChat(message) {
        const limit = location.search.startsWith('?ip=') ? 64 : 16;
        const parts = [];
        let current = '';
        const words = message.split(/\s+/).filter(Boolean);
        for (let word of words) {
            while (word.length > limit) {
                const sub = word.slice(0, limit);
                word = word.slice(limit);
                if (current) {
                    parts.push(current);
                    current = '';
                }
                parts.push(sub);
            }
            if (!word) continue;
            if (!current) {
                current = word;
            } else if (current.length + word.length + 1 <= limit) {
                current += ` ${word}`;
            } else {
                parts.push(current);
                current = word;
            }
        }
        if (current) parts.push(current);
        if (!parts.length) return;
        this.sendQueue = this.sendQueue.then(async () => {
            for (let index = 0; index < parts.length; index += 1) {
                if (this.resources.disposed) return;
                this.app.sendChat(parts[index]);
                if (index < parts.length - 1) await sleep(1_000);
            }
        });
    }
    renderBackendMessage(content) {
        if (!isObject(content) || this.mode !== 'party') return;
        let name = typeof content.name === 'string' ? content.name : 'Unnamed';
        if (content.admin) name = `[Owner] ${name}`;
        else if (content.mod) name = `[Mod] ${name}`;
        else if (content.vip) name = `[VIP] ${name}`;
        this.addMessage({
            name,
            message: String(content.message ?? ''),
            color: typeof content.color === 'string' ? content.color : '#fafafa',
        });
    }
    addMessage({ name = 'Unnamed', message = '', color = '#fafafa', time: timestamp = Date.now() }) {
        if (!this.messages || this.isBlocked(name, message) || this.muted.has(name)) return;
        const atBottom = this.messages.scrollHeight - this.messages.scrollTop - this.messages.clientHeight < 30;
        const row = createElement('div', { className: 'message' });
        row.dataset.name = name;
        const line = createElement('div', {
            className: 'sigmod-chat-line',
        });
        const nameWrapper = createElement('div', {
            className: 'sigmod-chat-author',
        });
        const skinNameMatch = String(name).match(/^\{(.*?)\}(.*)$/);
        const displayName = skinNameMatch ? skinNameMatch[2] : String(name);
        const author = createElement('span', {
            className: 'message_name',
            text: displayName,
        });
        const friendSettings = this.app.state.friends.settings;
        const isFriend = this.app.state.friends.names.has(name) || this.app.state.friends.names.has(displayName);
        const glowColor = isFriend ? friendSettings.highlight_color || color : color;
        author.dataset.sigmodColor = glowColor;
        author.style.color = this.app.settings.chat.showNameColors ? glowColor : '#fafafa';
        if (isFriend && friendSettings.highlight_friends) {
            author.style.textShadow = `0 1px 3px ${glowColor}`;
        }
        nameWrapper.append(author, document.createTextNode(':'));
        line.append(nameWrapper);
        const textSpan = createElement('span', {
            className: 'chatMessage-text',
        });
        textSpan.textContent = String(message);
        line.append(textSpan);
        row.append(line);
        if (this.app.settings.chat.showTime && timestamp) {
            const date = new Date(timestamp);
            const hours = date.getHours();
            const minutes = String(date.getMinutes()).padStart(2, '0');
            const ampm = hours >= 12 ? 'PM' : 'AM';
            const formattedHours = (hours % 12 || 12).toString().padStart(2, '0');
            row.append(
                createElement('span', {
                    className: 'time',
                    text: `${formattedHours}:${minutes} ${ampm}`,
                })
            );
        }
        this.messages.append(row);
        while (this.messages.children.length > 200) this.messages.firstElementChild?.remove();
        if (atBottom) {
            this.scrollToBottom(false);
        } else {
            this.unreadCount += 1;
            this.updateScrollState();
        }
    }
    openMessageMenu(event) {
        if (event.button !== 2) return;
        const row = event.target instanceof Element ? event.target.closest('.message') : null;
        const name = row?.dataset.name;
        if (!name || name === '[SERVER]' || this.onContext) return;
        event.preventDefault();
        const contextMenu = document.createElement('div');
        contextMenu.classList.add('chat-context');
        const muteButton = createElement('button', {
            text: 'Mute',
            attributes: { type: 'button', id: 'muteButton' },
        });
        contextMenu.append(createElement('span', { text: name }), muteButton);
        contextMenu.style.left = `${event.pageX}px`;
        contextMenu.style.top = `${event.pageY - 80}px`;
        document.body.appendChild(contextMenu);
        this.onContext = contextMenu;
        const disposeContextMenu = () => {
            contextMenu.remove();
            this.onContext = null;
            if (this.contextMenuDisposer) {
                this.contextMenuDisposer();
                this.contextMenuDisposer = null;
            }
        };
        muteButton.addEventListener('click', () => {
            const confirmMsg =
                name === 'Spectator'
                    ? (this.app.i18n?.message('Are you sure you want to mute all spectators until you refresh the page?') ??
                      'Are you sure you want to mute all spectators until you refresh the page?')
                    : (this.app.i18n?.message("Are you sure you want to mute '{name}' until you refresh the page?", { name }) ??
                      `Are you sure you want to mute '${name}' until you refresh the page?`);
            if (confirm(confirmMsg)) {
                this.muted.add(name);
                this.root?.querySelectorAll('.message').forEach((message) => {
                    if (message.dataset.name === name) message.remove();
                });
            }
            disposeContextMenu();
        });
        const closeMenu = (e) => {
            if (!contextMenu.contains(e.target)) disposeContextMenu();
        };
        this.resources.timeout(() => {
            if (this.onContext !== contextMenu || this.resources.disposed) return;
            document.addEventListener('click', closeMenu);
            this.contextMenuDisposer = () => document.removeEventListener('click', closeMenu);
        }, 0);
    }
    isBlocked(name, message) {
        const normalizedName = name.toLowerCase();
        const normalizedMessage = message.toLowerCase();
        return (
            this.blocked.names.some((value) => normalizedName.includes(value)) ||
            this.blocked.messages.some((value) => normalizedMessage.includes(value))
        );
    }
    async loadBlockedData() {
        this.blockedRequest?.abort();
        const controller = new AbortController();
        this.blockedRequest = controller;
        const dispose = () => controller.abort();
        this.resources.add(dispose);
        const timeout = setTimeout(dispose, 5000);
        try {
            if (controller.signal.aborted || this.resources.disposed) return;
            const response = await fetch(`${ENDPOINTS.app}/chat-filter`, {
                signal: controller.signal,
                credentials: 'omit',
                referrerPolicy: 'no-referrer',
                cache: 'no-cache',
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await response.json();
            if (!isObject(data) || typeof data.enabled !== 'boolean' || !Array.isArray(data.names) || !Array.isArray(data.messages)) {
                throw new Error('Invalid chat filter response');
            }
            if (controller.signal.aborted || this.resources.disposed) return;
            this.blocked.names = data.enabled
                ? data.names.filter((value) => typeof value === 'string' && value.length > 0).map((value) => value.toLowerCase())
                : [];
            this.blocked.messages = data.enabled
                ? data.messages.filter((value) => typeof value === 'string' && value.length > 0).map((value) => value.toLowerCase())
                : [];
        } catch (error) {
            if (error?.name === 'AbortError') return;
            this.app.logger.warnOnce('blocked-chat', 'Unable to load the chat filter', error);
        } finally {
            clearTimeout(timeout);
            this.resources.remove(dispose);
            if (this.blockedRequest === controller) this.blockedRequest = null;
        }
    }
    applyColors() {
        if (!this.root) return;
        this.root.style.setProperty('--sigmod-chat-background', this.app.settings.chat.bgColor);
        this.root.style.setProperty('--sigmod-chat-text', this.app.settings.chat.textColor);
        this.root.style.setProperty('--sigmod-chat-accent', this.app.settings.chat.themeColor);
        this.root.style.background = this.app.settings.chat.bgColor;
        for (const text of this.root.querySelectorAll('.chatMessage-text')) {
            text.style.color = this.app.settings.chat.textColor;
        }
    }
    getScrollDistance() {
        if (!this.messages) return 0;
        return Math.max(0, this.messages.scrollHeight - this.messages.scrollTop - this.messages.clientHeight);
    }
    scheduleScrollStateUpdate() {
        if (this.scrollStateFrame) return;
        this.scrollStateFrame = requestAnimationFrame(() => {
            this.scrollStateFrame = 0;
            this.updateScrollState();
        });
    }
    updateScrollState() {
        if (!this.messages || !this.root) return;
        const button = this.root.querySelector('#scroll-down-btn');
        if (!(button instanceof HTMLButtonElement)) return;
        const distance = this.getScrollDistance();
        const atBottom = distance < 36;
        if (atBottom) this.unreadCount = 0;
        button.classList.toggle('is-visible', !atBottom);
        const count = button.querySelector('.chat-new-count');
        if (count instanceof HTMLElement) {
            count.textContent =
                this.unreadCount > 0
                    ? this.message('{count} new', {
                          count: `${Math.min(this.unreadCount, 99)}${this.unreadCount > 99 ? '+' : ''}`,
                      })
                    : this.message('Latest');
        }
        button.setAttribute(
            'aria-label',
            this.unreadCount > 0
                ? this.message('{count} new messages. Jump to latest.', { count: this.unreadCount })
                : this.message('Jump to latest messages')
        );
    }
    scrollToBottom(smooth = true) {
        if (!this.messages) return;
        const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        if (typeof this.messages.scrollTo === 'function') {
            this.messages.scrollTo({
                top: this.messages.scrollHeight,
                behavior: smooth && !reducedMotion ? 'smooth' : 'auto',
            });
        } else {
            this.messages.scrollTop = this.messages.scrollHeight;
        }
        this.unreadCount = 0;
        this.resources.timeout(() => this.updateScrollState(), smooth && !reducedMotion ? 180 : 0);
    }
    toggle() {
        if (!this.root) return;
        this.root.hidden = !this.root.hidden;
    }
    destroy() {
        this.onContext?.remove();
        this.onContext = null;
        if (this.contextMenuDisposer) {
            this.contextMenuDisposer();
            this.contextMenuDisposer = null;
        }
        this.root = null;
        this.messages = null;
        this.input = null;
        this.settingsPanel = null;
        this.emojis = null;
        this.emojiRequest = null;
        this.blockedRequest = null;
        if (this.scrollStateFrame) cancelAnimationFrame(this.scrollStateFrame);
        this.scrollStateFrame = 0;
        this.unreadCount = 0;
        this.muted.clear();
        this.blocked.names = [];
        this.blocked.messages = [];
        this.sendQueue = Promise.resolve();
        super.destroy();
    }
}
// ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
// ~ Party, minimap, macros, and gameplay session                                      ~
// ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
class PartyController extends FeatureController {
    constructor(app, name) {
        super(app, name);
        this.members = new Map();
        this.panel = null;
        this.panelScope = null;
        this.drag = null;
        this.lastScore = null;
        this.sentPositionNull = false;
        this.lastPositionKey = null;
        this.expanded = false;
        this.localSkin = null;
        this.localColor = null;
        this.rowCache = new Map();
        this.skinCache = new Map();
        this.renderRaf = null;
        this.lastStatusKey = null;
    }
    hasTag() {
        const tag = this.app.settings.settings.tag;
        return typeof tag === 'string' && tag.trim().length > 0;
    }
    getTag() {
        const tag = this.app.settings.settings.tag;
        return typeof tag === 'string' && tag.trim().length > 0 ? tag.trim().slice(0, 3) : null;
    }
    shouldShowPanel() {
        return Boolean(this.hasTag() && this.app.settings.settings.showPartyPanel);
    }
    requestRender() {
        if (!this.shouldShowPanel()) {
            this.closePanel();
            return;
        }
        if (this.renderRaf) return;
        this.renderRaf = requestAnimationFrame(() => {
            this.renderRaf = null;
            this.render();
        });
    }
    async mount() {
        const backend = this.app.backend;
        this.resources.add(backend.on('tag-members', (members) => this.renderMembers(members)));
        this.resources.add(backend.on('join-tag', (member) => this.join(member)));
        this.resources.add(backend.on('leave-tag', ({ id } = {}) => this.leave(id)));
        this.resources.add(backend.on('score-tag', (update) => this.updateScore(update)));
        this.resources.add(backend.on('party-member-update', (data) => this.updateMemberStatus(data)));
        this.resources.add(backend.on('close', () => this.resetPartyState()));
        this.resources.listen(document, 'sigmod:languagechange', () => {
            const tagInput = document.querySelector('#tag');
            if (tagInput instanceof HTMLInputElement) tagInput.placeholder = this.message('Tag');
            this.lastStatusKey = null;
            this.requestRender();
            if (this.lock) this.showLockOverlay(this.lock);
        });
        this.resources.add(
            backend.on('open', () => {
                this.resetPartyState();
                this.publishIdentity();
                this.syncPublishTimers();
                this.publishScore();
                this.publishPosition();
                this.publishMemberStatus();
            })
        );
        this.bindIdentityInputs();
        this.syncPublishTimers();

        const bindHost = (adapter) => {
            if (!adapter) return;
            this.resources.child('host-party-events').dispose();
            const events = this.resources.child('host-party-events');
            events.add(adapter.on('play-sent', (data) => this.handlePlaySent(data)));
            events.add(
                adapter.on('play-state', (playing) => {
                    if (playing) {
                        this.localColor = this.resolveLocalColor() || this.localColor;
                        this.localSkin = this.resolveLocalSkin() || this.localSkin;
                    }
                    this.publishScore();
                    this.publishPosition();
                    this.publishMemberStatus();
                    this.requestRender();
                })
            );
        };
        this.resources.add(this.app.host.on('change', bindHost));
        if (this.app.host.adapter) bindHost(this.app.host.adapter);

        if (this.shouldShowPanel()) {
            this.ensurePanel();
            this.requestRender();
        } else {
            this.closePanel();
        }
    }
    syncPublishTimers() {
        const enabled = this.hasTag();
        const current = this.resources.children.get('party-publish');
        if (!enabled) {
            current?.dispose();
            return;
        }
        if (current && !current.disposed) return;
        const scope = this.resources.child('party-publish');
        scope.interval(() => this.publishPosition(), TIMING.positionPublish);
        scope.interval(() => {
            this.publishScore();
            this.publishMemberStatus();
        }, TIMING.scorePublish);
    }
    ensureTagInput() {
        let tagInput = document.querySelector('#tag');
        if (tagInput instanceof HTMLInputElement) return tagInput;
        const nick = document.querySelector(SELECTORS.nickname);
        if (!(nick instanceof HTMLInputElement)) return null;
        const parent = nick.parentElement;
        if (parent instanceof HTMLElement) {
            parent.style.display = 'flex';
            parent.style.gap = '5px';
        }
        tagInput = createElement('input', {
            className: 'form-control',
            attributes: { id: 'tag', placeholder: this.message('Tag'), maxlength: '3' },
        });
        nick.insertAdjacentElement('beforebegin', tagInput);
        return tagInput;
    }
    resolveLocalSkin(playData = null) {
        let raw = null;
        if (playData && typeof playData.skin === 'string' && playData.skin.trim()) {
            raw = playData.skin.trim();
        }
        if (!raw) {
            const adapter = this.app.host.adapter;
            if (adapter?.protocol?.cells && adapter.protocol.owned?.size > 0) {
                for (const id of adapter.protocol.owned) {
                    const cell = adapter.protocol.cells.get(id);
                    if (cell?.skin && typeof cell.skin === 'string' && cell.skin.trim()) {
                        raw = cell.skin.trim();
                        break;
                    }
                }
            }
        }
        if (!raw && Array.isArray(window.settings?.userData?.lastSkinUsed) && window.settings.userData.lastSkinUsed.length > 0) {
            const entry = window.settings.userData.lastSkinUsed[0];
            if (typeof entry === 'string') {
                const shopSkins = window.settings?.shop?.skins;
                if (Array.isArray(shopSkins)) {
                    const found = shopSkins.find((s) => s._id === entry || s.name === entry);
                    if (found?.name) raw = found.name;
                    else raw = entry;
                } else {
                    raw = entry;
                }
            }
        }
        if (!raw && typeof window.settings?.gameSettings?.skin === 'string' && window.settings.gameSettings.skin.trim()) {
            raw = window.settings.gameSettings.skin.trim();
        }
        if (!raw) {
            try {
                const st = JSON.parse(localStorage.getItem('settings') || '{}');
                if (typeof st.skin === 'string' && st.skin.trim()) raw = st.skin.trim();
            } catch {}
        }
        return normalizePartySkin(raw);
    }
    getSkinUrl(skinName) {
        let name = normalizePartySkin(skinName);
        if (!name) return null;
        const shopSkins = window.settings?.shop?.skins;
        if (Array.isArray(shopSkins)) {
            const found = shopSkins.find((s) => s._id === name || s.name === name);
            if (found?.name) name = normalizePartySkin(found.name);
        }
        if (!name) return null;
        const encoded = encodeURIComponent(name);
        return `https://sigmally.com/static/skins/${encoded}.png`;
    }
    createColorAvatar(color) {
        const hex = typeof color === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(color) ? color : '#3b82f6';
        return createElement('span', {
            className: 'party-avatar party-avatar-color',
            attributes: {
                style: `background-color: ${hex} !important; display: inline-block !important; width: 14px; height: 14px; min-width: 14px; min-height: 14px; border-radius: 50%; box-sizing: border-box;`,
                title: this.message('Cell color'),
            },
        });
    }
    isLocalPlaying() {
        if (isDeadScreenVisible()) return false;
        if (!isMenuClosed()) return false;
        const adapter = this.app.host.adapter;
        if (adapter) {
            const snap = adapter.snapshot();
            return Boolean(snap.playing || Number(snap.ownedCount) > 0);
        }
        return Boolean(this.app.state.player.alive);
    }
    resolveLocalColor() {
        // 1. Check SigFixes world cells if SigFixes is active
        const sigfixApi = window.sigfix || this.app.host.adapter?.api;
        if (sigfixApi?.world?.cells instanceof Map && sigfixApi.world.views) {
            for (const view of sigfixApi.world.views.values()) {
                const owned = view?.owned;
                if (!owned) continue;
                for (const id of owned) {
                    const cell = sigfixApi.world.cells.get(id);
                    if (cell && typeof cell.red === 'number' && typeof cell.green === 'number' && typeof cell.blue === 'number') {
                        return `#${rgbToHex(cell.red * 255, cell.green * 255, cell.blue * 255)}`;
                    }
                }
            }
        }

        // 2. Check native host adapter protocol cells
        const adapter = this.app.host.adapter;
        if (adapter?.protocol?.cells && adapter.protocol.owned?.size > 0) {
            for (const id of adapter.protocol.owned) {
                const cell = adapter.protocol.cells.get(id);
                if (cell?.color && Array.isArray(cell.color)) {
                    return `#${rgbToHex(...cell.color)}`;
                }
            }
        }

        // 3. Check custom cell color settings in SigMod or SigFixes
        if (this.app.settings.game?.cellColor) {
            return this.app.settings.game.cellColor;
        }
        if (sigfixApi?.settings?.cellColor && typeof sigfixApi.settings.cellColor === 'string') {
            return sigfixApi.settings.cellColor;
        }
        return null;
    }
    updateLocalNickname(rawNick) {
        if (typeof rawNick !== 'string') return;
        const nick = rawNick.trim() || 'Guest';
        const changed = this.app.state.nickname !== nick;
        this.app.state.nickname = nick;

        const selfSid = String(this.app.state.backend.sid);
        const selfMember = this.members.get(selfSid);
        let memberNickChanged = false;
        if (selfMember && selfMember.nick !== nick) {
            selfMember.nick = nick;
            memberNickChanged = true;
        }

        if (changed || memberNickChanged) {
            this.app.backend.send('update-nick', nick);
            this.requestRender();
        }
    }
    handlePlaySent(playData = null) {
        const playNick = typeof playData?.name === 'string' && playData.name.trim() ? playData.name : null;
        const inputNick = document.querySelector(SELECTORS.nickname)?.value?.trim() || null;
        const activeNick = playNick || inputNick;
        if (activeNick) {
            this.updateLocalNickname(activeNick);
        }
        this.localSkin = this.resolveLocalSkin(playData);
        this.localColor = this.resolveLocalColor();
        this.lastStatusKey = null;
        this.publishMemberStatus();
        this.requestRender();
    }
    bindIdentityInputs() {
        const setupNicknameInput = (input) => {
            if (!(input instanceof HTMLInputElement) || input._nickBound) return;
            input._nickBound = true;
            if (input.value.trim()) {
                this.updateLocalNickname(input.value);
            }
            const onNickChange = () => {
                this.updateLocalNickname(input.value);
            };
            this.resources.listen(input, 'input', onNickChange);
            this.resources.listen(input, 'change', onNickChange);
            this.resources.listen(input, 'blur', onNickChange);
        };

        const initialNickInput = document.querySelector(SELECTORS.nickname);
        if (initialNickInput instanceof HTMLInputElement) setupNicknameInput(initialNickInput);

        const onPlayAction = () => {
            const currentNick = document.querySelector(SELECTORS.nickname)?.value;
            if (currentNick) this.updateLocalNickname(currentNick);
            this.resources.timeout(() => this.handlePlaySent(), 60);
        };

        this.resources.listen(document, 'click', (event) => {
            if (
                event.target instanceof Element &&
                event.target.closest(`${SELECTORS.play}, ${SELECTORS.continueButton}, #play-btn, #btn-play, #continue_button, .play-button`)
            ) {
                onPlayAction();
            }
        });

        this.resources.listen(document, 'keydown', (event) => {
            if (event.key === 'Enter') {
                const active = document.activeElement;
                if (active instanceof HTMLInputElement && active.matches(SELECTORS.nickname)) {
                    onPlayAction();
                }
            }
        });

        const urlTag = new URLSearchParams(location.search).get('tag')?.replace(/\/$/, '')?.trim() || null;
        if (urlTag) this.app.settingsStore.set('settings.tag', urlTag.slice(0, 3), true);
        const updateTagText = (value) => {
            const tagText = document.querySelector('.tagText');
            if (tagText) tagText.textContent = value ? `Tag: ${value}` : '';
        };

        let tagDebounceTimer = null;
        const setupTagInput = (input) => {
            if (!(input instanceof HTMLInputElement) || input._tagBound) return;
            input._tagBound = true;
            const currentTag = this.getTag() ?? '';
            if (input.value !== currentTag) input.value = currentTag;
            input.classList.toggle('blur', Boolean(this.app.settings.chat?.blurTag));
            updateTagText(currentTag);
            const onTagChange = (event) => {
                event.stopPropagation();
                if (tagDebounceTimer) clearTimeout(tagDebounceTimer);
                tagDebounceTimer = this.resources.timeout(() => {
                    const value = input.value.trim() ? input.value.trim().slice(0, 3) : null;
                    this.app.settingsStore.set('settings.tag', value, true);
                }, 150);
            };
            this.resources.listen(input, 'input', onTagChange);
            this.resources.listen(input, 'change', onTagChange);
        };

        let tagInput = this.ensureTagInput();
        if (tagInput instanceof HTMLInputElement) setupTagInput(tagInput);

        const observer = new MutationObserver(() => {
            const currentInput = this.ensureTagInput();
            if (currentInput instanceof HTMLInputElement && !currentInput._tagBound) {
                tagInput = currentInput;
                setupTagInput(tagInput);
            }
            const currentNickInput = document.querySelector(SELECTORS.nickname);
            if (currentNickInput instanceof HTMLInputElement && !currentNickInput._nickBound) {
                setupNicknameInput(currentNickInput);
            }
        });
        this.resources.observe(observer, document.body, { childList: true, subtree: true });

        this.resources.add(
            this.app.settingsStore.onChange((path) => {
                if (!path || path === 'settings.tag') {
                    const tag = this.getTag();
                    if (tagInput instanceof HTMLInputElement && tagInput.value !== (tag || '')) {
                        tagInput.value = tag || '';
                    }
                    this.app.backend.send('update-tag', tag);
                    updateTagText(tag);
                    const minimap = this.app.features.get('minimap');
                    if (minimap) minimap.clear();
                    this.lastScore = null;
                    this.sentPositionNull = false;
                    this.lastPositionKey = null;
                    this.lastStatusKey = null;
                    this.syncPublishTimers();
                    this.members.clear();
                    this.clearRowCache();
                    this.expanded = false;
                    if (this.shouldShowPanel()) {
                        this.ensurePanel();
                        this.publishMemberStatus();
                        this.publishScore();
                        this.requestRender();
                    } else {
                        this.closePanel();
                    }
                }
                if (!path || path === 'settings.showPartyPanel') {
                    if (this.shouldShowPanel()) {
                        this.ensurePanel();
                        this.requestRender();
                    } else {
                        this.closePanel();
                    }
                }
                if (
                    !path ||
                    path === 'settings.partyScale' ||
                    path === 'settings.partyMaxWidth' ||
                    path === 'settings.partyBgColor' ||
                    path === 'settings.partyTextColor' ||
                    path === 'settings.partyBorderColor' ||
                    path === 'settings.partyBorderRadius' ||
                    path === 'settings.partyBlur' ||
                    path === 'settings.partyCompact' ||
                    path === 'settings.partyShowHeader'
                ) {
                    this.updateStyles();
                }
                if (
                    !path ||
                    path === 'settings.partySort' ||
                    path === 'settings.partyHighlightSelf' ||
                    path === 'settings.partyShowSkins' ||
                    path === 'settings.partyShowScores' ||
                    path === 'settings.partyShowIndexes' ||
                    path === 'settings.partyShowHeader' ||
                    path === 'settings.partyShowHeaderTotals' ||
                    path === 'settings.partyShowPing' ||
                    path === 'settings.partyMaxMembers'
                ) {
                    this.clearRowCache();
                    if (this.shouldShowPanel()) {
                        this.requestRender();
                    }
                }
                if (!path || path === 'chat.blurTag') {
                    if (tagInput instanceof HTMLInputElement) {
                        tagInput.classList.toggle('blur', Boolean(this.app.settings.chat?.blurTag));
                    }
                }
            })
        );

        this.updateStyles();
    }

    isHeaderVisible() {
        const settings = this.app.settings.settings;
        return settings.partyShowHeader !== undefined ? settings.partyShowHeader !== false : settings.partyShowHeaderTotals !== false;
    }
    clearRowCache() {
        this.rowCache.forEach((row) => row.remove());
        this.rowCache.clear();
        const container = this.panel?.querySelector('#members_container');
        if (container) container.replaceChildren();
    }
    normalizeMember(member, selfSid, currentSelfNick) {
        const isPlaying = Boolean(member.isPlaying ?? member.isAlive);
        const id = String(member.id);
        const isSelf = id === selfSid;
        return {
            id,
            tagIndex: Number(member.tagIndex) || 0,
            nick: (isSelf && currentSelfNick) || (typeof member.nick === 'string' ? member.nick : 'Unnamed'),
            score: Number(member.score) || 0,
            skin: typeof member.skin === 'string' ? member.skin : null,
            color: typeof member.color === 'string' ? member.color : null,
            isAlive: isPlaying,
            isPlaying,
            ping: typeof member.ping === 'number' ? member.ping : null,
        };
    }
    updateStyles() {
        if (!this.panel) return;
        const settings = this.app.settings.settings;
        this.panel.style.boxShadow = 'none';
        this.panel.style.transform = `scale(${settings.partyScale ?? 1})`;
        this.panel.style.transformOrigin = 'top left';
        const maxWidth = clamp(Number(settings.partyMaxWidth) || 240, 120, 1000);
        this.panel.style.maxWidth = `${maxWidth}px`;
        this.panel.style.setProperty('--party-max-width', `${maxWidth}px`);
        this.panel.style.backgroundColor = settings.partyBgColor ?? 'rgba(0, 0, 0, 0.4)';
        this.panel.style.color = settings.partyTextColor ?? '#fafafa';
        const borderColor = settings.partyBorderColor;
        if (borderColor && borderColor !== 'transparent' && borderColor !== 'none') {
            this.panel.style.border = `1px solid ${borderColor}`;
        } else {
            this.panel.style.border = 'none';
        }
        this.panel.style.borderRadius = `${settings.partyBorderRadius ?? 6}px`;
        const blur = Number(settings.partyBlur) || 0;
        if (blur > 0) {
            this.panel.style.backdropFilter = `blur(${blur}px)`;
            this.panel.style.webkitBackdropFilter = `blur(${blur}px)`;
        } else {
            this.panel.style.backdropFilter = '';
            this.panel.style.webkitBackdropFilter = '';
        }
        this.panel.classList.toggle('is-compact', Boolean(settings.partyCompact));
        this.panel.style.setProperty('--party-bg-color', settings.partyBgColor ?? 'rgba(0, 0, 0, 0.4)');
        this.panel.style.setProperty('--party-text-color', settings.partyTextColor ?? '#fafafa');
        this.panel.style.setProperty('--party-border-color', settings.partyBorderColor ?? 'transparent');

        const header = this.panel.querySelector('header');
        if (header instanceof HTMLElement) {
            header.style.display = this.isHeaderVisible() ? 'flex' : 'none';
        }
    }
    closePanel() {
        this.rowCache.clear();
        this.drag = null;
        if (this.renderRaf) {
            cancelAnimationFrame(this.renderRaf);
            this.renderRaf = null;
        }
        document.body.style.userSelect = '';
        if (this.panel) {
            this.panel.remove();
            this.panel = null;
        }
        this.panelScope?.dispose();
        this.panelScope = null;
    }
    resetPartyState() {
        this.members.clear();
        this.app.features.get('minimap')?.clear();
        this.lastScore = null;
        this.lastPositionKey = null;
        this.sentPositionNull = false;
        this.lastStatusKey = null;
        this.requestRender();
    }
    publishIdentity() {
        const inputNick = document.querySelector(SELECTORS.nickname)?.value?.trim();
        if (inputNick) {
            this.updateLocalNickname(inputNick);
        } else {
            this.app.backend.send('update-nick', this.app.state.nickname);
        }
        const tag = this.getTag();
        if (tag) {
            this.app.backend.send('update-tag', tag);
        }
    }
    publishPosition() {
        if (!this.hasTag()) return;
        const position = this.isLocalPlaying() ? this.app.host.adapter?.snapshot().position : null;
        if (position) {
            const key = `${position.x}:${position.y}`;
            if (key === this.lastPositionKey) return;
            if (this.app.backend.send('position', position)) {
                this.lastPositionKey = key;
                this.sentPositionNull = false;
            }
        } else if (!this.sentPositionNull) {
            if (this.app.backend.send('position', { x: null, y: null })) {
                this.sentPositionNull = true;
                this.lastPositionKey = null;
            }
        }
    }
    publishScore() {
        if (!this.hasTag()) return;
        const rawScore = this.isLocalPlaying() ? this.app.host.adapter?.snapshot().score : 0;
        const score = Number.isFinite(rawScore) ? Math.max(0, Math.round(rawScore)) : 0;
        if (score === this.lastScore) return;
        if (this.app.backend.send('score', score)) this.lastScore = score;
    }
    publishMemberStatus() {
        if (!this.hasTag()) return;
        const latency = this.app.host.adapter?.snapshot().latency ?? this.app.state.backend.latency ?? null;
        const isPlaying = this.isLocalPlaying();
        if (isPlaying) {
            this.localColor = this.resolveLocalColor() || this.localColor;
            this.localSkin = this.resolveLocalSkin() || this.localSkin;
        }
        const color = this.localColor || this.resolveLocalColor();
        const skin = normalizePartySkin(this.localSkin || this.resolveLocalSkin());
        this.localSkin = skin;
        this.localColor = color;
        const ping = latency !== null ? Math.round(latency) : null;

        const key = `${skin || ''}|${color || ''}|${isPlaying}|${ping ?? ''}`;
        if (key === this.lastStatusKey) return;
        const sent = this.app.backend.send('party-member-update', {
            skin,
            color,
            isAlive: isPlaying,
            isPlaying,
            ping,
        });
        if (sent) this.lastStatusKey = key;
        this.requestRender();
    }
    ensurePanel() {
        if (!this.shouldShowPanel()) {
            this.closePanel();
            return null;
        }
        if (this.panel?.isConnected) return this.panel;
        this.panelScope?.dispose();
        const scope = (this.panelScope = this.resources.child('party-panel'));
        const panel = createElement('section', { className: 'party_panel' });
        const header = createElement('header', {
            className: 'flex centerY justify-sb drag-handle',
        });
        const currentTag = this.getTag();
        const title = createElement('strong', {
            attributes: { id: 'party_title' },
            text: currentTag ? this.message('Party {tag}', { tag: currentTag }) : this.message('Party'),
        });
        const memberCount = createElement('span', {
            attributes: { id: 'tag_member_len' },
            text: '0',
        });
        const score = createElement('span', {
            attributes: { id: 'tag_score' },
        });
        const members = createElement('div', {
            className: 'flex f-column g-2',
            attributes: { id: 'members_container' },
        });
        const memberIcon = createElement('span', {
            className: 'centerXY g-2',
        });
        memberIcon.innerHTML = icon('users', 16);
        memberIcon.append(memberCount);
        const scoreIcon = createElement('span', {
            className: 'centerXY g-2',
        });
        scoreIcon.innerHTML = icon('user', 16);
        scoreIcon.append(score);
        const totals = createElement('span', {
            className: 'centerXY g-2',
            attributes: { id: 'tag_totals' },
        });
        totals.append(memberIcon, scoreIcon);
        header.append(title, totals);
        header.style.display = this.isHeaderVisible() ? 'flex' : 'none';
        panel.append(header, members);
        panel.style.boxShadow = 'none';
        panel.style.left = `${this.app.settings.settings.partyPanel.x ?? 10}px`;
        panel.style.top = `${this.app.settings.settings.partyPanel.y ?? 85}px`;
        document.body.append(panel);
        this.panel = panel;
        this.updateStyles();
        scope.listen(members, 'click', (event) => {
            if (!(event.target instanceof Element) || !event.target.closest('.party-expand-btn')) return;
            this.expanded = !this.expanded;
            this.requestRender();
        });
        scope.listen(panel, 'pointerdown', (event) => {
            if (this.drag) return;
            if (event.target instanceof Element && event.target.closest('button, input, a, select')) return;
            this.drag = {
                pointerId: event.pointerId,
                offsetX: event.clientX - panel.offsetLeft,
                offsetY: event.clientY - panel.offsetTop,
            };
            panel.setPointerCapture?.(event.pointerId);
            document.body.style.userSelect = 'none';
        });
        scope.listen(window, 'pointermove', (event) => {
            if (!this.drag || event.pointerId !== this.drag.pointerId) return;
            const x = clamp(event.clientX - this.drag.offsetX, 0, Math.max(0, innerWidth - panel.offsetWidth));
            const y = clamp(event.clientY - this.drag.offsetY, 0, Math.max(0, innerHeight - panel.offsetHeight));
            panel.style.left = `${x}px`;
            panel.style.top = `${y}px`;
            this.drag.x = x;
            this.drag.y = y;
        });
        scope.listen(window, 'pointerup', (event) => {
            if (!this.drag || event.pointerId !== this.drag.pointerId) return;
            const { x, y } = this.drag;
            this.drag = null;
            document.body.style.userSelect = '';
            if (Number.isFinite(x) && Number.isFinite(y)) {
                this.app.settingsStore.set('settings.partyPanel.x', x);
                this.app.settingsStore.set('settings.partyPanel.y', y);
            }
        });
        scope.add(() => panel.remove());
        return panel;
    }
    renderMembers(input) {
        if (!Array.isArray(input)) return;
        const incomingIds = new Set(input.filter((m) => isObject(m) && m.id !== undefined).map((m) => String(m.id)));
        for (const id of this.members.keys()) {
            if (!incomingIds.has(id)) this.app.features.get('minimap')?.updatePlayer({ sid: id, x: null, y: null });
        }
        this.members.clear();
        const rawSid = this.app.state.backend.sid;
        const selfSid = rawSid != null ? String(rawSid) : null;
        const currentSelfNick =
            (typeof this.app.state.nickname === 'string' && this.app.state.nickname.trim()) ||
            document.querySelector(SELECTORS.nickname)?.value?.trim() ||
            null;
        const minimap = this.app.features.get('minimap');
        for (const member of input) {
            if (!isObject(member) || member.id === undefined) continue;
            const normalized = this.normalizeMember(member, selfSid, currentSelfNick);
            this.members.set(normalized.id, normalized);
            if (minimap && selfSid && normalized.id !== selfSid) {
                if (isObject(member.position)) {
                    if (
                        typeof member.position.x === 'number' &&
                        typeof member.position.y === 'number' &&
                        Number.isFinite(member.position.x) &&
                        Number.isFinite(member.position.y)
                    ) {
                        minimap.updatePlayer({
                            sid: normalized.id,
                            nick: normalized.nick,
                            x: member.position.x,
                            y: member.position.y,
                            updatedAt: member.position.updatedAt ?? null,
                        });
                    } else {
                        minimap.updatePlayer({ sid: normalized.id, x: null, y: null });
                    }
                } else if (member.position === null) {
                    minimap.updatePlayer({ sid: normalized.id, x: null, y: null });
                }
            }
        }
        if (this.shouldShowPanel()) {
            this.requestRender();
        } else {
            this.closePanel();
        }
    }
    join(member) {
        if (!isObject(member) || member.id === undefined) return;
        const id = String(member.id);
        if (this.members.has(id)) return;
        const selfSid = String(this.app.state.backend.sid);
        const currentSelfNick =
            id === selfSid
                ? (typeof this.app.state.nickname === 'string' && this.app.state.nickname.trim()) ||
                  document.querySelector(SELECTORS.nickname)?.value?.trim() ||
                  null
                : null;
        this.members.set(id, this.normalizeMember(member, selfSid, currentSelfNick));
        if (this.shouldShowPanel()) {
            this.requestRender();
        }
    }
    leave(id) {
        if (id === undefined) return;
        this.app.features.get('minimap')?.updatePlayer({ sid: id, x: null, y: null });
        if (!this.members.delete(String(id))) return;
        if (this.shouldShowPanel()) {
            this.requestRender();
        }
    }
    updateScore(update) {
        if (!isObject(update) || update.id === undefined) return;
        const member = this.members.get(String(update.id));
        if (!member) return;
        member.score = Number(update.score) || 0;
        if (this.shouldShowPanel()) {
            this.requestRender();
        }
    }
    updateMemberStatus(data) {
        if (!isObject(data) || data.id === undefined) return;
        const member = this.members.get(String(data.id));
        if (!member) return;
        const selfSid = String(this.app.state.backend.sid);
        const isSelf = String(data.id) === selfSid;
        if (data.nick !== undefined) {
            if (isSelf && this.app.state.nickname) {
                member.nick = this.app.state.nickname;
            } else {
                member.nick = typeof data.nick === 'string' ? data.nick : member.nick;
            }
        }
        if (data.skin !== undefined) member.skin = data.skin;
        if (data.color !== undefined) member.color = data.color;
        if (data.isPlaying !== undefined || data.isAlive !== undefined) {
            const isPlaying = Boolean(data.isPlaying ?? data.isAlive);
            member.isPlaying = isPlaying;
            member.isAlive = isPlaying;
        }
        if (data.ping !== undefined) member.ping = data.ping;
        if (this.shouldShowPanel()) {
            this.requestRender();
        }
    }
    getCombinedMembers() {
        const rawMembers = [...this.members.values()];
        const selfSid = String(this.app.state.backend.sid);
        const currentSelfNick =
            (typeof this.app.state.nickname === 'string' && this.app.state.nickname.trim()) ||
            (typeof this.members.get(selfSid)?.nick === 'string' && this.members.get(selfSid).nick.trim()) ||
            document.querySelector(SELECTORS.nickname)?.value?.trim() ||
            '';

        // Group members by nick to combine multiple tabs into one member
        const groups = new Map();
        for (const m of rawMembers) {
            if (m.id === selfSid && currentSelfNick) {
                m.nick = currentSelfNick;
            }
            const key = m.nick || 'Unnamed';
            if (!groups.has(key)) {
                groups.set(key, []);
            }
            groups.get(key).push(m);
        }

        const combined = [];
        for (const [nick, list] of groups.entries()) {
            if (list.length === 1) {
                const single = { ...list[0] };
                if (single.id === selfSid) {
                    single.isSelf = true;
                    if (currentSelfNick) single.nick = currentSelfNick;
                    single.skin = this.localSkin || this.resolveLocalSkin() || single.skin || null;
                    single.color = this.localColor || this.resolveLocalColor() || single.color || null;
                    single.isPlaying = this.isLocalPlaying();
                    single.isAlive = single.isPlaying;
                } else {
                    single.isPlaying = Boolean(single.isPlaying ?? single.isAlive);
                    single.isAlive = single.isPlaying;
                }
                combined.push(single);
                continue;
            }

            // Multiple tabs for the same player: combine them into one member
            const hasSelf = list.some((m) => m.id === selfSid);
            const totalScore = list.reduce((sum, m) => sum + (m.score || 0), 0);
            const minTagIndex = Math.min(...list.map((m) => m.tagIndex || 9999));
            const isAnyPlaying = hasSelf
                ? this.isLocalPlaying() || list.some((m) => m.id !== selfSid && Boolean(m.isPlaying ?? m.isAlive))
                : list.some((m) => Boolean(m.isPlaying ?? m.isAlive));

            // Select best representative member (playing tab with score, or playing tab, or first)
            const rep =
                list.find((m) => Boolean(m.isPlaying ?? m.isAlive) && m.score > 0) ||
                list.find((m) => Boolean(m.isPlaying ?? m.isAlive)) ||
                list[0];
            const skin =
                (hasSelf && (this.localSkin || this.resolveLocalSkin())) || list.find((m) => Boolean(m.skin))?.skin || rep.skin || null;
            const color =
                (hasSelf && (this.localColor || this.resolveLocalColor())) ||
                list.find((m) => Boolean(m.color))?.color ||
                rep.color ||
                null;

            // Ping: average or lowest non-null ping
            const pings = list.map((m) => m.ping).filter((p) => typeof p === 'number' && Number.isFinite(p));
            const ping = pings.length > 0 ? Math.round(pings.reduce((a, b) => a + b, 0) / pings.length) : rep.ping;

            combined.push({
                id: rep.id,
                tagIndex: minTagIndex,
                nick: (hasSelf && currentSelfNick) || nick,
                score: totalScore,
                skin,
                color,
                isAlive: isAnyPlaying,
                isPlaying: isAnyPlaying,
                ping,
                isSelf: hasSelf,
            });
        }
        return combined;
    }
    renderStatusIcon(wrap, member) {
        const isPlaying = Boolean(member.isPlaying);
        const skinUrl = isPlaying ? this.getSkinUrl(member.skin) : null;
        const color = member.color || '#3b82f6';
        const statusKey = `${isPlaying}|${skinUrl || ''}|${color}`;

        if (wrap._statusKey === statusKey && wrap.firstElementChild) {
            return;
        }
        wrap._statusKey = statusKey;
        wrap.replaceChildren();

        if (!isPlaying) {
            const deadIcon = createElement('span', {
                className: 'party-avatar party-avatar-dead centerXY',
                attributes: { title: this.message('Dead / Menu') },
            });
            deadIcon.innerHTML = icon('skull', 12);
            wrap.append(deadIcon);
            return;
        }

        if (skinUrl) {
            if (this.skinCache.get(skinUrl) === 'failed') {
                wrap.append(this.createColorAvatar(color));
                return;
            }
            const img = createElement('img', {
                className: 'party-avatar party-avatar-skin',
                attributes: {
                    src: skinUrl,
                    alt: member.nick || this.message('Avatar'),
                    title: member.nick || this.message('Avatar'),
                    crossorigin: 'anonymous',
                },
            });
            img.addEventListener(
                'error',
                () => {
                    this.skinCache.set(skinUrl, 'failed');
                    img.replaceWith(this.createColorAvatar(color));
                },
                { once: true }
            );
            img.addEventListener(
                'load',
                () => {
                    this.skinCache.set(skinUrl, 'loaded');
                },
                { once: true }
            );
            wrap.append(img);
        } else {
            wrap.append(this.createColorAvatar(color));
        }
    }
    render() {
        if (!this.shouldShowPanel()) {
            this.closePanel();
            return;
        }
        const panel = this.ensurePanel();
        if (!panel) return;
        const container = panel.querySelector('#members_container');
        const count = panel.querySelector('#tag_member_len');
        const total = panel.querySelector('#tag_score');
        const totals = panel.querySelector('#tag_totals');
        const title = panel.querySelector('#party_title');
        if (!container || !count || !total) return;

        const currentTag = this.getTag();
        if (title) {
            title.textContent = currentTag ? this.message('Party {tag}', { tag: currentTag }) : this.message('Party');
        }

        const settings = this.app.settings.settings;
        const header = panel.querySelector('header');
        if (header instanceof HTMLElement) {
            header.style.display = this.isHeaderVisible() ? 'flex' : 'none';
        }
        if (totals instanceof HTMLElement) {
            totals.style.display = 'flex';
        }

        const combinedList = this.getCombinedMembers();
        const sortMode = settings.partySort || 'index';
        const sorted = combinedList.sort((a, b) => {
            if (sortMode === 'score') {
                return (b.score || 0) - (a.score || 0) || a.tagIndex - b.tagIndex;
            }
            if (sortMode === 'alpha') {
                return a.nick.localeCompare(b.nick, undefined, { sensitivity: 'base' });
            }
            return a.tagIndex - b.tagIndex;
        });

        const maxMembers = Math.max(3, Number(settings.partyMaxMembers) || 10);
        const shouldLimit = sorted.length > maxMembers;
        const visibleMembers = shouldLimit && !this.expanded ? sorted.slice(0, maxMembers) : sorted;

        const activeKeys = new Set();
        let previousRow = null;

        for (const member of visibleMembers) {
            const isSelf = Boolean(member.isSelf || member.id === String(this.app.state.backend.sid));
            const key = isSelf ? '__self__' : member.nick || member.id;
            activeKeys.add(key);

            const isPlaying = Boolean(member.isPlaying);

            let row = this.rowCache.get(key);
            if (!row) {
                row = createElement('div', { className: 'flex centerY g-2 tag-member-row' });
                row.style.setProperty('border', 'none', 'important');
                row.style.setProperty('border-left', 'none', 'important');

                const indexBadge = createElement('span', { className: 'tag-member-index' });
                const iconWrap = createElement('span', { className: 'party-status-wrap' });
                const nickEl = createElement('span', {
                    className: 'tag-member-nick',
                });
                const wifiWrap = createElement('span', { className: 'party-wifi-wrap centerY' });
                const scoreEl = createElement('span', { className: 'tag-member-score' });

                row.append(indexBadge, iconWrap, nickEl, wifiWrap, scoreEl);
                row._indexBadge = indexBadge;
                row._iconWrap = iconWrap;
                row._nickEl = nickEl;
                row._wifiWrap = wifiWrap;
                row._scoreEl = scoreEl;

                this.rowCache.set(key, row);
            }

            // Update classes
            row.classList.toggle('is-self', Boolean(isSelf && settings.partyHighlightSelf !== false));
            row.classList.toggle('is-dead', !isPlaying);

            // Update tag index
            if (settings.partyShowIndexes !== false) {
                row._indexBadge.style.display = '';
                row._indexBadge.textContent = String(member.tagIndex);
            } else {
                row._indexBadge.style.display = 'none';
            }

            // Update skin / avatar / color / skull
            if (settings.partyShowSkins !== false) {
                row._iconWrap.style.display = '';
                this.renderStatusIcon(row._iconWrap, member);
            } else {
                row._iconWrap.style.display = 'none';
            }

            // Update nickname
            if (row._nickEl.textContent !== member.nick) {
                row._nickEl.textContent = member.nick;
                row._nickEl.title = member.nick;
            }

            // Update Wifi indicator
            if (settings.partyShowPing) {
                row._wifiWrap.style.display = '';
                const currentPing = isSelf ? (this.app.host.adapter?.snapshot().latency ?? this.app.state.backend.latency) : member.ping;
                const wifiHtml = renderWifiIcon(currentPing);
                if (row._wifiWrap._html !== wifiHtml) {
                    row._wifiWrap.innerHTML = wifiHtml;
                    row._wifiWrap._html = wifiHtml;
                }
            } else {
                row._wifiWrap.style.display = 'none';
            }

            // Update score
            if (settings.partyShowScores !== false) {
                row._scoreEl.style.display = '';
                const scoreText = member.score > 0 ? formatScore(member.score) : '';
                if (row._scoreEl.textContent !== scoreText) {
                    row._scoreEl.textContent = scoreText;
                }
            } else {
                row._scoreEl.style.display = 'none';
            }

            // Position row in DOM in sorted order
            if (previousRow) {
                if (previousRow.nextSibling !== row) {
                    container.insertBefore(row, previousRow.nextSibling);
                }
            } else {
                if (container.firstElementChild !== row) {
                    container.insertBefore(row, container.firstElementChild);
                }
            }
            previousRow = row;
        }

        // Remove cached rows that are no longer visible
        for (const [key, cachedRow] of this.rowCache.entries()) {
            if (!activeKeys.has(key)) {
                cachedRow.remove();
                this.rowCache.delete(key);
            }
        }

        // Clean up any untracked or orphaned rows that might linger in the container
        const currentActiveRows = new Set(this.rowCache.values());
        for (const child of [...container.children]) {
            if (child.classList.contains('tag-member-row') && !currentActiveRows.has(child)) {
                child.remove();
            }
        }

        // Expand / collapse button
        let expandBtn = container.querySelector('.party-expand-btn');
        if (shouldLimit) {
            const btnText = this.expanded
                ? this.message('Show less')
                : this.message('+{count} more', { count: sorted.length - maxMembers });
            if (!expandBtn) {
                expandBtn = createElement('button', {
                    type: 'button',
                    className: 'party-expand-btn',
                    text: btnText,
                });
                container.append(expandBtn);
            } else {
                expandBtn.textContent = btnText;
                container.append(expandBtn); // ensure it's at the bottom
            }
        } else if (expandBtn) {
            expandBtn.remove();
        }

        count.textContent = String(sorted.length);
        total.textContent = formatScore(sorted.reduce((sum, member) => sum + (member.score || 0), 0));
    }
    formatScore(score) {
        return formatScore(score);
    }
    destroy() {
        document.body.style.userSelect = '';
        if (this.renderRaf) {
            cancelAnimationFrame(this.renderRaf);
            this.renderRaf = null;
        }
        this.rowCache.clear();
        this.skinCache.clear();
        this.panel = null;
        this.members.clear();
        super.destroy();
    }
}
class MinimapController extends FeatureController {
    constructor(app, name) {
        super(app, name);
        this.players = new Map();
        this.canvas = null;
        this.framePending = false;
    }
    async mount() {
        const container = createElement('div', {
            className: 'minimapContainer',
        });
        const canvas = createElement('canvas', { className: 'minimap' });
        container.append(canvas);
        document.body.append(container);
        this.canvas = canvas;
        this.resources.add(() => container.remove());
        this.resources.listen(window, 'resize', () => this.resize());
        this.resources.add(this.app.backend.on('minimap-data', (data) => this.updatePlayer(data)));
        const bindHost = (adapter) => {
            this.resources.child('host-events').dispose();
            const events = this.resources.child('host-events');
            events.add(adapter.on('border', () => this.scheduleDraw()));
            events.add(adapter.on('play-state', () => this.scheduleDraw()));
        };
        this.resources.add(this.app.host.on('change', bindHost));
        if (this.app.host.adapter) bindHost(this.app.host.adapter);
        this.resize();
    }
    clear() {
        this.players.clear();
        this.scheduleDraw();
    }
    resize() {
        if (!this.canvas) return;
        const scale = Math.max(innerWidth / 1920, innerHeight / 1080);
        const cssSize = Math.max(120, 200 * scale);
        const ratio = devicePixelRatio || 1;
        this.canvas.style.width = `${cssSize}px`;
        this.canvas.style.height = `${cssSize}px`;
        this.canvas.width = Math.round(cssSize * ratio);
        this.canvas.height = Math.round(cssSize * ratio);
        this.scheduleDraw();
    }
    updatePlayer(data) {
        if (!isObject(data) || data.sid === undefined) return;
        const id = String(data.sid);
        if (
            typeof data.x !== 'number' ||
            typeof data.y !== 'number' ||
            !Number.isFinite(data.x) ||
            !Number.isFinite(data.y)
        ) {
            this.players.delete(id);
        } else {
            this.players.set(id, {
                x: data.x,
                y: data.y,
                nick: typeof data.nick === 'string' ? data.nick : 'Unnamed',
                updatedAt: typeof data.updatedAt === 'number' && Number.isFinite(data.updatedAt) ? data.updatedAt : null,
                receivedAt: Date.now(),
            });
        }
        this.scheduleDraw();
    }
    scheduleDraw() {
        if (this.framePending) return;
        this.framePending = true;
        requestAnimationFrame(() => {
            this.framePending = false;
            this.draw();
        });
    }
    draw() {
        const canvas = this.canvas;
        const border = this.app.host.adapter?.snapshot().border;
        if (!canvas || !border) return;
        const context = canvas.getContext('2d');
        if (!context) return;
        context.clearRect(0, 0, canvas.width, canvas.height);
        if (!isMenuClosed() || isDeadScreenVisible() || this.app.state.hudVisible === false) return;
        const width = border.right - border.left;
        const height = border.bottom - border.top;
        if (width <= 0 || height <= 0) return;
        const ratio = devicePixelRatio || 1;
        context.font = `${9 * ratio}px ${this.app.settings.game.font || 'Ubuntu'}`;
        context.textAlign = 'center';
        for (const [id, player] of this.players) {
            if (id === String(this.app.state.backend.sid)) continue;
            const x = ((player.x - border.left) / width) * canvas.width;
            const y = ((player.y - border.top) / height) * canvas.height;
            context.fillStyle = '#3283bd';
            context.beginPath();
            context.arc(x, y, 3 * ratio, 0, Math.PI * 2);
            context.fill();
            context.fillStyle = '#fff';
            const yOffset = y <= 16 * ratio ? 5 * ratio : -10 * ratio;
            context.fillText(player.nick, x, y + yOffset);
        }
    }
    destroy() {
        this.players.clear();
        this.canvas = null;
        super.destroy();
    }
}
class MacroController extends FeatureController {
    constructor(app, name) {
        super(app, name);
        this.rapidFeedTimer = null;
        this.rapidFeedKey = null;
        this.pointerFeeding = false;
        this.pointerFeedButton = null;
        this.pointerFeedTimer = null;
        this.pointerPosition = { x: 0, y: 0 };
        this.lock = null;
        this.lockPosition = null;
        this.lockOverlay = null;
        this.verticalMoveGeneration = 0;
        this.lastRespawnAt = performance.now();
        this.lastPlayData = null;
        this.respawnNearTagState = null;
        this.nativeOverlayDeferredTimer = null;
        this.statusEl = null;
        this.statusHideTimer = null;
    }
    async mount() {
        const documentRoot = document;
        this.syncHostKeybindings();
        this.resources.interval(() => this.syncHostKeybindings(), 250);
        this.resources.listen(documentRoot, 'sigmod:settingchange', () => this.syncHostKeybindings());
        this.resources.add(
            this.app.settingsStore.onChange((path) => {
                this.syncHostKeybindings();
                if (
                    (!path || path === 'settings.tag') &&
                    this.respawnNearTagState?.mode === 'tag' &&
                    !this.app.features.get('party')?.hasTag()
                ) {
                    this.stopRespawnNearTag(this.message('Tag removed.'), 'warn');
                }
            })
        );
        this.resources.add(
            this.app.backend.on('close', () => {
                if (this.respawnNearTagState?.mode === 'tag') {
                    this.stopRespawnNearTag(this.message('Disconnected from party server.'), 'warn');
                }
            })
        );
        this.resources.listen(documentRoot, 'keydown', (event) => this.handleKeyDown(event));
        this.resources.listen(documentRoot, 'keyup', (event) => this.handleKeyUp(event));
        this.resources.listen(
            documentRoot,
            'pointermove',
            (event) => {
                this.pointerPosition.x = event.clientX;
                this.pointerPosition.y = event.clientY;
            },
            { passive: true }
        );
        // Capture gameplay input before host canvas listeners can stop bubbling.
        this.resources.listen(documentRoot, 'mousedown', (event) => this.handleMouseDown(event), true);
        this.resources.listen(documentRoot, 'mouseup', (event) => this.handleMouseUp(event), true);
        this.resources.listen(documentRoot, 'pointercancel', () => this.stopPointerFeed());
        this.resources.listen(window, 'blur', () => this.stopFeeding());
        this.resources.listen(documentRoot, 'visibilitychange', () => {
            if (document.hidden) this.stopFeeding();
        });
        this.resources.listen(documentRoot, 'focusin', () => {
            if (isTyping()) this.stopFeeding();
        });
        this.resources.listen(documentRoot, 'auxclick', (event) => {
            if (this.isGamePointerEvent(event) && this.mouseBinding(event.button)) event.preventDefault();
        });
        this.resources.listen(documentRoot, 'contextmenu', (event) => {
            if (this.isGamePointerEvent(event)) event.preventDefault();
        });
        this.resources.interval(() => {
            if (this.app.settings.settings.autoRespawn) this.checkAutoRespawn();
        }, TIMING.autoRespawn);
        this.resources.add(
            this.app.host.on('change', (adapter) => {
                this.stopFeeding();
                this.syncHostKeybindings();
                this.bindHost(adapter);
                if (!this.lockPosition) return;
                adapter.setMovementOverride({ ...this.lockPosition, lock: this.lock });
            })
        );
        if (this.app.host.adapter) this.bindHost(this.app.host.adapter);
        if (this.app.inputOwnership) {
            this.resources.add(this.app.inputOwnership.on('change', () => this.cleanupRuntimeState()));
        }
        this.ensureHudStyles();
        this.resources.add(() => this.cleanupRuntimeState());
    }
    bindHost(adapter) {
        this.resources.children.get('host-macro')?.dispose();
        if (this.respawnNearTagState) {
            this.stopRespawnNearTag(this.message('Host adapter changed.'), 'warn');
        }
        if (!adapter) return;
        const events = this.resources.child('host-macro');
        events.add(
            adapter.on('play-sent', (data) => {
                if (isObject(data) && data.state !== 2) {
                    this.lastPlayData = clone(data);
                }
            })
        );
        events.add(
            adapter.on('close', () => {
                this.lastPlayData = null;
            })
        );
    }
    /** @returns {HostAdapter|null} */
    get adapter() {
        return this.app.host.adapter;
    }
    syncSigFixHeldFeed() {
        if (this.adapter?.kind !== 'sigfix' || this.app.inputOwnership?.owns('keys', 'rapidFeed')) return;
        const settings = this.adapter.api?.sigmod?.settings ?? window.sigfix?.sigmod?.settings;
        if (settings && settings.rapidFeedKey !== 'w') settings.rapidFeedKey = 'w';
    }
    syncHostKeybindings() {
        const keys = this.app.settingsStore.get('macros.keys');
        syncSigFixKeybindings(keys);
        this.syncSigFixHeldFeed();
    }
    /** @returns {Point|null} */
    getPlayerPosition() {
        const position = this.adapter?.snapshot().position ?? this.app.state.player.position;
        if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y)) return null;
        return { x: position.x, y: position.y };
    }
    /** @param {HostAction} action */
    sendAction(action) {
        return this.adapter?.sendAction(action) ?? false;
    }
    /** @param {number} count */
    split(count = 1) {
        const rawCount = unwrapSettingScalar(count);
        const total = Math.max(0, Math.trunc(Number(rawCount) || 0));
        if (total <= 0) return;
        this.app.state.lastSplitAt = Date.now();
        for (let index = 0; index < total; index += 1) this.sendAction('split');
    }
    /** @param {number} count */
    trickSplit(count) {
        const rawCount = unwrapSettingScalar(count);
        let remaining = Math.max(0, Math.trunc(Number(rawCount) || 0));
        const run = () => {
            if (remaining <= 0 || this.resources.disposed) return;
            remaining -= 1;
            this.split(1);
            if (remaining > 0) this.resources.timeout(run, 45);
        };
        run();
    }
    startRapidFeed(key) {
        if (this.rapidFeedTimer !== null) return;
        const unwrappedKey = unwrapSettingScalar(key);
        this.rapidFeedKey = typeof unwrappedKey === 'string' ? unwrappedKey.toLowerCase() : unwrappedKey;
        const rawDelay = unwrapSettingScalar(this.app.settings?.macros?.feedSpeed);
        const delay = Math.max(0, Number(rawDelay) || 40);
        this.rapidFeedTimer = window.setInterval(() => {
            if (!this.canFeed()) return this.stopRapidFeed();
            this.sendAction('eject');
        }, delay);
    }
    stopRapidFeed() {
        if (this.rapidFeedTimer === null) return;
        clearInterval(this.rapidFeedTimer);
        this.rapidFeedTimer = null;
        this.rapidFeedKey = null;
    }
    stopPointerFeed() {
        if (this.pointerFeedTimer !== null) clearInterval(this.pointerFeedTimer);
        this.pointerFeedTimer = null;
        this.pointerFeeding = false;
        this.pointerFeedButton = null;
    }
    startPointerFeed(button) {
        this.stopPointerFeed();
        this.pointerFeeding = true;
        this.pointerFeedButton = button;
        this.pointerFeedTimer = window.setInterval(() => {
            if (!this.canFeed()) return this.stopPointerFeed();
            this.sendAction('eject');
        }, TIMING.mouseFeed);
    }
    canFeed() {
        return !document.hidden && !isTyping() && !isDeadScreenVisible() && isMenuClosed();
    }
    stopFeeding() {
        this.stopRapidFeed();
        this.stopPointerFeed();
    }
    /** @param {KeyboardEvent} event */
    handleKeyDown(event) {
        if (isTyping()) {
            this.stopFeeding();
            event.stopPropagation();
            return;
        }
        if (this.app.inputOwnership?.ownsKeyEvent(event)) return;
        const key = String(event.key).toLowerCase();
        const keys = this.app.settings?.macros?.keys;
        if (!keys) return;
        if (key === 'p') event.stopPropagation();
        if (key === 'tab' && !window.screenTop && !window.screenY) event.preventDefault();
        const rapidFeedBinding = unwrapSettingScalar(this.app.settingsStore.get('macros.keys.rapidFeed'));
        const activeRapidKey = this.adapter?.kind === 'sigfix' ? rapidFeedBinding : unwrapSettingScalar(keys.rapidFeed);
        if (this.adapter?.kind === 'sigfix' && key === 'w') {
            this.syncSigFixHeldFeed();
            return;
        } else if (this.matches(event, activeRapidKey)) {
            event.stopPropagation();
            if (event.key === 'Dead') event.preventDefault();
            this.startRapidFeed(activeRapidKey);
            return;
        }
        if (key === ' ') this.app.state.lastSplitAt = Date.now();
        if (
            this.lock === 'vertical' &&
            (key === ' ' ||
                this.matches(event, keys.splits?.double) ||
                this.matches(event, keys.splits?.triple) ||
                this.matches(event, keys.splits?.quad))
        ) {
            this.nudgeVertical();
        }
        const runBinding = (binding, action, allowed = true) => {
            if (!allowed || !this.matches(event, binding)) return false;
            if (event.key === 'Dead') event.preventDefault();
            action();
            return true;
        };
        runBinding(keys.toggle?.menu, () => this.toggleMenu());
        if (
            !runBinding(keys.splits?.double, () => this.split(2)) &&
            !runBinding(keys.splits?.triple, () => this.split(3)) &&
            !runBinding(keys.splits?.quad, () => this.split(4)) &&
            !runBinding(keys.splits?.doubleTrick, () => this.trickSplit(2))
        ) {
            runBinding(keys.splits?.selfTrick, () => this.trickSplit(4));
        }
        const menuClosed = isMenuClosed();
        runBinding(keys.line?.horizontal, () => this.toggleLock('horizontal'), menuClosed);
        runBinding(keys.line?.vertical, () => this.toggleLock('vertical'), menuClosed);
        runBinding(keys.line?.fixed, () => this.toggleLock('fixed'), menuClosed);
        runBinding(keys.location, () => this.sendLocation());
        runBinding(keys.toggle?.chat, () => this.toggleChat());
        runBinding(keys.toggle?.names, () => this.toggleSetting('showNames'));
        runBinding(keys.toggle?.skins, () => this.toggleSetting('showSkins'));
        runBinding(keys.toggle?.autoRespawn, () => this.toggleSetting('autoRespawn'));
        runBinding(keys.toggle?.party, () => {
            const show = !unwrapSettingScalar(this.app.settingsStore.get('settings.showPartyPanel'));
            this.app.settingsStore.set('settings.showPartyPanel', show);
        });
        runBinding(keys.toggle?.hud, () => this.toggleHud());
        const respawnFired = runBinding(keys.respawn, () => {
            if (this.respawnNearTagState) {
                this.stopRespawnNearTag(this.message('Cancelled (manual respawn).'), 'info');
            }
            this.fastRespawn();
        });
        runBinding(
            keys.respawnNearTag,
            () => this.toggleRespawnNearTag(),
            !respawnFired && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey
        );
    }
    /** @param {KeyboardEvent} event */
    handleKeyUp(event) {
        if (this.matches(event, this.rapidFeedKey)) {
            this.stopRapidFeed();
        }
    }
    /** @param {MouseEvent} event */
    handleMouseDown(event) {
        this.pointerPosition.x = event.clientX;
        this.pointerPosition.y = event.clientY;

        const smartPing = this.app.features.get('smartPing');
        if (smartPing && smartPing.wheelOpen) {
            // If wheel is open, let SmartPingController handle the click to cancel it
            return;
        }

        if (!this.isGamePointerEvent(event) || isTyping()) return;
        document.dispatchEvent(
            new CustomEvent('sigmod:mousebuttondetected', {
                detail: { button: event.button },
            })
        );
        if (this.app.inputOwnership?.owns('mouseButtons', event.button)) return;
        const action = this.mouseBinding(event.button);
        if (!action) return;
        if (event.button !== 0) event.preventDefault();
        const mouseActions = {
            fastfeed: () => this.startPointerFeed(event.button),
            split: () => this.split(1),
            split2: () => this.split(2),
            split3: () => this.split(3),
            split4: () => this.split(4),
            freeze: () => this.toggleLock('horizontal'),
            dTrick: () => this.trickSplit(2),
            sTrick: () => this.trickSplit(4),
        };
        mouseActions[action]?.();
    }
    /** @param {MouseEvent} event */
    handleMouseUp(event) {
        const smartPing = this.app.features.get('smartPing');
        if (smartPing && smartPing.wheelOpen) return;

        if (event.button !== 0 && this.isGamePointerEvent(event) && this.mouseBinding(event.button)) event.preventDefault();
        if (event.button === this.pointerFeedButton) this.stopPointerFeed();
    }
    mouseBinding(button) {
        const targetButton = Number(button);
        const bindings = this.app.settings?.macros?.mouse?.bindings;
        if (!Array.isArray(bindings)) return null;
        const match = bindings.find((binding) => Number(binding?.button) === targetButton);
        const action = unwrapSettingScalar(match?.action);
        return typeof action === 'string' ? action : null;
    }
    /** @param {Event} event */
    isGamePointerEvent(event) {
        const target = event.target;
        if (!(target instanceof Element)) return false;
        if (target.id === 'sf-canvas' || target.id === 'canvas' || target === this.app.dom?.canvas) return true;
        const canvas =
            this.app.host.adapter?.kind === 'sigfix'
                ? document.querySelector('#sf-canvas')
                : (this.app.dom?.canvas ?? document.querySelector(SELECTORS.canvas));
        if (canvas instanceof HTMLCanvasElement && target === canvas) return true;
        return this.lockOverlay instanceof HTMLElement && target === this.lockOverlay;
    }
    /** @param {KeyboardEvent} event @param {unknown} binding */
    matches(event, binding) {
        return keybindMatchesEvent(event, unwrapSettingScalar(binding));
    }
    /** @param {'horizontal'|'vertical'|'fixed'} kind */
    toggleLock(kind) {
        if (this.lock === kind) {
            this.releaseLock();
            return;
        }
        if (this.lock !== null) return;
        const position = this.getPlayerPosition();
        if (!position) return;
        this.adapter?.sendMove(position.x, position.y);
        this.lock = kind;
        this.lockPosition = position;
        this.adapter?.setMovementOverride({ ...position, lock: kind });
        this.showLockOverlay(kind);
        const rawInstantSplit = unwrapSettingScalar(this.app.settings?.macros?.keys?.line?.instantSplit);
        const instantSplit = clamp(Math.trunc(Number(rawInstantSplit) || 0), 0, 4);
        if (instantSplit > 0) {
            this.resources.timeout(() => {
                if (this.lock === kind) this.split(instantSplit);
            }, 300);
        }
    }
    releaseLock() {
        this.verticalMoveGeneration += 1;
        this.adapter?.setMovementOverride(null);
        this.lock = null;
        this.lockPosition = null;
        this.lockOverlay?.remove();
        this.lockOverlay = null;
    }
    /** @param {'horizontal'|'vertical'|'fixed'} kind */
    showLockOverlay(kind) {
        this.lockOverlay?.remove();
        const labels = {
            horizontal: 'Movement Stopped',
            vertical: 'Vertical locked',
            fixed: 'Mouse locked',
        };
        const overlay = createElement('div', {
            className: 'sigmod-movement-lock',
        });
        const text = this.app.i18n?.message ? this.app.i18n.message(labels[kind]) : labels[kind];
        const label = createElement('span', {
            className: 'sigmod-movement-lock-label',
            text,
        });
        overlay.append(label);
        (this.app.dom?.page ?? document.body).append(overlay);
        this.lockOverlay = overlay;
    }
    nudgeVertical() {
        if (this.lock !== 'vertical' || !this.lockPosition) return;
        const generation = ++this.verticalMoveGeneration;
        const { x, y } = this.lockPosition;
        this.adapter?.setMovementOverride(null);
        this.adapter?.sendMove(x, y - 100);
        this.adapter?.setMovementOverride({ ...this.lockPosition, lock: 'vertical' });
        this.resources.timeout(() => {
            if (generation !== this.verticalMoveGeneration || this.lock !== 'vertical') return;
            this.adapter?.setMovementOverride(null);
            this.adapter?.sendMove(x, y);
            this.adapter?.setMovementOverride({ ...this.lockPosition, lock: 'vertical' });
        }, 50);
    }
    sendLocation() {
        const position = this.getPlayerPosition();
        const border = this.adapter?.snapshot().border ?? this.app.state.border;
        const field = getMapSector(position, border);
        if (!field) return;
        const template = this.app.settings.chat.locationText || '{pos}';
        this.app.sendChat(template.replace('{pos}', field));
    }

    /** @param {'showNames'|'showSkins'|'autoRespawn'} setting */
    toggleSetting(setting) {
        const input = document.querySelector(`input#${setting}, input#mod-${setting}`);
        if (input instanceof HTMLInputElement) {
            input.click();
            return;
        }
        if (setting === 'autoRespawn') {
            this.app.settingsStore.set('settings.autoRespawn', !this.app.settings.settings.autoRespawn, true);
            return;
        }
        const stored = readLocalJson(STORAGE.gameSettings, {});
        const enabled = !stored[setting];
        stored[setting] = enabled;
        if (!writeLocalJson(STORAGE.gameSettings, stored)) {
            this.app.logger.warnOnce(`macro-setting-${setting}`, `Unable to toggle ${setting}`);
            return;
        }
        if (isObject(window.settings?.gameSettings)) window.settings.gameSettings[setting] = enabled;
        if (typeof window.settings?.change === 'function') window.settings.change(setting, enabled);
    }
    toggleMenu() {
        const menuController = this.app.features.get('menu');
        if (menuController) {
            menuController.toggle();
            return;
        }
        const menu = document.querySelector('.mod_menu');
        if (!(menu instanceof HTMLElement)) return;
        const hidden = getComputedStyle(menu).display === 'none';
        if (hidden) {
            menu.style.display = 'flex';
            menu.setAttribute('aria-hidden', 'false');
            this.resources.timeout(() => {
                menu.style.opacity = '1';
            }, 10);
        } else {
            menu.setAttribute('aria-hidden', 'true');
            menu.style.opacity = '0';
            this.resources.timeout(() => {
                if (menu.style.opacity === '0') menu.style.display = 'none';
            }, TIMING.uiTransition);
        }
    }
    toggleChat() {
        const chat = document.querySelector('.modChat');
        if (!(chat instanceof HTMLElement)) return;
        const hidden = getComputedStyle(chat).display === 'none';
        if (hidden) {
            chat.style.opacity = '0';
            chat.style.display = 'flex';
            this.resources.timeout(() => {
                chat.style.opacity = '1';
            }, 10);
        } else {
            chat.style.opacity = '0';
            chat.querySelector('#chatSendInput')?.blur();
            document.querySelectorAll('.chatAddedContainer').forEach((element) => {
                element.classList.add('hidden_full');
            });
            this.resources.timeout(() => {
                if (chat.style.opacity === '0') chat.style.display = 'none';
            }, TIMING.uiTransition);
        }
    }
    ensureHudStyles() {
        if (document.getElementById('sigmod-hud-toggle-style')) return;
        const style = createElement('style', {
            attributes: { id: 'sigmod-hud-toggle-style', 'data-sigmod-hud': BUILD.release },
        });
        style.textContent = `
            body.sigmod-hud-hidden .modChat,
            body.sigmod-hud-hidden .minimapContainer,
            body.sigmod-hud-hidden #party_panel,
            body.sigmod-hud-hidden .party_panel,
            body.sigmod-hud-hidden #sigmod_stats,
            body.sigmod-hud-hidden .tag-ping-container,
            body.sigmod-hud-hidden .ping-wheel-container,
            body.sigmod-hud-hidden #sf-leaderboard,
            body.sigmod-hud-hidden .sf-stats-container,
            body.sigmod-hud-hidden .sf-minimap-canvas,
            body.sigmod-hud-hidden .sf-linesplit,
            body.sigmod-hud-hidden .sf-perftab,
            body.sigmod-hud-hidden #chat_block {
                display: none !important;
                visibility: hidden !important;
                pointer-events: none !important;
            }
        `;
        (document.head || document.documentElement).append(style);
        this.resources.add(() => style.remove());
    }
    toggleHud(force = undefined) {
        const current = this.app.state.hudVisible !== false;
        const next = typeof force === 'boolean' ? force : !current;
        this.app.state.hudVisible = next;

        this.ensureHudStyles();

        const isSigFixes = Boolean(window.sigfix || this.app.host.adapter?.kind === 'sigfix' || document.getElementById('sf-canvas'));

        if (!next) {
            document.body.classList.add('sigmod-hud-hidden');
            this.app.features.get('chat')?.blurChat();
        } else {
            document.body.classList.remove('sigmod-hud-hidden');
        }

        if (isSigFixes) {
            this.syncSigFixHud(next);
        } else {
            this.syncSigmallyHud(next);
        }

        this.syncSigModHud(next);
    }
    setHudElementVisible(element, visible, className = '') {
        if (!(element instanceof HTMLElement)) return;
        if (className) element.classList.add(className);
        if (!visible) element.style.setProperty('display', 'none', 'important');
        else element.style.removeProperty('display');
    }
    syncSigFixHud(visible) {
        const sfStats =
            document.querySelector('div[style*="white-space: pre"]')?.parentElement ||
            [...document.querySelectorAll('div')].find(
                (el) =>
                    el.style?.position === 'fixed' && el.style?.left === '10px' && el.style?.top === '10px' && el.style?.width === '400px'
            );
        const sfMinimap =
            window.sigfix?.ui?.minimap?.canvas ||
            [...document.querySelectorAll('canvas')].find(
                (c) => c.style?.position === 'fixed' && c.style?.bottom === '0px' && c.style?.right === '0px' && c.id !== 'sf-canvas'
            );
        this.setHudElementVisible(document.getElementById('sf-leaderboard'), visible);
        this.setHudElementVisible(sfStats, visible, 'sf-stats-container');
        this.setHudElementVisible(sfMinimap, visible, 'sf-minimap-canvas');
        this.setHudElementVisible(document.querySelector('div[style*="bottom: 10px"][style*="left: 50vw"]'), visible, 'sf-linesplit');
        this.setHudElementVisible(document.querySelector('div[style*="top: 10px"][style*="left: 50vw"]'), visible, 'sf-perftab');
        this.setHudElementVisible(document.getElementById('chat_block'), visible);
    }
    syncSigmallyHud(visible) {
        this.setHudElementVisible(document.getElementById('chat_block'), visible);
    }
    syncSigModHud(visible) {
        const party = this.app.features.get('party');
        const minimap = this.app.features.get('minimap');
        if (visible) {
            if (party && party.shouldShowPanel()) {
                party.ensurePanel();
                party.requestRender();
            }
            if (minimap) {
                minimap.scheduleDraw();
            }
        }
    }
    fastRespawn() {
        const score = this.app.currentPlayerScore();
        if (score >= 5_500) return;
        if (this.adapter?.kind === 'sigfix' && typeof this.adapter.respawn === 'function') {
            if (this.adapter.respawn()) return;
        }
        if (score > 0) {
            this.app.sendChat('/leaveworld');
        }
        this.resources.children.get('fast-respawn')?.dispose();
        const scope = this.resources.child('fast-respawn');
        scope.timeout(
            () => {
                this.clickRespawnControls();
                scope.timeout(() => this.getPlayButton()?.click(), TIMING.uiTransition);
            },
            score > 0 ? 50 : 0
        );
    }
    checkAutoRespawn() {
        if (!this.app.settings.settings.autoRespawn || !isDeadScreenVisible()) return;
        const now = performance.now();
        if (now - this.lastRespawnAt < 1_000) return;
        this.lastRespawnAt = now;
        this.resources.timeout(() => this.clickRespawnControls(), 20);
    }
    clickRespawnControls() {
        const continueButton = document.querySelector(SELECTORS.continueButton);
        if (continueButton instanceof HTMLElement) continueButton.click();
        this.getPlayButton()?.click();
    }
    /** @returns {HTMLElement|null} */
    getPlayButton() {
        const button = document.querySelector(SELECTORS.play);
        return button instanceof HTMLElement ? button : null;
    }
    getTagTargets() {
        const party = this.app.features.get('party');
        const minimap = this.app.features.get('minimap');
        const selfSid = this.app.state.backend.sid != null ? String(this.app.state.backend.sid) : null;
        if (!party?.hasTag() || !minimap || selfSid === null) return [];
        const now = Date.now();
        const targets = [];
        for (const [sid, player] of minimap.players) {
            if (sid === selfSid || !Number.isFinite(player.x) || !Number.isFinite(player.y)) continue;
            const member = party.members.get(sid);
            if (member && member.isPlaying === false) continue;
            if (!member && now - (player.updatedAt ?? player.receivedAt) > 15_000) continue;
            targets.push({ sid, nick: member?.nick || player.nick || 'Teammate', x: player.x, y: player.y });
        }
        return targets;
    }
    hideNativeOverlay(deferred = false) {
        if (this.adapter?.kind === 'sigfix') return;
        if (!deferred) {
            document.getElementById('__line2')?.classList.add('line--hidden');
            return;
        }
        clearTimeout(this.nativeOverlayDeferredTimer);
        this.nativeOverlayDeferredTimer = window.setTimeout(() => {
            this.nativeOverlayDeferredTimer = null;
            document.getElementById('__line2')?.classList.add('line--hidden');
        }, 0);
    }
    buildNativePlayData() {
        if (!this.lastPlayData) return null;
        const data = { ...this.lastPlayData };
        delete data.state;
        const nick = document.querySelector('#nick');
        const pw = document.querySelector('#password');
        if (nick instanceof HTMLInputElement) data.name = nick.value;
        if (pw instanceof HTMLInputElement) data.password = pw.value;
        return data;
    }
    isSelectedViewUnchanged(state) {
        return this.adapter?.kind !== 'sigfix' || (this.adapter.api?.world?.selected ?? null) === state.selectedView;
    }
    selectedScore() {
        return typeof this.adapter?.selectedScore === 'function' ? this.adapter.selectedScore() : this.app.currentPlayerScore();
    }
    selectedOwnedIds() {
        return this.adapter?.selectedOwnedIds?.() ?? this.adapter?.ownedIds?.() ?? new Set();
    }
    getNearTagSettings() {
        const readNum = (path, fallback, min, max) => {
            const raw = unwrapSettingScalar(this.app.settingsStore.get(path));
            return clamp(typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback, min, max);
        };
        const rawMode = String(unwrapSettingScalar(this.app.settingsStore.get('settings.respawnNearMode')) ?? 'tag');
        const rawName = unwrapSettingScalar(this.app.settingsStore.get('settings.respawnNearName'));
        const areas = parseMapAreas(unwrapSettingScalar(this.app.settingsStore.get('settings.respawnNearArea')));
        return {
            mode: ['tag', 'clan', 'name', 'top1', 'area'].includes(rawMode) ? rawMode : 'tag',
            name: typeof rawName === 'string' ? rawName.trim().slice(0, 50) : '',
            areas,
            area: areas.length <= 3 ? areas.join(', ') : `${areas.length} areas`,
            maxAttempts: Math.trunc(readNum('settings.respawnNearTagMaxAttempts', 150, 1, 500)),
            delay: Math.round(readNum('settings.respawnNearTagDelay', 50, 50, 2_000)),
        };
    }
    clearNearTagTimers(state) {
        if (this.nativeOverlayDeferredTimer !== null) {
            clearTimeout(this.nativeOverlayDeferredTimer);
            this.nativeOverlayDeferredTimer = null;
        }
        if (!state) return;
        for (const key of ['waitTimer', 'retryTimer', 'nativePlayTimer', 'nativeRetryTimer', 'nativeOverlayTimer']) {
            if (state[key] != null) {
                clearTimeout(state[key]);
                state[key] = null;
            }
        }
    }
    scheduleNearTagRetry(state, delayMs) {
        state.phase = 'waiting_delay';
        state.retryTimer = window.setTimeout(() => {
            state.retryTimer = null;
            this.runNearTagAttempt();
        }, Math.max(0, delayMs));
    }
    checkNearTagPreconditions(state, isStart = false) {
        if (!this.adapter?.isReady()) return this.message('Game connection is not ready.');
        if (!isStart && !this.isSelectedViewUnchanged(state)) return this.message('Stopped: switched view.');
        const respawnable = typeof this.adapter.isRespawnable === 'function' ? this.adapter.isRespawnable() : this.app.currentPlayerScore() < 5_500;
        if (!respawnable) {
            const spectate = this.adapter.api?.world?.viewId?.spectate;
            const isSpec = this.adapter.kind === 'sigfix' && spectate !== undefined && this.adapter.api?.world?.selected === spectate;
            return this.message(isStart ? 'Cannot respawn (score limit 5.5k or spectator view).' : isSpec ? 'Stopped: spectator view cannot respawn.' : 'Stopped: score reached 5.5k limit.');
        }
        if (state.mode === 'tag') {
            if (!this.app.features.get('party')?.hasTag()) return this.message(isStart ? 'Set a tag first.' : 'Tag removed.');
            if (!this.app.state.backend.connected) return this.message(isStart ? 'Not connected to party server.' : 'Disconnected from party server.');
            if (!this.getTagTargets().length) return this.message('No alive tag teammates with coordinates.');
        } else if (state.mode === 'name' && !foldPlayerName(state.name)) {
            return this.message('Enter a target name first.');
        } else if (state.mode === 'top1') {
            const leader = this.adapter.topLeader?.();
            if (leader?.isSelf) return this.message('You are already #1.');
            const name = String(leader?.name ?? '').trim();
            if (!name) return this.message('No #1 player name found.');
            state.topLeaderName = name;
        } else if (state.mode === 'area' && !state.areas.length) {
            return this.message('Select a valid map area.');
        } else if (state.mode === 'clan') {
            const clan = String(this.adapter.localClan?.() ?? '').trim();
            if (clan) state.clan = clan;
            if (!state.clan && isStart && (this.adapter.kind === 'sigfix' || this.selectedOwnedIds().size > 0)) return this.message('No clan detected.');
        }
        return null;
    }
    evaluateRespawnTarget(state, position) {
        const tries = state.attempts === 1 ? this.message('1 try') : this.message('{count} tries', { count: state.attempts });
        if (state.mode === 'area') {
            const sector = getMapSector(position, this.adapter?.snapshot?.()?.border ?? this.app.state.border);
            return {
                hit: Boolean(sector && state.areas.includes(sector)),
                hint: sector ? `${sector} -> ${state.area}` : this.message('target {area}', { area: state.area }),
                alreadyText: this.message('Already in {area}.', { area: state.area }),
                successText: this.message('Spawned in {area} in {tries}!', { area: state.area, tries }),
            };
        }
        const findNearest = (items) => {
            let best = null;
            for (const item of items) {
                if (!Number.isFinite(item.x) || !Number.isFinite(item.y)) continue;
                const distance = Math.hypot(position.x - item.x, position.y - item.y);
                if (!best || distance < best.distance) best = { ...item, distance };
            }
            return best;
        };
        const border = this.adapter?.snapshot?.()?.border ?? this.app.state.border;
        const proximityRadius =
            border && Number.isFinite(border.width) && border.width > 0
                ? Math.round((Math.min(border.width, Number.isFinite(border.height) && border.height > 0 ? border.height : border.width) / 5) * 0.8)
                : 3_000;
        if (state.mode === 'tag') {
            const targets = this.getTagTargets();
            if (!targets.length) return { error: this.message('Tag teammates disappeared.') };
            const nearest = findNearest(targets);
            if (!nearest) return { hit: false, hint: '' };
            return {
                hit: nearest.distance <= proximityRadius,
                hint: nearest.nick,
                alreadyText: this.message('Already near {target}.', { target: nearest.nick }),
                successText: this.message('Spawned near {target} in {tries}!', { target: nearest.nick, tries }),
            };
        }
        const cells = typeof this.adapter?.viewportCells === 'function' ? this.adapter.viewportCells() : [];
        if (state.mode === 'clan') {
            const clan = state.clan || String(this.adapter?.localClan?.() ?? '').trim();
            if (!clan) return { error: this.message('No clan detected.') };
            state.clan = clan;
            const lowerClan = clan.toLowerCase();
            const nearest = findNearest(cells.filter((c) => String(c.clan ?? '').trim().toLowerCase() === lowerClan));
            const clanName = String(this.adapter.api?.aux?.clans?.get?.(clan) ?? '').trim();
            const clanLabel = clanName || (!/^[a-f0-9]{24}$/i.test(clan) ? clan : 'clanmate');
            const label = nearest?.name || clanLabel;
            return {
                hit: Boolean(nearest && nearest.distance <= proximityRadius),
                hint: nearest ? label : this.message('{target} not in view', { target: clanLabel }),
                alreadyText: this.message('Already near {target}.', { target: label }),
                successText: this.message('Spawned near {target} in {tries}!', { target: label, tries }),
            };
        }
        let targetName = state.name;
        if (state.mode === 'top1') {
            const leader = this.adapter?.topLeader?.();
            if (leader?.isSelf) return { error: this.message('You are already #1.') };
            targetName = String(leader?.name ?? '').trim();
            if (!targetName) return { error: this.message('No #1 player name found.') };
            state.topLeaderName = targetName;
        }
        const nearest = findNearest(cells.filter((c) => isLikelyNameMatch(targetName, c.name)));
        const prefix = state.mode === 'top1' ? '#1 ' : '';
        const matchedName = `${prefix}${nearest?.name || targetName}`;
        return {
            hit: Boolean(nearest),
            hint: nearest ? matchedName : this.message('{target} not in view', { target: `${prefix}${targetName}` }),
            alreadyText: this.message('{target} is already in view.', { target: matchedName }),
            successText: this.message('Found {target} in {tries}!', { target: matchedName, tries }),
        };
    }
    toggleRespawnNearTag() {
        if (this.respawnNearTagState) {
            this.stopRespawnNearTag(this.message('Cancelled.'), 'info');
            return;
        }
        this.resources.children.get('fast-respawn')?.dispose();
        const draft = { ...this.getNearTagSettings(), clan: '', topLeaderName: '', attempts: 0 };
        const error = this.checkNearTagPreconditions(draft, true);
        if (error) return this.showNearTagStatus(error, 'warn', false);
        if (this.selectedOwnedIds().size > 0) {
            const pos = this.adapter.snapshot().position;
            if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
                const check = this.evaluateRespawnTarget(draft, pos);
                if (check.error) return this.showNearTagStatus(check.error, 'warn', false);
                if (check.hit) return this.showNearTagStatus(check.alreadyText, 'success', false);
            }
        }
        const hostScope = this.resources.child('respawn-near-tag');
        this.respawnNearTagState = {
            ...draft, phase: 'idle', selectedView: this.adapter.api?.world?.selected ?? null, consecutiveNoReset: 0,
            previousOwnedIds: new Set(), sawReset: false, newCellId: null, attemptStartedAt: 0, lastHint: '',
            waitTimer: null, retryTimer: null, nativePlaySent: false, nativePlayTimer: null, nativeRetryTimer: null, nativeOverlayTimer: null, hostScope,
        };
        hostScope.add(this.adapter.on('cells-cleared', () => this.onNearTagReset()));
        hostScope.add(this.adapter.on('play-state', (playing) => !playing && this.onNearTagReset()));
        hostScope.add(this.adapter.on('owned-cell', (data) => this.onNearTagOwnedCell(data?.id, data?.split)));
        hostScope.add(this.adapter.on('world-update', (snapshot) => this.onNearTagWorldUpdate(snapshot)));
        this.runNearTagAttempt();
    }
    stopRespawnNearTag(message = null, tone = 'info') {
        const state = this.respawnNearTagState;
        this.respawnNearTagState = null;
        if (state) {
            this.clearNearTagTimers(state);
            state.hostScope?.dispose();
        }
        if (this.adapter?.kind !== 'sigfix' && state?.attempts > 0) this.hideNativeOverlay(true);
        if (message) this.showNearTagStatus(message, tone, false);
        else this.clearStatusElement();
    }
    sendNativePlayForNearTag(state) {
        if (!state || this.respawnNearTagState !== state || state.phase !== 'waiting_spawn') return;
        clearTimeout(state.nativePlayTimer);
        state.nativePlayTimer = null;
        const playData = this.buildNativePlayData();
        if (!playData || !this.adapter?.isReady()) return;
        state.nativePlaySent = true;
        this.hideNativeOverlay();
        this.adapter.sendPlay(playData);
        clearTimeout(state.nativeRetryTimer);
        const latency = Number(this.adapter.snapshot?.()?.latency);
        const retryDelay = Number.isFinite(latency) && latency > 0 ? clamp(Math.round(latency + 40), 60, 250) : 120;
        state.nativeRetryTimer = window.setTimeout(() => {
            if (this.respawnNearTagState !== state || state.phase !== 'waiting_spawn' || state.newCellId !== null) return;
            state.nativeRetryTimer = null;
            const retryData = this.buildNativePlayData();
            if (retryData && this.adapter?.isReady()) {
                this.hideNativeOverlay();
                this.adapter.sendPlay(retryData);
            }
        }, retryDelay);
    }
    updateNearTagActiveStatus(state) {
        const label =
            state.mode === 'area'
                ? state.area
                : state.mode === 'top1'
                  ? '#1'
                  : state.mode === 'name'
                    ? state.name
                    : state.mode === 'clan'
                      ? 'clanmate'
                      : 'tag member';
        const base = this.message('Respawning near {target} ({attempts}/{max})', { target: label, attempts: state.attempts, max: state.maxAttempts });
        this.showNearTagStatus(state.lastHint ? `${base} - ${state.lastHint}` : base, 'active', true);
    }
    runNearTagAttempt() {
        const state = this.respawnNearTagState;
        if (!state) return;
        this.clearNearTagTimers(state);
        const error = this.checkNearTagPreconditions(state, false);
        if (error) return this.stopRespawnNearTag(error, 'warn');
        if (state.attempts >= state.maxAttempts) {
            const msg = state.lastHint
                ? this.message('Stopped after {max} tries ({hint}).', { max: state.maxAttempts, hint: state.lastHint })
                : this.message('Stopped after {max} tries.', { max: state.maxAttempts });
            return this.stopRespawnNearTag(msg, 'warn');
        }
        const cooldown = this.adapter.respawnCooldownRemaining?.() ?? 0;
        if (cooldown > 0) return this.scheduleNearTagRetry(state, cooldown + 10);
        state.attempts += 1;
        state.phase = 'waiting_spawn';
        state.attemptStartedAt = Date.now();
        state.previousOwnedIds = this.selectedOwnedIds();
        state.sawReset = state.previousOwnedIds.size === 0;
        if (state.sawReset) state.consecutiveNoReset = 0;
        state.newCellId = null;
        state.nativePlaySent = false;
        this.updateNearTagActiveStatus(state);
        state.waitTimer = window.setTimeout(() => {
            if (this.respawnNearTagState !== state || state.phase !== 'waiting_spawn') return;
            state.waitTimer = null;
            if (!state.sawReset && ++state.consecutiveNoReset >= 3 && this.adapter?.kind !== 'sigfix') {
                return this.stopRespawnNearTag(this.message('No response to /leaveworld (check login / level 10 / cooldown).'), 'warn');
            }
            if (state.attempts >= state.maxAttempts) {
                const msg = state.lastHint
                    ? this.message('Stopped after {max} tries ({hint}).', { max: state.maxAttempts, hint: state.lastHint })
                    : this.message('Stopped after {max} tries.', { max: state.maxAttempts });
                return this.stopRespawnNearTag(msg, 'warn');
            }
            this.scheduleNearTagRetry(state, Math.max(0, state.delay - (Date.now() - state.attemptStartedAt)));
        }, 2_500);

        if (this.adapter.kind === 'sigfix') {
            const hasPlayBlockFn = typeof this.adapter.playBlockStarted === 'function';
            const beforePlayBlock = hasPlayBlockFn ? this.adapter.playBlockStarted() : 0;
            const ok = this.adapter.respawn();
            const afterPlayBlock = hasPlayBlockFn ? this.adapter.playBlockStarted() : 0;
            if (this.respawnNearTagState !== state) return;
            if (!ok) return this.stopRespawnNearTag(this.message('SigFixes respawn failed.'), 'warn');
            if (hasPlayBlockFn && afterPlayBlock === beforePlayBlock) {
                const retryCooldown = this.adapter.respawnCooldownRemaining?.() ?? 0;
                if (retryCooldown > 0 || this.selectedScore() === 0) {
                    this.clearNearTagTimers(state);
                    if (retryCooldown > 0) state.attempts = Math.max(0, state.attempts - 1);
                    return this.scheduleNearTagRetry(state, retryCooldown > 0 ? retryCooldown + 10 : Math.max(100, state.delay));
                }
                this.stopRespawnNearTag(this.message('Respawn blocked by SigFixes (check blockNearbyRespawns / cooldown).'), 'warn');
            }
            return;
        }
        const playData = this.buildNativePlayData();
        const needsLeave = this.selectedScore() > 0 || state.previousOwnedIds.size > 0;
        if (!playData) {
            if (needsLeave) this.app.sendChat('/leaveworld');
            state.nativePlayTimer = window.setTimeout(() => {
                if (this.respawnNearTagState !== state || state.phase !== 'waiting_spawn') return;
                state.nativePlayTimer = null;
                this.clickRespawnControls();
                this.hideNativeOverlay();
                state.nativeOverlayTimer = window.setTimeout(() => { state.nativeOverlayTimer = null; this.hideNativeOverlay(); }, 350);
            }, needsLeave ? 100 : 0);
            return;
        }
        if (needsLeave) {
            this.app.sendChat('/leaveworld');
            this.hideNativeOverlay();
            state.nativeOverlayTimer = window.setTimeout(() => { state.nativeOverlayTimer = null; this.hideNativeOverlay(); }, 80);
            if (state.sawReset) this.sendNativePlayForNearTag(state);
            else state.nativePlayTimer = window.setTimeout(() => { state.nativePlayTimer = null; if (!state.nativePlaySent) this.sendNativePlayForNearTag(state); }, 120);
        } else if (!isMenuClosed() || isDeadScreenVisible()) {
            this.clickRespawnControls();
            this.hideNativeOverlay();
            this.hideNativeOverlay(true);
            state.nativePlaySent = true;
        } else {
            this.hideNativeOverlay();
            this.adapter.sendPlay(playData);
            state.nativePlaySent = true;
        }
    }
    onNearTagReset() {
        const state = this.respawnNearTagState;
        if (!state || state.phase !== 'waiting_spawn') return;
        if (!this.isSelectedViewUnchanged(state)) return this.stopRespawnNearTag(this.message('Stopped: switched view.'), 'warn');
        if (this.adapter?.kind === 'sigfix' && this.selectedScore() !== 0) return;
        const diedAfterSpawn = state.newCellId !== null;
        state.sawReset = true;
        state.consecutiveNoReset = 0;
        if (diedAfterSpawn) {
            state.newCellId = null;
            this.clearNearTagTimers(state);
            if (this.adapter?.kind !== 'sigfix') this.hideNativeOverlay(true);
            this.scheduleNearTagRetry(state, Math.max(0, state.delay - (Date.now() - state.attemptStartedAt)));
            return;
        }
        if (this.adapter?.kind !== 'sigfix') {
            this.hideNativeOverlay(true);
            if (!state.nativePlaySent) this.sendNativePlayForNearTag(state);
        }
    }
    resolveNearTagNewCellPosition(state) {
        if (state.newCellId === null) return null;
        if (this.adapter?.kind === 'sigfix') {
            const view = this.adapter.api?.world?.selected;
            const cell = this.adapter.api?.world?.cells?.get?.(state.newCellId);
            if (!cell || this.adapter.isCellAlive?.(view, cell) === false) return null;
            if (typeof this.adapter.cellPosition === 'function') return this.adapter.cellPosition(view, cell);
            return Number.isFinite(cell.tx) && Number.isFinite(cell.ty) ? { x: cell.tx, y: cell.ty } : null;
        }
        const cell = this.adapter?.protocol?.cells?.get?.(state.newCellId);
        return cell && Number.isFinite(cell.x) && Number.isFinite(cell.y) ? { x: cell.x, y: cell.y } : null;
    }
    onNearTagOwnedCell(id, split) {
        const state = this.respawnNearTagState;
        if (!state || state.phase !== 'waiting_spawn') return;
        if (!this.isSelectedViewUnchanged(state)) return this.stopRespawnNearTag(this.message('Stopped: switched view.'), 'warn');
        if (id == null || (this.adapter?.kind === 'sigfix' && !this.selectedOwnedIds().has(id))) return;
        if (state.previousOwnedIds.has(id) || (!state.sawReset && split && state.previousOwnedIds.size > 0)) return;
        state.newCellId = id;
        state.sawReset = true;
        state.consecutiveNoReset = 0;
        if (this.adapter?.kind !== 'sigfix') this.hideNativeOverlay(true);
        clearTimeout(state.nativeRetryTimer);
        clearTimeout(state.nativePlayTimer);
        state.nativeRetryTimer = state.nativePlayTimer = null;
        if (state.mode === 'tag' || state.mode === 'area') {
            const pos = this.resolveNearTagNewCellPosition(state);
            if (pos) this.evaluateNearTagPosition(state, pos);
        }
    }
    onNearTagWorldUpdate(snapshot) {
        const state = this.respawnNearTagState;
        if (!state || state.phase !== 'waiting_spawn') return;
        if (!this.isSelectedViewUnchanged(state)) return this.stopRespawnNearTag(this.message('Stopped: switched view.'), 'warn');
        if (state.newCellId === null && state.sawReset && snapshot?.ownedCount > 0) {
            for (const id of this.selectedOwnedIds()) {
                if (!state.previousOwnedIds.has(id)) { state.newCellId = id; break; }
            }
        }
        if (state.newCellId === null) return;
        let position = this.resolveNearTagNewCellPosition(state);
        if (!position && this.adapter?.kind !== 'sigfix' && state.sawReset && Number.isFinite(snapshot?.position?.x) && Number.isFinite(snapshot?.position?.y)) {
            position = { x: snapshot.position.x, y: snapshot.position.y };
        }
        if (position) this.evaluateNearTagPosition(state, position);
    }
    evaluateNearTagPosition(state, position) {
        if (!state || this.respawnNearTagState !== state || state.phase !== 'waiting_spawn') return;
        state.consecutiveNoReset = 0;
        this.clearNearTagTimers(state);
        const result = this.evaluateRespawnTarget(state, position);
        if (result.error) return this.stopRespawnNearTag(result.error, 'warn');
        state.lastHint = result.hint || '';
        if (result.hit) {
            this.stopRespawnNearTag(result.successText, 'success');
            this.hideNativeOverlay();
            this.hideNativeOverlay(true);
            return;
        }
        if (state.attempts >= state.maxAttempts) {
            const msg = state.lastHint
                ? this.message('Reached max attempts ({max}) ({hint}).', { max: state.maxAttempts, hint: state.lastHint })
                : this.message('Reached max attempts ({max}).', { max: state.maxAttempts });
            return this.stopRespawnNearTag(msg, 'warn');
        }
        this.updateNearTagActiveStatus(state);
        this.scheduleNearTagRetry(state, Math.max(0, state.delay - (Date.now() - state.attemptStartedAt)));
    }
    clearStatusElement() {
        if (this.statusHideTimer !== null) clearTimeout(this.statusHideTimer);
        this.statusHideTimer = null;
        this.statusEl?.remove();
        this.statusEl = null;
    }
    showNearTagStatus(text, tone = 'info', cancellable = false) {
        clearTimeout(this.statusHideTimer);
        this.statusHideTimer = null;
        if (!this.statusEl?.isConnected) {
            const el = createElement('div', { attributes: { id: 'sigmod-rnt-status', role: 'status', 'aria-live': 'polite' } });
            const cancel = createElement('button', { className: 'rnt-cancel', attributes: { type: 'button', 'aria-label': this.message('Cancel respawn loop') } });
            cancel.innerHTML = icon('close', 14);
            cancel.addEventListener('click', () => this.respawnNearTagState && this.stopRespawnNearTag(this.message('Cancelled.'), 'info'));
            el.append(createElement('span', { className: 'rnt-text' }), cancel);
            document.body.append(el);
            this.statusEl = el;
        }
        const el = this.statusEl;
        el.dataset.tone = tone;
        const label = el.querySelector('.rnt-text');
        if (label) label.textContent = String(text ?? '');
        const cancel = el.querySelector('.rnt-cancel');
        if (cancel instanceof HTMLButtonElement) {
            cancel.hidden = !cancellable;
            cancel.setAttribute('aria-label', this.message('Cancel respawn loop'));
        }
        if (tone !== 'active') {
            this.statusHideTimer = window.setTimeout(() => {
                this.statusHideTimer = null;
                if (this.statusEl === el) { el.remove(); this.statusEl = null; }
            }, 3_000);
        }
    }
    cleanupRuntimeState() {
        this.stopFeeding();
        this.releaseLock();
        this.stopRespawnNearTag();
        if (this.nativeOverlayDeferredTimer !== null) {
            clearTimeout(this.nativeOverlayDeferredTimer);
            this.nativeOverlayDeferredTimer = null;
        }
        this.resources.children.get('fast-respawn')?.dispose();
    }
    destroy() {
        this.cleanupRuntimeState();
        this.clearStatusElement();
        super.destroy();
    }
}
class SessionController extends FeatureController {
    constructor(app, name) {
        super(app, name);
        this.alive = false;
        this.matchStarted = null;
        this.overlay = null;
        this.playTimerInterval = null;
        this.lastLeaderboardEventAt = 0;
        this.lastStatsEventAt = 0;
        this.lastDomFallbackAt = 0;
        this.domTop10Start = null;
        this.domFirstStart = null;
    }
    async mount() {
        this.resources.add(this.app.host.on('change', (adapter) => this.bindHost(adapter)));
        if (this.app.host.adapter) this.bindHost(this.app.host.adapter);
        this.resources.interval(() => this.sample(), 200);
        this.resources.interval(() => this.app.backend.send('get-ping'), TIMING.backendPing);
        this.resources.interval(() => {
            const adapter = this.app.host.adapter;
            if (adapter instanceof NativeHostAdapter) adapter.sendStatsPing();
        }, TIMING.serverStatsPing);
    }
    destroy() {
        this.removeStatsOverlay();
        super.destroy();
    }
    bindHost(adapter) {
        this.resources.children.get('host-session')?.dispose();
        const events = this.resources.child('host-session');
        events.add(adapter.on('play-state', (alive) => this.setAlive(Boolean(alive))));
        events.add(
            adapter.on('owned-cell', (data) => {
                if (data?.split) this.app.features.get('matchStatistics')?.recordSplit();
            })
        );
        events.add(
            adapter.on('stats', (stats) => {
                this.lastStatsEventAt = Date.now();
                this.app.features.get('matchStatistics')?.recordStats(stats);
            })
        );
        events.add(
            adapter.on('border', (border) => {
                this.app.state.border = border;
            })
        );
        events.add(
            adapter.on('kill', () => {
                const matchStatistics = this.app.features.get('matchStatistics');
                const isSplitKill = this.app.state.lastSplitAt != null && Date.now() - this.app.state.lastSplitAt <= 2000;
                matchStatistics?.recordKill(isSplitKill);
            })
        );
        events.add(
            adapter.on('leaderboard-position', (data) => {
                this.lastLeaderboardEventAt = Date.now();
                this.app.features.get('matchStatistics')?.recordLeaderboardPosition(data);
            })
        );
        events.add(
            adapter.on('leaderboard-time', (data) => {
                this.app.features.get('matchStatistics')?.recordLeaderboardTime(data);
            })
        );
        events.add(adapter.on('password-required', () => this.createPasswordField()));
        events.add(adapter.on('close', () => this.recoverHostUi()));
    }
    sample() {
        const snapshot = this.app.host.adapter?.snapshot();
        if (!snapshot) return;
        this.app.state.player.position = snapshot.position;
        this.app.state.player.score = snapshot.score;
        if (snapshot.border) this.app.state.border = snapshot.border;
        this.setAlive(snapshot.playing);
        this.app.features.get('matchStatistics')?.recordScore?.(snapshot.score);
        if (this.app.host.adapter?.kind === 'sigfix') {
            this.hideStrayHostOverlay();
            const now = Date.now();
            if (now - this.lastDomFallbackAt >= 1_000) {
                this.lastDomFallbackAt = now;
                this.sampleSigFixDom(now);
            }
        }
    }
    setAlive(alive) {
        if (alive === this.alive) return;
        this.alive = alive;
        this.app.state.player.alive = alive;
        const matchStatistics = this.app.features.get('matchStatistics');
        if (alive) {
            this.matchStarted = Date.now();
            matchStatistics?.beginMatch();
            this.createStatsOverlay();
        } else if (this.matchStarted !== null) {
            this.flushDomLeaderboardTimes();
            matchStatistics?.endMatch();
            this.matchStarted = null;
            this.removeStatsOverlay();
            this.app.features.get('challenges')?.show();
        }
    }
    createPasswordField() {
        if (document.getElementById('password')) return;
        const gameMode = document.querySelector(SELECTORS.gameMode);
        if (!(gameMode instanceof HTMLElement)) return;
        gameMode.classList.add('gamemode-hide');
        const errorModal = document.getElementById('errormodal');
        if (errorModal instanceof HTMLElement) {
            if (typeof window.closeErrorModalAlert === 'function') window.closeErrorModalAlert();
            else errorModal.style.display = 'none';
            pressEscape();
        }
        const password = createElement('input', {
            className: 'form-control',
            attributes: {
                id: 'password',
                type: 'text',
                placeholder: 'Password',
                autocomplete: 'off',
            },
        });
        gameMode.insertAdjacentElement('beforebegin', password);
        password.focus();
    }
    hideStrayHostOverlay() {
        if (!isMenuClosed() || isDeadScreenVisible()) return;
        const overlays = document.querySelector(SELECTORS.overlays);
        if (overlays instanceof HTMLElement && overlays.style.display !== 'none') overlays.style.display = 'none';
    }
    recoverHostUi() {
        this.app.state.player.position = null;
        document.querySelector('#mod-messages')?.replaceChildren();
        this.resources.timeout(() => {
            for (const selector of [
                SELECTORS.overlays,
                SELECTORS.menuWrapper,
                '#left-menu',
                '#menu-links',
                '#right-menu',
                '#left_ad_block',
                '#ad_bottom',
            ]) {
                const element = document.querySelector(selector);
                if (element instanceof HTMLElement) element.style.removeProperty('display');
            }
            const shop = document.querySelector('#shop-popup');
            if (shop instanceof HTMLElement && !this.app.settings.settings.removeShopPopup) shop.style.removeProperty('display');
        }, 500);
    }
    getLeaderboardPositionFromDom() {
        const sfLeaderboard = document.getElementById('sf-leaderboard');
        const roots = sfLeaderboard ? [sfLeaderboard] : document.querySelectorAll('div[style*="white-space: pre"]');
        for (const root of roots) {
            for (const entry of root.querySelectorAll('div[style*="display: block"]')) {
                const style = entry.getAttribute('style') || '';
                if (!style.includes('rgb(255, 170, 170)')) continue;
                const position = Number.parseInt(entry.textContent?.trim().match(/^(\d+)\./)?.[1] ?? '', 10);
                if (Number.isFinite(position)) return position;
            }
        }
        return null;
    }
    getPingFromDom() {
        for (const element of document.querySelectorAll('div[style*="font-family:"]')) {
            const ping = Number.parseInt(element.textContent?.match(/(\d+)ms\s*\(/)?.[1] ?? '', 10);
            if (Number.isFinite(ping)) return ping;
        }
        return null;
    }
    recordElapsedLeaderboard(field, key, now) {
        if (this[field] === null) return;
        this.app.features.get('matchStatistics')?.recordLeaderboardTime({
            [key]: Math.floor((now - this[field]) / 1_000),
        });
        this[field] = null;
    }
    sampleSigFixDom(now) {
        const matchStatistics = this.app.features.get('matchStatistics');
        if (!matchStatistics || matchStatistics.matchStarted === null) return;
        if (now - this.lastLeaderboardEventAt >= 2_000) {
            const position = this.getLeaderboardPositionFromDom();
            if (position !== null) {
                matchStatistics.recordLeaderboardPosition({
                    position,
                    inTop10: position <= 10,
                });
                if (position <= 10 && this.domTop10Start === null) this.domTop10Start = now;
                else if (position > 10) this.recordElapsedLeaderboard('domTop10Start', 'top10', now);
                if (position === 1 && this.domFirstStart === null) this.domFirstStart = now;
                else if (position !== 1) this.recordElapsedLeaderboard('domFirstStart', 'first', now);
            }
        }
        if (now - this.lastStatsEventAt >= 2_000) {
            const latency = this.getPingFromDom();
            if (latency !== null) matchStatistics.recordStats({ latency });
        }
    }
    flushDomLeaderboardTimes() {
        const now = Date.now();
        this.recordElapsedLeaderboard('domTop10Start', 'top10', now);
        this.recordElapsedLeaderboard('domFirstStart', 'first', now);
    }
    createStatsOverlay() {
        const settings = this.app.settings.settings;
        if (!settings.playTimer && !settings.mouseTracker) return;
        this.removeStatsOverlay();
        const existing = document.getElementById('sigmod_stats');
        if (existing instanceof HTMLElement) existing.remove();
        const stats = [...document.querySelectorAll('div[style*="white-space: pre"]')].find(
            (d) => d.innerText.includes('players') && d.innerText.includes('load')
        );
        let overlay;
        if (stats instanceof HTMLElement) {
            overlay = stats.cloneNode();
            overlay.id = 'sigmod_stats';
            overlay.textContent = '';
            stats.insertAdjacentElement('afterend', overlay);
        } else {
            overlay = createElement('div', {
                attributes: { id: 'sigmod_stats' },
            });
            overlay.style.cssText = `position:absolute;left:10px;top:80px;color:#fff;font-family:${this.app.settings.game.font || 'Ubuntu'};font-size:14px;pointer-events:none;z-index:999;`;
            document.body.append(overlay);
            if (this.app.host.adapter?.kind === 'sigfix') this.observeSigFixStatsAnchor(overlay);
        }
        this.overlay = overlay;
        if (settings.playTimer) {
            const timerEl = createElement('span', {
                attributes: { class: 'playTimer' },
            });
            timerEl.style.display = 'block';
            timerEl.textContent = this.message('{minutes}m {seconds}s played', { minutes: 0, seconds: 0 });
            overlay.append(timerEl);
            let sec = 0;
            this.playTimerInterval = this.resources.interval(() => {
                sec += 1;
                const m = Math.floor(sec / 60);
                const s = sec % 60;
                timerEl.textContent = this.message('{minutes}m {seconds}s played', { minutes: m, seconds: s });
            }, 1000);
        }
        if (settings.mouseTracker) {
            const mouseEl = createElement('span', {
                attributes: { class: 'mouseTracker' },
            });
            mouseEl.style.display = 'block';
            mouseEl.textContent = `X: 0; Y: 0`;
            overlay.append(mouseEl);
        }
    }
    observeSigFixStatsAnchor(overlay) {
        const scope = this.resources.child('sigfix-stats-anchor');
        const findStats = () =>
            [...document.querySelectorAll('div[style*="white-space: pre"]')].find(
                (element) => element !== overlay && element.textContent?.includes('players') && element.textContent?.includes('load')
            );
        const anchor = () => {
            const stats = findStats();
            if (!(stats instanceof HTMLElement) || !overlay.isConnected) return false;
            overlay.style.cssText = stats.style.cssText;
            stats.insertAdjacentElement('afterend', overlay);
            scope.dispose();
            return true;
        };
        if (anchor()) return;
        scope.observe(new MutationObserver(() => anchor()), document.documentElement, { childList: true, subtree: true });
        scope.timeout(() => scope.dispose(), 3_000);
    }
    removeStatsOverlay() {
        this.resources.children.get('sigfix-stats-anchor')?.dispose();
        if (this.playTimerInterval !== null) {
            clearInterval(this.playTimerInterval);
            this.playTimerInterval = null;
        }
        if (this.overlay instanceof HTMLElement) {
            this.overlay.remove();
            this.overlay = null;
        }
        document.getElementById('sigmod_stats')?.remove();
    }
}
// ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
// ~ Local match statistics and challenges                                             ~
// ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
class MatchStatisticsController extends FeatureController {
    constructor(app, name) {
        super(app, name);
        this.matchStarted = null;
        this.pingSamples = [];
        this.playerSamples = [];
        this.data = this.createData();
    }
    createData() {
        return {
            kills: 0,
            splitKills: 0,
            timeAlive: 0,
            highestMass: 0,
            pelletsEaten: 0,
            maxTimeOnLeaderboard: 0,
            maxTimeOnLeaderboardFirst: 0,
            topPosition: null,
            splits: 0,
            averagePlayerCount: 0,
            peakPlayerCount: 0,
            partySize: 1,
            averagePing: 0,
        };
    }
    async mount() {
        this.loadTotals();
    }
    beginMatch() {
        const started = Date.now();
        this.matchStarted = started;
        this.pingSamples.length = 0;
        this.playerSamples.length = 0;
        replaceInPlace(this.data, this.createData());
    }
    recordSplit() {
        if (this.matchStarted !== null) this.data.splits += 1;
    }
    recordStats(stats) {
        if (Number.isFinite(stats?.playing)) {
            this.playerSamples.push(stats.playing);
            this.data.peakPlayerCount = Math.max(this.data.peakPlayerCount, stats.playing);
        }
        if (Number.isFinite(stats?.latency) && stats.latency >= 0) this.pingSamples.push(stats.latency);
    }
    recordScore(score) {
        if (this.matchStarted !== null) {
            this.data.highestMass = Math.max(this.data.highestMass, Math.round(score || 0));
        }
    }
    recordKill(isSplitKill = false) {
        if (this.matchStarted === null) return;
        this.data.kills += 1;
        if (isSplitKill) this.data.splitKills += 1;
    }
    recordLeaderboardPosition({ position, inTop10 }) {
        if (this.matchStarted === null) return;
        if (position && (this.data.topPosition === null || position < this.data.topPosition)) {
            this.data.topPosition = position;
        }
    }
    recordLeaderboardTime({ top10 = 0, first = 0 }) {
        if (this.matchStarted === null) return;
        if (top10) this.data.maxTimeOnLeaderboard += top10;
        if (first) this.data.maxTimeOnLeaderboardFirst += first;
    }
    endMatch() {
        if (this.matchStarted === null) return;
        this.data.timeAlive = Math.max(0, Math.floor((Date.now() - this.matchStarted) / 1_000));
        this.data.highestMass = Math.max(this.data.highestMass, Math.round(this.app.state.player.score || 0));
        this.data.pelletsEaten = Number.parseInt(document.getElementById('food_eaten')?.textContent ?? '0', 10) || 0;
        this.data.partySize = Math.max(1, this.app.features.get('party')?.members?.size ?? 1);
        this.data.averagePlayerCount = this.average(this.playerSamples);
        this.data.averagePing = this.median(this.pingSamples);
        this.updateTotals();
        this.matchStarted = null;
    }
    average(values) {
        return values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : 0;
    }
    median(values) {
        if (!values.length) return 0;
        const sorted = [...values].sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        return sorted.length % 2 !== 0 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
    }
    loadTotals() {
        const fallback = {
            'time-played': 0,
            'highest-mass': 0,
            'total-deaths': 0,
            'total-mass': 0,
        };
        const stored = readLocalJson(STORAGE.stats, null);
        this.totals = isObject(stored) ? { ...fallback, ...stored } : fallback;
    }
    updateTotals() {
        this.totals['time-played'] += this.data.timeAlive;
        this.totals['highest-mass'] = Math.max(this.totals['highest-mass'], this.data.highestMass);
        this.totals['total-deaths'] += 1;
        this.totals['total-mass'] += Math.round(this.data.highestMass);
        if (!writeLocalJson(STORAGE.stats, this.totals)) {
            this.app.logger.warnOnce('stats-storage', 'Unable to save local statistics');
        }
        this.saveMatchHistory().catch((error) =>
            this.app.logger.warnOnce('stats-history-save', 'Unable to finish saving match history', error)
        );
    }
    async saveMatchHistory() {
        const entry = {
            at: Date.now(),
            duration: Math.max(0, Math.round(Number(this.data.timeAlive) || 0)),
            highestMass: Math.max(0, Math.round(Number(this.data.highestMass) || 0)),
            kills: Math.max(0, Math.round(Number(this.data.kills) || 0)),
            splitKills: Math.max(0, Math.round(Number(this.data.splitKills) || 0)),
            pelletsEaten: Math.max(0, Math.round(Number(this.data.pelletsEaten) || 0)),
            splits: Math.max(0, Math.round(Number(this.data.splits) || 0)),
            topPosition: Number.isFinite(this.data.topPosition) ? Math.max(1, Math.round(this.data.topPosition)) : null,
            leaderboardTime: Math.max(0, Math.round(Number(this.data.maxTimeOnLeaderboard) || 0)),
            firstPlaceTime: Math.max(0, Math.round(Number(this.data.maxTimeOnLeaderboardFirst) || 0)),
            averagePing: Math.max(0, Math.round(Number(this.data.averagePing) || 0)),
            averagePlayerCount: Math.max(0, Math.round(Number(this.data.averagePlayerCount) || 0)),
            peakPlayerCount: Math.max(0, Math.round(Number(this.data.peakPlayerCount) || 0)),
            partySize: Math.max(1, Math.round(Number(this.data.partySize) || 1)),
        };
        await this.app.matchHistory.add(entry);
        await this.app.features.get('statistics')?.refresh();
    }
}
class ChallengeController extends FeatureController {
    constructor(app, name) {
        super(app, name);
        this.view = null;
        this.loading = false;
        this.challenges = [];
        this.resources.listen(document, 'sigmod:languagechange', () => {
            if (this.view?.isConnected) this.render(this.challenges);
        });
    }
    async show() {
        if (!this.app.settings.settings.showChallenges || this.loading || this.view?.isConnected) return;
        const email = this.app.state.user?.email;
        if (!email) return;
        this.loading = true;
        try {
            const response = await fetch(`https://sigmally.com/api/user/challenge/${encodeURIComponent(email)}`);
            if (!response.ok) return;
            const payload = await response.json();
            if (payload.status !== 'success' || !Array.isArray(payload.data)) return;
            this.render(payload.data);
        } catch (error) {
            this.app.logger.warnOnce('challenges', 'Unable to load daily challenges', error);
        } finally {
            this.loading = false;
        }
    }
    render(challenges) {
        this.challenges = Array.isArray(challenges) ? challenges : [];
        const parent = document.querySelector('.menu-wrapper--stats-mode');
        if (!(parent instanceof HTMLElement)) return;
        this.resources.children.get('challenge-timer')?.dispose();
        if (this.view instanceof HTMLElement) this.view.remove();
        const view = createElement('section', {
            className: 'challenges_deathscreen',
        });
        const title = createElement('span', {
            className: 'challenges-title',
            text: this.message('Daily challenges'),
        });
        const list = createElement('div', { className: 'challenges-col' });
        const pending = this.challenges.filter((challenge) => !challenge.status);
        if (!pending.length) {
            list.append(
                createElement('div', {
                    className: 'challenge-row',
                    text: this.message('All challenges completed.'),
                })
            );
        } else {
            for (const challenge of pending) list.append(this.createRow(challenge));
        }
        const timer = createElement('span', {
            className: 'centerXY new-challenges',
            text:
                this.app.i18n?.message('New challenges in {hours}h {minutes}m {seconds}s', {
                    hours: '00',
                    minutes: '00',
                    seconds: '00',
                }) ?? 'New challenges in 0h 0m 0s',
        });
        view.append(title, list, timer);
        parent.prepend(view);
        this.view = view;
        this.updateTimer();
        const timerScope = this.resources.child('challenge-timer');
        timerScope.interval(() => {
            if (!view.isConnected || this.view !== view) {
                timerScope.dispose();
                return;
            }
            this.updateTimer();
        }, 1_000);
        timerScope.add(() => {
            if (this.view === view) this.view = null;
            view.remove();
        });
    }
    createRow(challenge) {
        const row = createElement('div', { className: 'challenge-row' });
        const goal = challenge.task === 'alive' ? Number(challenge.goal) / 60 : challenge.goal;
        const taskKeys = {
            eaten: 'Eat {goal} food in a game.',
            xp: 'Get {goal} XP in a game.',
            alive: 'Stay alive for {goal} minutes in a game.',
            pos: 'Reach top {goal} on leaderboard.',
        };
        const taskKey = taskKeys[challenge.task];
        const templates = window.shopLocales?.challenge_tab?.tasks ?? {};
        const template = typeof templates[challenge.task] === 'string' ? templates[challenge.task] : `${challenge.task}: %n`;
        row.append(
            createElement('div', {
                className: 'challenge-desc',
                text: taskKey ? this.message(taskKey, { goal }) : template.replace('%n', String(goal)),
            })
        );
        if (challenge.ready) {
            const button = createElement('button', {
                className: 'challenge-collect-secondary',
                attributes: { type: 'button' },
                text: this.message('Collect'),
            });
            this.resources.listen(button, 'click', () => {
                if (typeof button.challenge === 'function') {
                    button.challenge(challenge.task, challenge.status);
                }
                this.resources.timeout(() => row.remove(), 500);
            });
            row.append(button);
        } else {
            row.append(
                createElement('div', {
                    className: 'challenge-best-secondary',
                    text: this.message('Best: {score}', {
                        score: `${Math.round(Number(challenge.best) || 0)}${challenge.task === 'alive' ? 's' : ''}`,
                    }),
                })
            );
        }
        return row;
    }
    updateTimer() {
        const output = this.view?.querySelector('.new-challenges');
        if (!output) return;
        const now = new Date();
        const next = new Date(now);
        next.setHours(24, 0, 0, 0);
        const total = Math.max(0, Math.floor((next.getTime() - now.getTime()) / 1_000));
        const hours = String(Math.floor(total / 3600)).padStart(2, '0');
        const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
        const seconds = String(total % 60).padStart(2, '0');
        output.textContent =
            this.app.i18n?.message('New challenges in {hours}h {minutes}m {seconds}s', { hours, minutes, seconds }) ??
            `New challenges in ${hours}h ${minutes}m ${seconds}s`;
    }
}
// ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
// ~ Menu extensions and host-page enhancements                                        ~
// ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
class SavedNamesController extends FeatureController {
    async mount() {
        this.container = document.querySelector('#savedNames');
        this.input = document.querySelector('#saveNameValue');
        this.button = document.querySelector('#saveName');
        if (!(this.container instanceof HTMLElement) || !(this.input instanceof HTMLInputElement) || !(this.button instanceof HTMLElement))
            return;
        this.resources.listen(this.button, 'click', () => this.add(this.input.value));
        this.resources.listen(this.input, 'keydown', (event) => {
            if (event.key === 'Enter') this.add(this.input.value);
        });
        this.resources.listen(this.container, 'click', (event) => this.handleClick(event));
        this.render();
    }
    add(input) {
        const name = String(input).trim();
        if (!name || this.app.settings.settings.savedNames.includes(name)) return;
        this.app.settingsStore.update((settings) => settings.settings.savedNames.push(name), true);
        this.input.value = '';
        this.render();
    }
    remove(name) {
        const confirmMsg = this.app.i18n?.message
            ? this.app.i18n.message("Are you sure you want to delete the name '{name}'?", { name })
            : `Are you sure you want to delete the name '${name}'?`;
        if (!confirm(confirmMsg)) return;
        this.app.settingsStore.update((settings) => {
            settings.settings.savedNames = settings.settings.savedNames.filter((entry) => entry !== name);
        }, true);
        this.render();
    }
    handleClick(event) {
        const row = event.target instanceof Element ? event.target.closest('[data-saved-name]') : null;
        if (!(row instanceof HTMLElement)) return;
        const name = row.dataset.savedName;
        if (!name) return;
        const remove = event.target instanceof Element ? event.target.closest('[data-remove-name]') : null;
        if (remove) {
            event.stopPropagation();
            this.remove(name);
            return;
        }
        navigator.clipboard
            ?.writeText(name)
            .then(() => {
                const displayName = name.length > 20 ? `${name.slice(0, 20)}...` : name;
                const modal = this.app.features.get('modal');
                const message = this.app.i18n?.message
                    ? this.app.i18n.message('Added the name {displayName} to your clipboard!', { displayName })
                    : `Added the name ${displayName} to your clipboard!`;
                const dialog = modal?.alert(message, 'success');
                const id = dialog?.dataset?.modalId;
                if (id) this.resources.timeout(() => modal?.close(id), 2_000);
            })
            .catch((error) => {
                this.app.logger.warnOnce('saved-name-clipboard', 'Unable to copy a saved name', error);
            });
    }
    render() {
        this.container.replaceChildren();
        for (const name of this.app.settings.settings.savedNames) {
            const row = createElement('div', {
                className: 'NameDiv',
                attributes: { 'data-saved-name': name },
            });
            row.append(
                createElement('span', {
                    className: 'NameLabel',
                    text: name,
                }),
                createElement('button', {
                    className: 'delName',
                    attributes: { type: 'button', 'data-remove-name': '' },
                    text: '×',
                })
            );
            this.container.append(row);
        }
    }
}
/**
 * @typedef {Object} QuickAccessEntry
 * @property {string} token
 * @property {string} label
 * @property {string} section
 * @property {HTMLElement} source
 * @property {HTMLElement|null} panel
 */
class QuickAccessController extends FeatureController {
    constructor(app, name) {
        super(app, name);
        /** @type {Map<string, QuickAccessEntry>} */
        this.catalog = new Map();
        this.mirrors = new Map();
        this.editing = false;
        this.refreshQueued = false;
    }

    message(source, parameters = null) {
        return this.app.i18n?.message(source, parameters) ?? source;
    }

    mount() {
        this.menu = this.app.features.get('menu');
        this.root = this.menu?.root;
        this.container = this.root?.querySelector('#mod_qaccess');
        if (!(this.container instanceof HTMLElement)) return;
        this.buildView();
        this.motion = new OverlayMotion(this.dialog, this.dialog, this.resources);
        this.resources.listen(this.container, 'click', (event) => this.handleClick(event));
        this.resources.listen(this.dialog, 'cancel', (event) => {
            event.preventDefault();
            this.setEditing(false);
        });
        const closeOnEscape = (event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            this.setEditing(false);
        };
        this.resources.listen(this.dialog, 'keydown', closeOnEscape);
        this.resources.listen(this.search, 'input', () => this.renderPicker());
        this.resources.listen(this.search, 'keydown', closeOnEscape);
        this.resources.listen(this.root, 'sigmod:settingchange', () => this.syncMirrors());
        this.resources.listen(document, 'sigmod:languagechange', () => this.syncLocalizedView());
        this.resources.listen(this.root, 'sigmod:tabchange', (event) => {
            if (event.detail?.tabId !== 'mod_home' && this.editing) this.setEditing(false);
            this.refresh();
        });
        for (const type of ['input', 'change']) {
            this.resources.listen(document, type, (event) => {
                if (!this.container.contains(event.target)) this.syncMirrors();
            });
        }
        const observer = new MutationObserver((records) => {
            const changed = records.some((record) => {
                if (this.container.contains(record.target)) return false;
                if (record.attributeName === 'aria-hidden') {
                    if (record.target === this.root && this.root.getAttribute('aria-hidden') === 'true' && this.editing)
                        this.setEditing(false);
                    return false;
                }
                const relevant = (node) =>
                    node instanceof Element &&
                    (node.matches('input, select, option, optgroup, textarea, button, .mod_tab, [data-setting], [data-quick-access]') ||
                        node.querySelector('input, select, textarea, button, [data-setting], [data-quick-access]'));
                return (
                    record.type === 'attributes' ||
                    (record.target instanceof Element && record.target.matches('select, option, optgroup')) ||
                    [...record.addedNodes, ...record.removedNodes].some(relevant)
                );
            });
            if (!changed || this.refreshQueued) return;
            this.refreshQueued = true;
            queueMicrotask(() => {
                this.refreshQueued = false;
                if (!this.resources.disposed) this.refresh();
            });
        });
        this.resources.observe(observer, this.root, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['disabled', 'data-setting', 'data-quick-access', 'aria-hidden'],
        });
        this.resources.add(() => {
            if (this.dialog.open) this.dialog.close();
            this.container.replaceChildren();
        });
        this.refresh();
    }

    syncLocalizedView() {
        if (!(this.container instanceof HTMLElement)) return;
        this.customize.textContent = this.message(this.editing ? 'Done' : 'Customize');
        this.dialog.setAttribute('aria-label', this.message('Customize Quick Access'));
        this.search.placeholder = this.message('Find settings, key bindings, tools or pages…');
        this.search.setAttribute('aria-label', this.message('Search Quick Access items'));
        this.renderFavorites();
        if (this.editing) this.renderPicker();
    }

    button(text, action, token = '') {
        return createElement('button', {
            className: 'qa-button',
            text: this.message(text),
            attributes: {
                type: 'button',
                'data-qa-action': action,
                'data-qa-token': token,
            },
        });
    }

    buildView() {
        const toolbar = (this.toolbar = createElement('div', {
            className: 'qa-toolbar',
        }));
        this.count = createElement('span', { className: 'qa-muted' });
        this.customize = this.button('Customize', 'customize');
        this.customize.setAttribute('aria-expanded', 'false');
        this.customize.setAttribute('aria-haspopup', 'dialog');
        this.customize.setAttribute('aria-controls', 'sigmod-quick-picker');
        toolbar.append(this.count, this.customize);
        this.list = createElement('div', { className: 'qa-favorites' });
        this.editor = createElement('div', {
            className: 'qa-editor',
            attributes: { id: 'sigmod-quick-picker' },
        });
        this.editor.hidden = true;
        this.dialog = createElement('dialog', {
            className: 'qa-dialog',
            attributes: {
                'aria-label': this.message('Customize Quick Access'),
            },
        });
        this.search = createElement('input', {
            className: 'qa-search',
            attributes: {
                type: 'search',
                placeholder: this.message('Find settings, key bindings, tools or pages…'),
                'aria-label': this.message('Search Quick Access items'),
                autocomplete: 'off',
            },
        });
        this.results = createElement('div', { className: 'qa-results' });
        this.resultStatus = createElement('span', {
            className: 'qa-muted',
            attributes: { role: 'status' },
        });
        this.editor.append(
            createElement('p', {
                className: 'qa-hint',
                text: this.message(
                    'Add anything you use often. Reorder your favorites above. Editors and tools open in their original tab.'
                ),
            }),
            this.search,
            this.resultStatus,
            this.results
        );
        this.container.replaceChildren(toolbar, this.list, this.editor, this.dialog);
    }

    labelFor(control) {
        if (control.id === 'instant-split-amount') return 'Instant split count';
        if (control.id === 'saveNameValue') return 'Saved name';
        const explicit = control.dataset.quickLabel || control.dataset.label || control.getAttribute('aria-label');
        if (explicit) return explicit.trim();
        const associated = control.labels?.[0]?.textContent?.trim();
        if (associated) return associated;
        const row = control.closest('.macroRow, .stats-line') || control.closest('.justify-sb, .setting-card-wrapper, label');
        const label = row?.querySelector('.setting-card-name, .text, span')?.textContent?.trim();
        if (label && label.length < 100) return label;
        const text = control instanceof HTMLButtonElement ? control.textContent?.trim() : '';
        if (text && text !== '…' && text !== '...') return text;
        return String(control.dataset.setting || control.id || 'Setting')
            .split('.')
            .at(-1)
            .replace(/([a-z])([A-Z])/g, '$1 $2')
            .replace(/[-_]/g, ' ');
    }

    discover() {
        const catalog = new Map();
        const add = (entry) => {
            if (entry.token && !catalog.has(entry.token)) catalog.set(entry.token, entry);
        };
        const panels = this.menu.getTabPanels();
        for (const panel of panels) {
            if (['mod_home', 'mod_category'].includes(panel.id)) continue;
            const external = !panel.matches('[data-mod-panel]');
            const panelKey = panel.id || 'external-' + panels.filter((item) => !item.matches('[data-mod-panel]')).indexOf(panel);
            const meta = this.menu.getNavigationTabMeta?.(panel.id);
            const extRecord = panel.dataset.extensionId ? this.menu.otherExtensions?.get(panel.dataset.extensionId) : null;
            const section =
                extRecord?.name ||
                meta?.title ||
                panel.getAttribute('aria-label') ||
                (external
                    ? panel.id?.includes('sigfix')
                        ? 'Sig Fixes'
                        : 'Extension'
                    : panel.id.replace(/^mod_/, '').replace(/[-_]/g, ' '));
            add({
                token: 'panel:' + panelKey,
                label: section,
                section: 'Pages',
                source: panel,
                panel,
            });
            if (external) {
                // SigFixes uses repeated IDs and private listeners; open its original rows.
                for (const source of panel.querySelectorAll('.modRowItems')) {
                    const label = source
                        .querySelector(':scope > span')
                        ?.textContent?.replace(/^\s*\(\?\)\s*/, '')
                        .trim();
                    if (label)
                        add({
                            token: 'external:' + panelKey + ':' + label,
                            label,
                            section,
                            source,
                            panel,
                        });
                }
                continue;
            }
            for (const source of panel.querySelectorAll('input, select, textarea, button[id], [data-quick-access]')) {
                if (!(source instanceof HTMLElement) || this.container.contains(source)) continue;
                if (source.closest('.qa-editor, .home-search-wrap')) continue;
                if (source.closest('[data-quick-access-exclude]')) continue;
                const input = source instanceof HTMLInputElement;
                if (input && ['password', 'hidden', 'file', 'submit', 'button', 'search'].includes(source.type)) continue;
                if (source.closest('[autocomplete="current-password"], [autocomplete="new-password"]')) continue;
                if (
                    source instanceof HTMLButtonElement &&
                    (source.type === 'submit' ||
                        source.matches('.mod_nav_btn, .closeBtn, .resetButton') ||
                        /(?:^|[-_])(close|reset|delete|remove|logout|login|signout)/i.test(source.id) ||
                        /^(delete|reset|remove|log out|sign out)\b/i.test(source.textContent.trim()))
                )
                    continue;
                const path = source.dataset.setting;
                const token = source.dataset.quickAccess || (path ? 'setting:' + path : source.id ? 'control:' + source.id : '');
                if (!token) continue;

                const hostId = {
                    'mod-showNames': 'showNames',
                    'mod-showSkins': 'showSkins',
                }[source.id];
                if (hostId) continue;
                add({
                    token,
                    label: this.labelFor(source),
                    section,
                    source,
                    panel,
                });
            }
        }
        for (const source of document.querySelectorAll('.checkbox-grid input[id], .checkbox-grid select[id]')) {
            if (!(source instanceof HTMLInputElement || source instanceof HTMLSelectElement)) continue;
            if (source instanceof HTMLInputElement && source.type !== 'checkbox') continue;
            if (source.id === 'showChat' || source.id === 'darkTheme' || source.id === 'showFood') continue;
            const labels = {
                showNames: 'Names',
                showSkins: 'Skins',
                showMass: 'Mass',
                showMinimap: 'Minimap',
                showBorder: 'Border',
                showGrid: 'Grid',
                moreZoom: 'Zoomout',
                jellyPhysics: 'Jelly Physics',
                showClanmates: 'Show clanmates',
                showLeaderboard: 'Leaderboard',
                showPosition: 'Position',
                autoRespawn: 'Auto Respawn',
                autoClaimCoins: 'Auto claim coins',
            };
            add({
                token: 'host:' + source.id,
                label: labels[source.id] || this.labelFor(source),
                section: 'Sigmally',
                source,
                panel: null,
            });
        }

        for (const [id, label] of [
            ['mapColor', 'Map color'],
            ['borderColor', 'Border color'],
            ['foodColor', 'Food color'],
            ['cellColor', 'Cell color'],
            ['font-select-container', 'Font'],
            ['nameColor', 'Name color'],
            ['gradientNameColor1', 'Name gradient left'],
            ['gradientNameColor2', 'Name gradient right'],
        ]) {
            const source = this.root.querySelector('#' + CSS.escape(id));
            if (!source) continue;
            const panel = source.closest('.mod_tab');
            const section = this.menu.getNavigationTabMeta?.(panel?.id)?.title || 'Appearance';
            const existing = [...catalog.values()].find((entry) => entry.source === source);
            if (existing) existing.label = label;
            else {
                add({
                    token: 'control:' + id,
                    label,
                    section,
                    source,
                    panel,
                });
            }
        }
        return catalog;
    }

    refresh() {
        const next = this.discover();
        const changed =
            next.size !== this.catalog.size ||
            [...next].some(([token, entry]) => {
                const previous = this.catalog.get(token);
                return !previous || previous.source !== entry.source || previous.label !== entry.label;
            });
        this.catalog = next;
        if (changed || !this.rowsScope) this.renderFavorites();
        else this.syncMirrors();
        if (this.editing) this.renderPicker();
    }

    directControl(source) {
        if (source instanceof HTMLSelectElement) return !source.multiple;
        if (source instanceof HTMLTextAreaElement) return true;
        return (
            source instanceof HTMLInputElement &&
            !source.classList.contains('keybinding') &&
            ['checkbox', 'range', 'number', 'text', 'url', 'email'].includes(source.type)
        );
    }

    renderFavorites() {
        this.rowsScope?.dispose();
        this.rowsScope = this.resources.child('quick-access-rows');
        this.mirrors.clear();
        this.list.replaceChildren();
        const tokens = this.app.settings.settings.quickAccess;
        this.count.textContent = this.message(tokens.length === 1 ? '{count} favorite' : '{count} favorites', {
            count: tokens.length,
        });
        tokens.forEach((token, index) => {
            const entry = this.catalog.get(token);
            const label = entry?.label || token.replace(/^[^:]+:/, '');
            const localizedLabel = this.message(label);
            const localizedSection = this.message(entry?.section || 'Not available');
            const row = createElement('div', {
                className: 'qa-row',
                attributes: { 'data-qa-row': token },
            });
            const identity = createElement('div', {
                className: 'qa-identity',
            });
            identity.title = entry ? localizedLabel + ' — ' + localizedSection : localizedLabel;
            identity.append(
                createElement('span', {
                    className: 'qa-label',
                    text: localizedLabel,
                }),
                createElement('span', {
                    className: entry ? 'qa-muted qa-section' : 'qa-muted',
                    text: entry ? localizedSection : this.message('Not available — kept for when this control returns'),
                })
            );
            row.append(identity);
            if (entry && this.directControl(entry.source)) {
                const source = entry.source;
                const mirror = createElement(source.localName, {
                    className: source.type === 'range' ? 'modSlider qa-control' : 'qa-control',
                    attributes: { 'aria-label': localizedLabel },
                });
                if (mirror instanceof HTMLInputElement) mirror.type = source.type;
                for (const attribute of ['min', 'max', 'step', 'maxlength', 'placeholder', 'rows', 'readonly']) {
                    if (source.hasAttribute(attribute)) mirror.setAttribute(attribute, source.getAttribute(attribute));
                }
                const output = createElement('span', {
                    className: 'qa-value',
                });
                const control = createElement('div', {
                    className: 'qa-control-wrap',
                });
                control.append(mirror);
                if (source.type === 'range') control.append(output);
                row.append(control);
                this.mirrors.set(token, {
                    mirror,
                    output,
                    source,
                    optionsMarkup: null,
                });
                const forward = (event) => {
                    // Do not clone listeners or write settings twice: reuse the real control's handler.
                    if (!source.isConnected || source.matches(':disabled')) return;
                    if (source.type === 'checkbox') {
                        if (source.checked !== mirror.checked) source.click();
                    } else {
                        source.value = mirror.value;
                        source.dispatchEvent(new Event(event.type, { bubbles: true }));
                    }
                    this.syncMirrors();
                };
                this.rowsScope.listen(mirror, 'change', forward);
                if (source.type !== 'checkbox' && !(source instanceof HTMLSelectElement)) {
                    this.rowsScope.listen(mirror, 'input', forward);
                }
            } else if (entry) {
                const keybinding = entry.source.classList.contains('keybinding') || entry.source.querySelector('.keybinding');
                const open = this.button(keybinding ? 'Edit key' : 'Open', 'open', token);
                open.setAttribute('aria-label', this.message('Open {label}', { label: localizedLabel }));
                row.append(open);
            }
            const actions = createElement('div', {
                className: 'qa-row-actions',
            });
            actions.hidden = !this.editing;
            for (const [text, action, description, disabled] of [
                ['↑', 'up', 'Move {label} up', index === 0],
                ['↓', 'down', 'Move {label} down', index === tokens.length - 1],
                ['×', 'remove', 'Remove {label}', false],
            ]) {
                const button = this.button(text, action, token);
                const localizedDescription = this.message(description, {
                    label: localizedLabel,
                });
                button.setAttribute('aria-label', localizedDescription);
                button.title = localizedDescription;
                button.disabled = disabled;
                actions.append(button);
            }
            row.append(actions);
            this.list.append(row);
        });
        if (!tokens.length)
            this.list.append(
                createElement('p', {
                    className: 'qa-hint',
                    text: this.message('Your shortcuts live here. Choose Customize to add your first favorite.'),
                })
            );
        this.syncMirrors();
    }

    syncMirrors() {
        for (const item of this.mirrors.values()) {
            const { source, mirror, output } = item;
            mirror.disabled = source.matches(':disabled') || !source.isConnected;
            if (source instanceof HTMLSelectElement && item.optionsMarkup !== source.innerHTML) {
                item.optionsMarkup = source.innerHTML;
                mirror.replaceChildren(...[...source.children].map((option) => option.cloneNode(true)));
                for (const node of mirror.querySelectorAll('[id]')) node.removeAttribute('id');
            }
            if (source.type === 'checkbox') mirror.checked = source.checked;
            else if (source.type === 'range' || source instanceof HTMLSelectElement || document.activeElement !== mirror)
                mirror.value = source.value;
            if (source.type === 'range') output.textContent = source.value;
        }
    }

    renderPicker() {
        const query = this.search.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
        const pinned = new Set(this.app.settings.settings.quickAccess);
        const entries = [...this.catalog.values()]
            .filter((entry) => {
                const text = (entry.label + ' ' + entry.section + ' ' + entry.token).toLocaleLowerCase();
                return query.every((word) => text.includes(word));
            })
            .sort((a, b) => a.section.localeCompare(b.section) || a.label.localeCompare(b.label));
        this.results.replaceChildren();
        this.resultStatus.textContent = this.message('{count} available items', { count: entries.length });
        for (const entry of entries) {
            const button = this.button('', 'toggle', entry.token);
            button.classList.add('qa-result');
            button.setAttribute('aria-pressed', String(pinned.has(entry.token)));
            const localizedLabel = this.message(entry.label);
            const localizedSection = this.message(entry.section);
            button.setAttribute(
                'aria-label',
                this.message(pinned.has(entry.token) ? 'Remove {label} ({section})' : 'Add {label} ({section})', {
                    label: localizedLabel,
                    section: localizedSection,
                })
            );
            button.append(
                createElement('span', {
                    className: 'qa-result-label',
                    text: localizedLabel,
                }),
                createElement('span', {
                    className: 'qa-muted',
                    text: localizedSection,
                }),
                createElement('span', {
                    text: this.message(pinned.has(entry.token) ? 'Added' : '+ Add'),
                })
            );
            this.results.append(button);
        }
        if (!entries.length)
            this.results.append(
                createElement('p', {
                    className: 'qa-hint',
                    text: this.message('No matching settings or pages.'),
                })
            );
    }

    setEditing(editing, immediate = false, afterClose = () => {}) {
        if (editing === this.editing && !immediate) return;
        this.editing = editing;
        this.customize.setAttribute('aria-expanded', String(editing));
        if (editing) {
            this.dialog.inert = false;
            this.editor.hidden = false;
            this.customize.textContent = this.message('Done');
            for (const actions of this.list.querySelectorAll('.qa-row-actions')) actions.hidden = false;
            this.dialog.append(this.toolbar, this.list, this.editor);
            if (!this.dialog.open) this.dialog.showModal();
            this.refresh();
            this.motion.play(true);
            this.search.focus();
        } else {
            const finish = () => {
                if (this.dialog.open) this.dialog.close();
                this.dialog.inert = false;
                this.editor.hidden = true;
                this.customize.textContent = this.message('Customize');
                for (const actions of this.list.querySelectorAll('.qa-row-actions')) actions.hidden = true;
                this.container.prepend(this.toolbar, this.list, this.editor);
                this.customize.focus();
                afterClose();
            };
            this.dialog.inert = true;
            if (immediate) {
                this.motion.cancel();
                finish();
            } else this.motion.play(false, finish);
        }
    }

    handleClick(event) {
        const button = event.target instanceof Element ? event.target.closest('[data-qa-action]') : null;
        if (!(button instanceof HTMLButtonElement) || !this.container.contains(button)) return;
        const { qaAction: action, qaToken: token } = button.dataset;
        if (action === 'customize') {
            this.setEditing(!this.editing);
            return;
        }
        if (action === 'open') {
            this.reveal(token);
            return;
        }
        const tokens = [...this.app.settings.settings.quickAccess];
        const index = tokens.indexOf(token);
        if (action === 'toggle') {
            if (index >= 0) tokens.splice(index, 1);
            else if (this.catalog.has(token)) tokens.push(token);
        } else if (action === 'remove' && index >= 0) tokens.splice(index, 1);
        else if (['up', 'down'].includes(action) && index >= 0) {
            const next = index + (action === 'up' ? -1 : 1);
            if (next < 0 || next >= tokens.length) return;
            [tokens[index], tokens[next]] = [tokens[next], tokens[index]];
        } else return;
        this.app.settingsStore.set('settings.quickAccess', tokens, true);
        this.renderFavorites();
        if (this.editing) this.renderPicker();
        const selector =
            action === 'toggle'
                ? '[data-qa-action="toggle"][data-qa-token="' + CSS.escape(token) + '"]'
                : '[data-qa-row="' + CSS.escape(token) + '"] button:not(:disabled)';
        (this.container.querySelector(selector) || this.customize).focus();
    }

    reveal(token) {
        const entry = this.catalog.get(token);
        if (!entry?.source.isConnected || !entry.panel) return;
        if (this.editing) {
            this.setEditing(false, false, () => this.reveal(token));
            return;
        }
        if (entry.panel.matches('[data-mod-panel]')) this.menu.openTab(entry.panel.id, true, false);
        else {
            this.menu.externalTabActive = true;
            this.menu.activeCategory = null;
            this.menu.updateCategoryActiveState();
            const panels = this.menu.getTabPanels().filter((panel) => !panel.matches('[data-mod-panel]'));
            const extRecord = entry.panel.dataset.extensionId ? this.menu.otherExtensions?.get(entry.panel.dataset.extensionId) : null;
            const buttons = this.root.querySelectorAll(
                '[data-nav-other-extensions-slot] .mod_nav_btn, [data-nav-external-slot] .mod_nav_btn'
            );
            this.menu.switchTabPanel(entry.panel, extRecord?.button || buttons[panels.indexOf(entry.panel)] || null, false);
        }
        const parameters = entry.source.closest('.setting-parameters');
        if (parameters instanceof HTMLElement) parameters.style.display = 'block';
        this.resources.children.get('quick-access-reveal')?.dispose();
        const scope = this.resources.child('quick-access-reveal');
        scope.frame(() => {
            if (!entry.source.isConnected) {
                scope.dispose();
                return;
            }
            entry.source.scrollIntoView({
                block: 'center',
                behavior: 'auto',
            });
            if (entry.source instanceof HTMLButtonElement && entry.source.matches('.select-btn')) entry.source.click();
            else {
                const externalKeybind =
                    !entry.panel.matches('[data-mod-panel]') && entry.source.querySelector('.keybinding:not([data-setting])');
                const focus = entry.source.matches('input, select, textarea, button')
                    ? entry.source
                    : entry.source.querySelector('input:not([type="hidden"]), select, textarea, button');
                // Leave SigFixes unfocused so its first click starts recording without assigning Mouse 1.
                if (!externalKeybind) focus?.focus({ preventScroll: true });
            }
            scope.dispose();
        });
    }
}

class MainMenuController extends FeatureController {
    async mount() {
        this.mountShopPopupPreference();
        const grid = await this.app.readiness.waitFor(SELECTORS.settingsGrid, 5_000).catch(() => null);
        if (grid instanceof HTMLElement) this.mountHostSettings(grid);
        this.smallMods();
        this.mountClientPing();
        this.replaceDiscordLink();
        const nickname = document.querySelector(SELECTORS.nickname);
        if (nickname instanceof HTMLInputElement) {
            const originalType = nickname.getAttribute('type');
            const originalMaxLength = nickname.getAttribute('maxlength');
            nickname.maxLength = 50;
            nickname.type = 'text';
            this.resources.add(() => {
                if (originalType === null) nickname.removeAttribute('type');
                else nickname.setAttribute('type', originalType);
                if (originalMaxLength === null) nickname.removeAttribute('maxlength');
                else nickname.setAttribute('maxlength', originalMaxLength);
            });
        }
        const gameMode = document.querySelector(SELECTORS.gameMode);
        if (gameMode instanceof HTMLSelectElement) {
            this.resources.listen(gameMode, 'change', () => {
                const party = this.app.features.get('party');
                party?.resetPartyState();
                this.app.backend.send('server-changed', getGameMode());
                party?.publishScore();
                party?.publishPosition();
                party?.publishMemberStatus();
                document.querySelector('#mod-messages')?.replaceChildren();
            });
        }
        const signOut = document.querySelector('#signOutBtn');
        if (signOut instanceof HTMLElement) {
            this.resources.listen(signOut, 'click', () => {
                this.app.state.user = null;
                if (isObject(window.gameSettings)) window.gameSettings.user = null;
            });
        }
    }
    mountShopPopupPreference() {
        const style = createElement('style', {
            attributes: { 'data-sigmod-shop-popup': '' },
        });
        const sync = () => {
            style.textContent = this.app.settings.settings.removeShopPopup ? '#shop-popup { display: none !important; }' : '';
        };
        sync();
        (document.head || document.documentElement).append(style);
        this.resources.add(() => style.remove());
        this.resources.add(
            this.app.settingsStore.onChange((path) => {
                if (!path || path === 'settings.removeShopPopup') sync();
            })
        );
    }
    replaceDiscordLink() {
        const menu = document.querySelector(SELECTORS.menuContent);
        if (!(menu instanceof HTMLElement)) return;

        const original = menu.querySelector('#discord_link');
        if (!(original instanceof HTMLElement)) return;
        original.setAttribute('href', 'https://discord.gg/QyUhvUC8AD');

        this.app.features.get('themes')?.applyVisibility();
    }
    smallMods() {
        this.fixTitle();
        this.styleTopUsers();
        this.trackMouse();
        this.redirectOwnedSkins();
        this.handlePasswordUrl();
    }
    mountClientPing() {
        const menu = document.querySelector('.mod_menu');
        if (!(menu instanceof HTMLElement) || menu.querySelector('#clientPing')) return;
        const ping = createElement('span', {
            attributes: { id: 'clientPing' },
            text:
                this.app.i18n?.message('Client Ping: {ping}ms', {
                    ping: 0,
                }) ?? 'Client Ping: 0ms',
        });
        menu.append(ping);
        this.resources.add(() => ping.remove());
        this.resources.add(
            this.app.backend.on('ping', () => {
                const latency = this.app.state.backend.latency;
                if (Number.isFinite(latency))
                    ping.textContent =
                        this.app.i18n?.message('Client Ping: {ping}ms', {
                            ping: Math.round(latency),
                        }) ?? `Client Ping: ${Math.round(latency)}ms`;
            })
        );
    }
    fixTitle() {
        const gameTitle = document.querySelector('#title');
        if (!(gameTitle instanceof HTMLElement)) return;
        const newTitle = createElement('div', {
            className: 'sigmod-title',
        });
        newTitle.append(
            createElement('h1', {
                attributes: { id: 'title' },
                text: 'Sigmally',
            }),
            createElement('span', {
                attributes: { id: 'bycursed' },
                text: `SigMod v${BUILD.release} by `,
            })
        );
        const authorLink = createElement('a', {
            attributes: {
                href: 'https://www.youtube.com/@sigmallyCursed/',
                target: '_blank',
                rel: 'noopener noreferrer',
            },
            text: 'Cursed',
        });
        newTitle.querySelector('#bycursed')?.append(authorLink);
        this.resources.add(() => {
            if (newTitle.isConnected) newTitle.replaceWith(gameTitle);
        });
        gameTitle.replaceWith(newTitle);
    }
    styleTopUsers() {
        const topUsersInner = document.querySelector('.top-users__inner');
        if (!(topUsersInner instanceof HTMLElement)) return;
        topUsersInner.classList.add('scroll');
        topUsersInner.style.border = 'none';
        this.resources.add(() => {
            topUsersInner.classList.remove('scroll');
            topUsersInner.style.border = '';
        });
    }
    trackMouse() {
        let trackerScope = null;
        let trackerElement = null;
        let mouseFrame = 0;
        let pendingPosition = null;
        const stop = () => {
            trackerScope?.dispose();
            trackerScope = null;
            trackerElement = null;
            pendingPosition = null;
            if (mouseFrame) cancelAnimationFrame(mouseFrame);
            mouseFrame = 0;
        };
        const sync = () => {
            const enabled = Boolean(this.app.settings.settings.mouseTracker);
            if (!enabled) {
                stop();
                return;
            }
            const playing = Boolean(this.app.host.adapter?.snapshot?.().playing);
            const nextElement = playing ? document.querySelector('.mouseTracker') : null;
            if (!(nextElement instanceof HTMLElement)) {
                stop();
                return;
            }
            if (trackerScope && trackerElement === nextElement) return;
            stop();
            trackerElement = nextElement;
            trackerScope = this.resources.child(`mouse-tracker-${Date.now()}`);
            trackerScope.listen(
                document,
                'mousemove',
                (event) => {
                    if (!trackerElement?.isConnected) return;
                    pendingPosition = {
                        x: Math.round(event.clientX + window.scrollX),
                        y: Math.round(event.clientY + window.scrollY),
                    };
                    if (mouseFrame) return;
                    mouseFrame = requestAnimationFrame(() => {
                        mouseFrame = 0;
                        if (!trackerElement?.isConnected || !pendingPosition) return;
                        trackerElement.textContent = `X: ${pendingPosition.x}; Y: ${pendingPosition.y}`;
                        pendingPosition = null;
                    });
                },
                { passive: true }
            );
        };
        sync();
        this.resources.interval(sync, 250);
        this.resources.add(stop);
    }
    redirectOwnedSkins() {
        const original = Element.prototype.openTab;
        const self = this;
        Element.prototype.openTab = function (tab) {
            if (tab === 'skins') {
                self.resources.timeout(() => {
                    Element.prototype.changeTab('owned');
                }, 100);
            }
            return original.apply(this, arguments);
        };
        this.resources.add(() => {
            Element.prototype.openTab = original;
        });
    }
    handlePasswordUrl() {
        if (!location.search.includes('password')) return;
        const passwordField = document.querySelector('#password');
        if (!(passwordField instanceof HTMLInputElement)) return;
        passwordField.style.display = 'none';
        const password = new URLSearchParams(location.search).get('password')?.split('/')[0] || '';
        passwordField.value = password;
        const play = document.querySelector(SELECTORS.play);
        if (!(play instanceof HTMLButtonElement) || window.sigfix) return;
        this.resources.listen(play, 'click', () => {
            const waitForConnection = () =>
                new Promise((resolve) => {
                    const host = this.app.host;
                    if (host?.adapter?.connected) return resolve();
                    let interval = null;
                    let timeout = null;
                    const finish = () => {
                        if (interval) clearInterval(interval);
                        if (timeout) clearTimeout(timeout);
                        resolve();
                    };
                    interval = this.resources.interval(() => {
                        if (host?.adapter?.connected) finish();
                    }, 50);
                    timeout = this.resources.timeout(finish, 5000);
                });
            waitForConnection()
                .then(() => {
                    return new Promise((resolve) => {
                        this.resources.timeout(resolve, 500);
                    });
                })
                .then(() => {
                    const gameSettings = readLocalJson(STORAGE.gameSettings, {});
                    const user = isObject(window.gameSettings?.user) ? window.gameSettings.user : {};
                    const payload = {
                        name: gameSettings.nick || document.querySelector(SELECTORS.nickname)?.value || '',
                        skin: gameSettings.skin || '',
                        token: user.token || '',
                        clan: user.clan || '',
                        sub: user.subscription > 0,
                        showClanmates: true,
                        password: password || '',
                    };
                    this.app.host.adapter?.sendPlay?.(payload);
                    const errormodal = document.querySelector('#errormodal');
                    if (!(errormodal instanceof HTMLElement)) return;
                    const interval = this.resources.interval(() => {
                        if (errormodal.style.display !== 'none') errormodal.style.display = 'none';
                    }, 100);
                    this.resources.timeout(() => clearInterval(interval), 1000);
                });
        });
    }
    mountHostSettings(grid) {
        const entries = [
            ['showNames', 'Names', true],
            ['showSkins', 'Skins', true],
            ['showMass', 'Mass', false],
            ['showLeaderboard', 'Leaderboard', true],
            ['autoRespawn', 'Auto Respawn', this.app.settings.settings.autoRespawn],
            ['autoClaimCoins', 'Auto claim coins', this.app.settings.settings.autoClaimCoins],
            ['showPosition', 'Position', false],
            ['moreZoom', 'Zoomout', false],
        ];
        const hostSettings = readLocalJson(STORAGE.gameSettings, {});
        for (const [id, labelText, fallback] of entries) {
            let input = document.getElementById(id);
            if (!(input instanceof HTMLInputElement)) {
                input = createElement('input', {
                    attributes: { id, type: 'checkbox' },
                });
                const label = createElement('label', {
                    text: labelText,
                    attributes: { for: id },
                });
                grid.append(input, label);
                this.resources.add(() => {
                    input.remove();
                    label.remove();
                });
            }
            if (id === 'showLeaderboard') {
                input.checked = this.app.settings.game[id];
                this.resources.listen(input, 'change', () => {
                    this.app.settingsStore.set(`game.${id}`, input.checked, true);
                });
                this.resources.listen(document, 'sigmod:settingchange', () => {
                    input.checked = this.app.settings.game[id];
                });
            } else if (id === 'autoRespawn' || id === 'autoClaimCoins') {
                input.checked = Boolean(this.app.settings.settings[id]);
                this.resources.listen(input, 'change', () => {
                    this.app.settingsStore.set(`settings.${id}`, input.checked, true);
                });
            } else {
                input.checked = typeof hostSettings[id] === 'boolean' ? hostSettings[id] : fallback;
                if (id === 'moreZoom' && window.sigfix?.aux?.settings) {
                    window.sigfix.aux.settings.zoomout = input.checked;
                }
                this.resources.listen(input, 'change', () => {
                    const settings = readLocalJson(STORAGE.gameSettings, {});
                    settings[id] = input.checked;
                    if (id === 'moreZoom' && window.sigfix?.aux?.settings) {
                        window.sigfix.aux.settings.zoomout = input.checked;
                    }
                    if (!writeLocalJson(STORAGE.gameSettings, settings)) {
                        this.app.logger.warnOnce(`host-setting-${id}`, `Unable to save ${id}`);
                    }
                });
            }
        }
    }
}
// ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
// ~ Smart Ping System                                                                 ~
// ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
class SmartPingController extends FeatureController {
    constructor(app, name) {
        super(app, name);
        this.activePings = new Map();
        this.wheelOpen = false;
        this.pingSource = null;
        this.lastPingTime = 0;
        this.lastCancelTime = 0;
        this.wheelElement = null;
        this.wheelSlices = [];
        this.pointerPosition = { x: 0, y: 0 };
        this.wheelCenter = { x: 0, y: 0 };

        this.pingTypes = [
            { id: 'default', name: 'Ping', icon: 'mapPin', color: '#f1c40f' },
            { id: 'danger', name: 'Danger', icon: 'warning', color: '#ff3b3b' },
            { id: 'attack', name: 'Attack', icon: 'sword', color: '#ffa500' },
            { id: 'virus', name: 'Shoot Virus', icon: 'crosshair', color: '#4CAF50' },
            { id: 'defend', name: 'Defend', icon: 'shield', color: '#2196F3' },
        ];
        this.hoveredPing = null;
        this.cachedCam = { x: 0, y: 0, scale: 0 };
    }

    async mount() {
        const style = createElement('style', {
            attributes: { 'data-sigmod-smart-ping': BUILD.release },
        });
        style.textContent = `
            .ping-wheel-container {
                position: fixed !important;
                pointer-events: none !important;
                z-index: 2147483647 !important;
                width: 200px !important;
                height: 200px !important;
                margin-left: -100px !important;
                margin-top: -100px !important;
                background: rgba(14, 14, 17, 0.75) !important;
                backdrop-filter: blur(6px) !important;
                -webkit-backdrop-filter: blur(6px) !important;
                border: 1px solid rgba(255, 255, 255, 0.1) !important;
                border-radius: 50% !important;
                display: flex !important;
                justify-content: center !important;
                align-items: center !important;
                animation: sigmod-ping-wheel-pop 0.15s cubic-bezier(0.175, 0.885, 0.32, 1.275) forwards !important;
                transform-origin: center !important;
                user-select: none !important;
            }
            @keyframes sigmod-ping-wheel-pop {
                0% { transform: scale(0.7); opacity: 0; }
                100% { transform: scale(1); opacity: 1; }
            }
            .ping-wheel-slice {
                position: absolute !important;
                top: 50% !important;
                left: 50% !important;
                width: 58px !important;
                height: 58px !important;
                margin-left: -29px !important;
                margin-top: -29px !important;
                background: rgba(255, 255, 255, 0.05) !important;
                border: 1px solid rgba(255, 255, 255, 0.08) !important;
                border-radius: 50% !important;
                display: flex !important;
                flex-direction: column !important;
                justify-content: center !important;
                align-items: center !important;
                text-align: center !important;
                gap: 2px !important;
                transition: transform 0.12s ease-out, background 0.12s ease-out, border-color 0.12s ease-out !important;
                color: rgba(255, 255, 255, 0.8) !important;
                font-size: 11px !important;
                font-weight: 700 !important;
                line-height: 1 !important;
                box-sizing: border-box !important;
            }
            .ping-wheel-slice.center-slice {
                width: 48px !important;
                height: 48px !important;
                margin-left: -24px !important;
                margin-top: -24px !important;
            }
            .ping-wheel-slice.active {
                background: rgba(255, 255, 255, 0.22) !important;
                border-color: var(--ping-color, #fff) !important;
                color: #fff !important;
                transform: translate(var(--tx), var(--ty)) scale(1.18) !important;
                box-shadow: 0 0 12px var(--ping-color, rgba(255, 255, 255, 0.5)) !important;
                z-index: 2 !important;
            }
            .ping-wheel-icon {
                width: 22px !important;
                height: 22px !important;
                display: flex !important;
                justify-content: center !important;
                align-items: center !important;
            }
            .ping-wheel-icon svg {
                width: 18px !important;
                height: 18px !important;
            }
            .world-ping-marker {
                position: fixed !important;
                top: 0 !important;
                left: 0 !important;
                pointer-events: none !important;
                z-index: 2147483640 !important;
                width: 36px !important;
                height: 36px !important;
                margin-left: -18px !important;
                margin-top: -36px !important;
                display: flex !important;
                justify-content: center !important;
                align-items: center !important;
                user-select: none !important;
                will-change: transform !important;
            }
            .world-ping-animator {
                display: flex !important;
                justify-content: center !important;
                align-items: center !important;
                width: 32px !important;
                height: 32px !important;
                background: rgba(15, 15, 15, 0.9) !important;
                border: 2px solid currentColor !important;
                border-radius: 50% !important;
                filter: drop-shadow(0 0 8px currentColor) drop-shadow(0 2px 4px rgba(0, 0, 0, 0.8)) !important;
                animation: sigmod-ping-bounce 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275) forwards !important;
            }
            .world-ping-icon {
                width: 20px !important;
                height: 20px !important;
                display: flex !important;
                justify-content: center !important;
                align-items: center !important;
            }
            .world-ping-icon svg {
                width: 18px !important;
                height: 18px !important;
            }
            .world-ping-badge {
                position: absolute !important;
                top: -6px !important;
                right: -6px !important;
                color: #1a1a1a !important;
                font-size: 11px !important;
                font-weight: 900 !important;
                width: 16px !important;
                height: 16px !important;
                border-radius: 50% !important;
                display: flex !important;
                justify-content: center !important;
                align-items: center !important;
                border: 2px solid rgba(15, 15, 15, 0.9) !important;
            }
            .world-ping-marker.is-offscreen {
                margin-top: -18px !important;
            }
            .world-ping-marker.is-offscreen .world-ping-icon {
                transform: rotate(var(--arrow-angle, 0deg)) !important;
            }
            .world-ping-marker.is-offscreen .world-ping-icon svg {
                display: none !important;
            }
            .world-ping-marker.is-offscreen .world-ping-icon::before {
                content: '' !important;
                display: block !important;
                width: 0 !important;
                height: 0 !important;
                border-top: 8px solid transparent !important;
                border-bottom: 8px solid transparent !important;
                border-left: 12px solid currentColor !important;
            }
            @keyframes sigmod-ping-bounce {
                0% { transform: scale(0); opacity: 0; }
                80% { transform: scale(1.2); opacity: 1; }
                100% { transform: scale(1); opacity: 1; }
            }
        `;
        (document.head || document.documentElement).append(style);
        this.resources.add(() => style.remove());

        const onMove = (event) => {
            this.pointerPosition.x = event.clientX;
            this.pointerPosition.y = event.clientY;
            if (this.wheelOpen) this.updateWheelHover();
        };

        this.resources.listen(window, 'pointermove', onMove, { capture: true, passive: true });
        this.resources.listen(window, 'mousemove', onMove, { capture: true, passive: true });
        this.resources.listen(window, 'mousedown', (event) => this.handleMouseDown(event), { capture: true });
        this.resources.listen(window, 'mouseup', (event) => this.handleMouseUp(event), { capture: true });
        this.resources.listen(window, 'keydown', (event) => this.handleKeyDown(event), { capture: true });
        this.resources.listen(window, 'keyup', (event) => this.handleKeyUp(event), { capture: true });
        this.resources.listen(window, 'blur', () => this.closeWheel());
        this.resources.listen(
            window,
            'contextmenu',
            (event) => {
                if (this.wheelOpen || Date.now() - (this.lastCancelTime || 0) < 500 || Date.now() - (this.lastPingTime || 0) < 500) {
                    event.preventDefault();
                    event.stopPropagation();
                }
            },
            { capture: true }
        );

        this.resources.add(this.app.backend.on('tag-ping', (data) => this.receivePing(data)));
        const loop = () => {
            this.drawPings();
            this.frameId = requestAnimationFrame(loop);
        };
        this.frameId = requestAnimationFrame(loop);
        this.resources.add(() => cancelAnimationFrame(this.frameId));
        this.resources.add(() => this.closeWheel());
        this.resources.add(() => {
            this.activePings.forEach((p) => p.element.remove());
            this.activePings.clear();
        });
    }

    isPingInput(event) {
        if (!event.isTrusted) return false;
        if (isTyping() || !this.app.settings.settings.tag || !this.app.state.backend.connected) return false;
        const menu = this.app.features.get('menu');
        if (menu?.isOpen()) return false;
        const macros = this.app.features.get('macros');
        if (event instanceof KeyboardEvent && macros) {
            if (event.ctrlKey || event.metaKey) return false;
            return macros.matches(event, unwrapSettingScalar(this.app.settings?.macros?.keys?.ping));
        } else if (event instanceof MouseEvent && macros) {
            if (!macros.isGamePointerEvent(event)) return false;
            const action = macros.mouseBinding(event.button);
            return action === 'ping';
        }
        return false;
    }

    handleKeyDown(event) {
        if (event.repeat || !event.isTrusted) return;

        if (this.wheelOpen && event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            this.closeWheel();
            this.wheelCancelled = true;
            this.lastCancelTime = Date.now();
            return;
        }

        if (this.isPingInput(event) && !this.wheelOpen) {
            event.preventDefault();
            this.openWheel({ type: 'key', code: event.code });
            this.wheelCancelled = false;
        }
    }

    handleKeyUp(event) {
        if (!event.isTrusted) return;

        if (this.wheelOpen && this.pingSource?.type === 'key') {
            const macros = this.app.features.get('macros');
            if (macros?.matches(event, unwrapSettingScalar(this.app.settings?.macros?.keys?.ping))) {
                event.preventDefault();
                this.closeWheel();
                if (!this.wheelCancelled) {
                    this.sendPing(this.hoveredPing || 'default');
                    this.lastPingTime = Date.now();
                }
            }
        }
    }

    handleMouseDown(event) {
        if (!event.isTrusted) return;

        if (this.wheelOpen) {
            const isOriginButton = this.pingSource?.type === 'mouse' && this.pingSource.button === event.button;
            if (!isOriginButton && (event.button === 0 || event.button === 2)) {
                event.preventDefault();
                event.stopPropagation();
                this.closeWheel();
                this.wheelCancelled = true;
                this.lastCancelTime = Date.now();
                return;
            }
        }

        if (this.isPingInput(event) && !this.wheelOpen) {
            event.preventDefault();
            this.openWheel({ type: 'mouse', button: event.button });
            this.wheelCancelled = false;
        }
    }

    handleMouseUp(event) {
        if (!event.isTrusted) return;

        if (this.wheelOpen && this.pingSource?.type === 'mouse' && this.pingSource.button === event.button) {
            event.preventDefault();
            this.closeWheel();
            if (!this.wheelCancelled) {
                this.sendPing(this.hoveredPing || 'default');
                this.lastPingTime = Date.now();
            }
        }
    }

    openWheel(source = null) {
        if (this.app.state.hudVisible === false) return;
        this.wheelOpen = true;
        this.wheelCancelled = false;
        this.pingSource = source;

        let cx = this.pointerPosition.x;
        let cy = this.pointerPosition.y;
        if ((!cx && !cy) || (cx === 0 && cy === 0)) {
            const macros = this.app.features.get('macros');
            if (macros?.pointerPosition?.x || macros?.pointerPosition?.y) {
                cx = macros.pointerPosition.x;
                cy = macros.pointerPosition.y;
            } else if (window.sigfix?.input?.current) {
                cx = ((window.sigfix.input.current[0] + 1) / 2) * window.innerWidth;
                cy = ((window.sigfix.input.current[1] + 1) / 2) * window.innerHeight;
            } else {
                cx = window.innerWidth / 2;
                cy = window.innerHeight / 2;
            }
        }
        this.wheelCenter = { x: cx, y: cy };

        const cam = this.getCamera();
        if (cam && cam.scale) {
            this.wheelWorldPos = {
                x: (this.wheelCenter.x - window.innerWidth / 2) / cam.scale + cam.x,
                y: (this.wheelCenter.y - window.innerHeight / 2) / cam.scale + cam.y,
            };
        } else {
            this.wheelWorldPos = null;
        }

        if (this.wheelElement) this.wheelElement.remove();

        this.wheelElement = createElement('div', {
            className: 'ping-wheel-container',
        });
        this.wheelElement.style.position = 'fixed';
        this.wheelElement.style.pointerEvents = 'none';
        this.wheelElement.style.zIndex = '2147483647';
        this.wheelElement.style.left = `${this.wheelCenter.x}px`;
        this.wheelElement.style.top = `${this.wheelCenter.y}px`;

        this.wheelSlices = [];

        const wheelTypes = [
            { id: 'danger', name: 'Danger', icon: 'warning', color: '#ff3b3b', angle: -90 },
            { id: 'attack', name: 'Attack', icon: 'sword', color: '#ffa500', angle: 0 },
            { id: 'virus', name: 'Shoot Virus', icon: 'crosshair', color: '#4CAF50', angle: 90 },
            { id: 'defend', name: 'Defend', icon: 'shield', color: '#2196F3', angle: 180 },
            { id: 'default', name: 'Ping', icon: 'mapPin', color: '#f1c40f', angle: 0, center: true },
        ];

        wheelTypes.forEach((type) => {
            const slice = createElement('div', {
                className: type.center ? 'ping-wheel-slice center-slice' : 'ping-wheel-slice',
                attributes: { 'data-id': type.id },
            });
            const rad = (type.angle * Math.PI) / 180;
            const tx = type.center ? 0 : Math.cos(rad) * 60;
            const ty = type.center ? 0 : Math.sin(rad) * 60;
            slice.style.setProperty('--tx', `${tx}px`);
            slice.style.setProperty('--ty', `${ty}px`);
            slice.style.setProperty('--ping-color', type.color || '#fff');
            slice.style.transform = type.center ? 'translate(0px, 0px)' : `translate(var(--tx), var(--ty))`;

            const iconEl = createElement('div', {
                className: 'ping-wheel-icon',
                icon: type.icon,
            });
            iconEl.style.color = type.color;

            const label = createElement('span', { text: this.app.i18n?.message(type.name) ?? type.name });
            slice.append(iconEl, label);
            this.wheelElement.append(slice);
            this.wheelSlices.push({ element: slice, id: type.id, angle: type.angle });
        });

        document.body.append(this.wheelElement);
        this.updateWheelHover();
    }

    closeWheel() {
        this.wheelOpen = false;
        this.pingSource = null;
        if (this.wheelElement) {
            this.wheelElement.remove();
            this.wheelElement = null;
        }
    }

    updateWheelHover() {
        if (!this.wheelElement) return;
        const dx = this.pointerPosition.x - this.wheelCenter.x;
        const dy = this.pointerPosition.y - this.wheelCenter.y;
        const dist = Math.hypot(dx, dy);

        this.wheelSlices.forEach((s) => s.element.classList.remove('active'));
        this.hoveredPing = null;

        if (dist > 25) {
            const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
            if (angle < -45 && angle >= -135) this.hoveredPing = 'danger';
            else if (angle >= -45 && angle < 45) this.hoveredPing = 'attack';
            else if (angle >= 45 && angle < 135) this.hoveredPing = 'virus';
            else this.hoveredPing = 'defend';
        } else {
            this.hoveredPing = 'default';
        }

        const activeSlice = this.wheelSlices.find((s) => s.id === this.hoveredPing);
        if (activeSlice) activeSlice.element.classList.add('active');
    }

    getCamera() {
        if (window.sigfix && window.sigfix.world) {
            const world = window.sigfix.world;
            const vision = (world.views instanceof Map && (world.views.get(world.selected) || world.views.values()?.next()?.value)) || null;
            if (vision && vision.camera) {
                const camScale = vision.camera.scale > 0 ? vision.camera.scale : 1;
                this.cachedCam.x = vision.camera.x;
                this.cachedCam.y = vision.camera.y;
                this.cachedCam.scale = (window.innerHeight / 1080) * camScale;
                return this.cachedCam;
            }
        }
        if (this.app.state.camera && this.app.state.camera.scale > 0) {
            const { scale, x, y, offsetX, offsetY, cw, ch } = this.app.state.camera;
            const canvasW = cw > 0 ? cw : window.innerWidth;
            const canvasH = ch > 0 ? ch : window.innerHeight;
            this.cachedCam.x = x !== undefined ? x : (canvasW / 2 - offsetX) / scale;
            this.cachedCam.y = y !== undefined ? y : (canvasH / 2 - offsetY) / scale;
            this.cachedCam.scale = scale * (window.innerWidth / canvasW);
            return this.cachedCam;
        }
        const position = this.app.host.adapter?.snapshot().position;
        if (position) {
            this.cachedCam.x = position.x;
            this.cachedCam.y = position.y;
            this.cachedCam.scale = (window.innerHeight / 1080) * 0.25;
            return this.cachedCam;
        }
        return null;
    }

    sendPing(type) {
        let worldX, worldY;
        if (this.wheelWorldPos) {
            worldX = this.wheelWorldPos.x;
            worldY = this.wheelWorldPos.y;
        } else {
            const cam = this.getCamera();
            if (!cam || !cam.scale) return;

            worldX = (this.wheelCenter.x - window.innerWidth / 2) / cam.scale + cam.x;
            worldY = (this.wheelCenter.y - window.innerHeight / 2) / cam.scale + cam.y;
        }

        this.app.backend.send('tag-ping', { x: worldX, y: worldY, t: type });
    }

    receivePing(data) {
        if (!isObject(data)) return;
        const payload = isObject(data?.content) ? data.content : data;
        const x = Number(payload?.x);
        const y = Number(payload?.y);
        const t = payload?.t || 'default';
        const i = payload?.i;
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;

        const id = `ping-${i !== undefined ? i : '0'}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const typeConfig = this.pingTypes.find((p) => p.id === t) || { id: 'default', icon: 'mapPin', color: '#f1c40f' };

        const element = createElement('div', {
            className: 'world-ping-marker',
            attributes: { id },
        });
        element.style.position = 'fixed';
        element.style.top = '0px';
        element.style.left = '0px';
        element.style.pointerEvents = 'none';
        element.style.zIndex = '2147483640';
        element.style.display = 'flex';

        const animatorEl = createElement('div', {
            className: 'world-ping-animator',
        });
        animatorEl.style.color = typeConfig.color;

        const iconEl = createElement('div', {
            className: 'world-ping-icon',
            icon: typeConfig.icon,
        });

        animatorEl.append(iconEl);

        if (i !== undefined) {
            const badgeEl = createElement('div', {
                className: 'world-ping-badge',
                text: i,
            });
            badgeEl.style.backgroundColor = typeConfig.color;
            animatorEl.append(badgeEl);
        }

        element.append(animatorEl);
        document.body.append(element);

        this.activePings.set(id, {
            x,
            y,
            type: typeConfig,
            element,
            createdAt: Date.now(),
        });

        this.drawPings();

        const duration = this.app.settings.settings.pingDuration ?? 2000;

        this.resources.timeout(() => {
            element.remove();
            this.activePings.delete(id);
        }, duration);
    }

    drawPings() {
        if (this.activePings.size === 0) return;
        if (this.app.state.hudVisible === false) {
            this.activePings.forEach((p) => (p.element.style.display = 'none'));
            return;
        }
        const cam = this.getCamera();
        if (!cam || !cam.scale) {
            this.activePings.forEach((p) => (p.element.style.display = 'none'));
            return;
        }

        const scale = cam.scale;
        const hw = window.innerWidth / 2;
        const hh = window.innerHeight / 2;

        this.activePings.forEach((ping) => {
            ping.element.style.display = 'flex';
            let sx = (ping.x - cam.x) * scale + hw;
            let sy = (ping.y - cam.y) * scale + hh;

            const margin = 30;
            let isOffscreen = false;

            if (sx < margin || sx > window.innerWidth - margin || sy < margin || sy > window.innerHeight - margin) {
                isOffscreen = true;
                sx = Math.max(margin, Math.min(sx, window.innerWidth - margin));
                sy = Math.max(margin, Math.min(sy, window.innerHeight - margin));
            }

            ping.element.style.transition = 'none';
            ping.element.style.transform = `translate3d(${sx}px, ${sy}px, 0)`;

            if (isOffscreen) {
                ping.element.classList.add('is-offscreen');
                const angle = (Math.atan2((ping.y - cam.y) * scale, (ping.x - cam.x) * scale) * 180) / Math.PI;
                ping.element.style.setProperty('--arrow-angle', `${angle}deg`);
            } else {
                ping.element.classList.remove('is-offscreen');
                ping.element.style.setProperty('--arrow-angle', `0deg`);
            }
        });
    }

    destroy() {
        if (this.wheelElement) {
            this.wheelElement.remove();
            this.wheelElement = null;
        }
        for (const ping of this.activePings.values()) {
            ping.element?.remove();
        }
        this.activePings.clear();
        super.destroy();
    }
}
