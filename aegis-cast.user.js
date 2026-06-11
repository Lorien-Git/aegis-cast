// ==UserScript==
// @name         AegisCast — Sponsored by t.me/webdumper
// @namespace    https://telegram.me/resolve?domain=webdumper
// @version      1.0.0
// @description  Zero-latency global media streaming and remote playback suppression engine
// @author       Lorien-Git
// @match        *://*/*
// @grant        GM_registerMenuCommand
// @grant        GM_addStyle
// @grant        GM_info
// @run-at       document-start
// @grant        GM_openInTab
// @updateURL    https://raw.githubusercontent.com/Lorien-Git/aegis-cast/main/aegis-cast.user.js
// @downloadURL  https://raw.githubusercontent.com/Lorien-Git/aegis-cast/main/aegis-cast.user.js
// ==/UserScript==

(function () {
    'use strict';

    // Ранний выход: если мы на гитхабе или дев-платформах, полностью отключаем скрипт
    const host = location.hostname;
    if (host.includes('github.com') || host.includes('gist.github.com') || host.includes('greasyfork.org')) {
        return;
    }

    const SCRIPT_VERSION = GM_info?.script?.version ?? '1.0.0';
    const GITHUB_REPO = 'Lorien-Git/aegis-cast';

    // Вычищенный безопасный массив селекторов (без слепых проверок id/class)
    const TARGET_SELECTORS = [
        '.ytp-remote-button',
        'google-cast-launcher',
        '.google-cast-launcher',
        '.vjs-cast-button',
        '.vjs-chromecast-button',
        '.plyr__control--chromecast',
        '.clappr-chromecast-button',
        '[data-testid*="chromecast" i]',
        '[data-testid*="cast" i]',
        '[test-id*="chromecast" i]',
        '[test-id*="cast" i]',
        '[data-testid="chromecast-icon"]',
        '[data-testid="chromecast-mobile-icon"]',
        '[data-tooltip-title*="телевизор" i]',
        '[data-tooltip-title*="трансляция" i]',
        '[data-tooltip-title*="cast" i]',
        '[aria-label*="телевизор" i]',
        '[aria-label*="трансляция" i]',
        '[aria-label*="cast" i]',
        '[aria-label*="chromecast" i]',
        '[title*="телевизор" i]',
        '[title*="трансляция" i]',
        '[title*="cast" i]',
        '[title*="chromecast" i]'
    ];

    const userLanguages = navigator.languages || [navigator.language || 'en'];
    const isRussian = userLanguages.some(lang => lang.toLowerCase().startsWith('ru'));

    const l10n = {
        menuReport: isRussian ? '🐛 Сообщить об ошибке' : '🐛 Report an Issue',
        issueTitle: isRussian ? '[Bug] Кнопка Cast видна на ' : '[Bug] Cast button visible on ',
        envHeader: isRussian ? '## Окружение' : '## Environment',
        descHeader: isRussian ? '## Описание проблемы' : '## Describe the issue',
        descText: isRussian
            ? 'Автоматический репорт: на указанном хосте не скрылась кнопка трансляции (Cast) или не сработала блокировка API плеера.'
            : 'Automated report: cast/chromecast elements detected or media playback suppression failed on this host.',
        logHeader: isRussian ? '## Системный лог дебага' : '## Debug log'
    };

    const _logs = [];

    function log(level, ...args) {
        const entry = {
            ts: new Date().toISOString(),
            lvl: level,
            msg: args.map(a => {
                try { return typeof a === 'object' ? JSON.stringify(a) : String(a); }
                catch { return '[unserializable]'; }
            }).join(' ')
        };
        _logs.push(entry);
        if (_logs.length > 150) _logs.shift();
        if (level === 'error') console.error('[AegisCast]', ...args);
    }

    function getLogs() {
        return _logs.map(e => `[${e.ts}] [${e.lvl.toUpperCase()}] ${e.msg}`).join('\n');
    }

    function injectGlobalStyles(shadowRoot) {
        const css = TARGET_SELECTORS.map(sel => `
            ${sel}, ${sel} * {
                display: none !important;
                visibility: hidden !important;
                opacity: 0 !important;
                pointer-events: none !important;
                position: absolute !important;
                top: -9999px !important;
                left: -9999px !important;
                width: 0 !important;
                height: 0 !important;
            }
        `).join('\n');

        if (shadowRoot) {
            try {
                const style = document.createElement('style');
                style.textContent = css;
                shadowRoot.appendChild(style);
            } catch (e) {
                log('error', 'Shadow style injection failed:', e);
            }
        } else {
            GM_addStyle(css);
        }
    }

    function disableCastAPIs() {
        const rejectPromise = () => Promise.reject(new Error('Broadcast API terminated by AegisCast security policy.'));

        if ('presentation' in navigator) {
            try {
                Object.defineProperty(navigator, 'presentation', {
                    value: undefined, writable: false, configurable: false
                });
            } catch (e) {
                try { navigator.presentation = undefined; } catch (_) {}
            }
        }

        if (window.RemotePlayback) {
            try {
                window.RemotePlayback.prototype.watchAvailability = rejectPromise;
                window.RemotePlayback.prototype.prompt = rejectPromise;
            } catch (e) {
                log('error', 'RemotePlayback prototype patch failed:', e);
            }
        }

        if ('cast' in window) {
            try {
                Object.defineProperty(window, 'cast', {
                    get() { return undefined; },
                    configurable: false
                });
            } catch (e) {}
        }

        try {
            const chromeVal = window.chrome;
            if (chromeVal && typeof chromeVal === 'object') {
                Object.defineProperty(window, 'chrome', {
                    get() {
                        return new Proxy(chromeVal, {
                            get(target, prop) {
                                if (prop === 'cast') return undefined;
                                return Reflect.get(target, prop);
                            }
                        });
                    },
                    configurable: true
                });
            }
        } catch (e) {}
    }

    const CAST_KEYWORDS = ['cast', 'chromecast', 'телевиз', 'трансляц'];

    function isCastAttr(val) {
        if (!val) return false;
        const lower = val.toLowerCase();
        return CAST_KEYWORDS.some(k => lower.includes(k));
    }

    function purgeElement(el) {
        if (!el || el.nodeType !== Node.ELEMENT_NODE) return;
        const tag = el.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'META' || tag === 'LINK') return;

        const attrs = ['data-testid', 'test-id', 'aria-label', 'title'];
        for (let i = 0; i < attrs.length; i++) {
            if (isCastAttr(el.getAttribute(attrs[i]))) {
                el.style.setProperty('display', 'none', 'important');
                log('info', `Purged target element via attribute structural match on ${host}`);
                return;
            }
        }

        if (el.shadowRoot) {
            injectGlobalStyles(el.shadowRoot);
            walkShadow(el.shadowRoot);
        }
    }

    function walkShadow(root) {
        const all = root.querySelectorAll('*');
        const len = all.length;
        for (let i = 0; i < len; i++) {
            purgeElement(all[i]);
            if (all[i].shadowRoot) {
                injectGlobalStyles(all[i].shadowRoot);
                walkShadow(all[i].shadowRoot);
            }
        }
    }

    function initDOMGuard() {
        let pending = false;
        const queue = [];

        function flushQueue() {
            pending = false;
            const nodes = queue.splice(0);
            const len = nodes.length;
            for (let i = 0; i < len; i++) {
                const node = nodes[i];
                purgeElement(node);
                if (node.querySelectorAll) {
                    const children = node.querySelectorAll('*');
                    const childLen = children.length;
                    for (let k = 0; k < childLen; k++) purgeElement(children[k]);
                }
            }
        }

        const observer = new MutationObserver((mutations) => {
            const mLen = mutations.length;
            for (let i = 0; i < mLen; i++) {
                const added = mutations[i].addedNodes;
                const aLen = added.length;
                for (let j = 0; j < aLen; j++) {
                    if (added[j].nodeType === Node.ELEMENT_NODE) queue.push(added[j]);
                }
            }
            if (!pending) {
                pending = true;
                if (typeof requestIdleCallback === 'function') {
                    requestIdleCallback(flushQueue, { timeout: 200 });
                } else {
                    setTimeout(flushQueue, 0);
                }
            }
        });

        observer.observe(document.documentElement, { childList: true, subtree: true });
        walkShadow(document);
    }

    function reportIssue() {
        const site = location.hostname;
        const ua = navigator.userAgent;
        const logSnapshot = getLogs().slice(-3500);

        const title = encodeURIComponent(`${l10n.issueTitle}${site}`);
        const body = encodeURIComponent([
            `${l10n.envHeader}`,
            `- **Host:** \`${site}\``,
            `- **User-Agent:** \`${ua}\``,
            `- **Script version:** \`${SCRIPT_VERSION}\``,
            `- **Tampermonkey version:** \`${GM_info?.version ?? 'unknown'}\``,
            ``,
            `${l10n.descHeader}`,
            `${l10n.descText}`,
            ``,
            `${l10n.logHeader}`,
            `\`\`\``,
            logSnapshot || '(no system logs captured)',
            `\`\`\``,
        ].join('\n'));

        const issueURL = `https://github.com/${GITHUB_REPO}/issues/new?title=${title}&body=${body}`;
        GM_openInTab(issueURL, { active: true });
    }

    function bootstrap() {
        disableCastAPIs();
        injectGlobalStyles(null);

        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', initDOMGuard, { once: true });
        } else {
            initDOMGuard();
        }
    }

    GM_registerMenuCommand(l10n.menuReport, reportIssue);
    bootstrap();

})();