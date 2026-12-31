import { eventBus } from '../../../core/EventBus.js';
import { storage } from '../../../utils/StorageService.js';

export function getActionTooltipsMode() {
    const pref = storage.getItem('pref:showActionTooltips');
    if (pref === 'hidden' || pref === 'false') return 'hidden';
    return pref === 'cards' ? 'cards' : 'floating';
}

export function tooltipClasses(mode) {
    return `${mode === 'hidden' ? 'tooltips-disabled' : ''} tooltip-mode-${mode}`;
}

export function renderTooltip(mode) {
    return `<div class="action-btn-tooltip-bar style-${mode}" id="action-tooltip-bar">
                <span class="action-btn-tooltip-text" id="action-tooltip-text"></span>
            </div>`;
}

/** The person action row can be rebuilt while its page is mounted. */
export function bindActionTooltips(
    page,
    { selector = '#actions', initialTarget, pressAndHold = false, liveBar = false, useTitle = false }
) {
    const tooltipBar = page.$('#action-tooltip-bar');
    const tooltipText = page.$('#action-tooltip-text');
    if (!liveBar && (!tooltipBar || !tooltipText)) return;

    /*
     * ANDROID TOUCH: a tap latches focus on the action button, which
     * keeps page tooltip visible 24/7 (same stuck-hover family as the
     * sidebar labels). On the touch shell the tooltip therefore reveals
     * ONLY while the finger is down (press-and-hold, via the pointer
     * handlers below) or for keyboard-style focus (:focus-visible —
     * D-pad/remote). Tap-latched focus is ignored. Desktop/TV pointer
     * platforms keep the stock focus/hover behavior unchanged.
     */
    page._isTouchTooltipShell =
        pressAndHold &&
        document.documentElement.hasAttribute('data-litefin-touch') &&
        !window.matchMedia('(pointer: fine)').matches;

    page._onFocusChangedForTooltip = (focusedEl) => {
        // Check if tooltips mode is active (either floating or cards)
        const tooltipMode = page._getActionTooltipsMode();
        const bar = liveBar ? page.$('#action-tooltip-bar') : tooltipBar;
        const label = liveBar ? page.$('#action-tooltip-text') : tooltipText;
        const isEnabled = tooltipMode !== 'hidden';
        const targetEl = focusedEl || document.activeElement;
        if (!isEnabled || !targetEl || !bar || !label) {
            if (bar) bar.classList.remove('visible');
            return;
        }

        if (page._isTouchTooltipShell) {
            let keyboardFocus = false;
            try {
                keyboardFocus = targetEl.matches(':focus-visible');
            } catch (_) {
                keyboardFocus = false;
            }
            if (!keyboardFocus && !page._tooltipPressActive) {
                bar.classList.remove('visible');
                return;
            }
        }

        // Check if the focused element is an action button inside #actions
        const actionsContainer = page.$(selector);
        if (actionsContainer && actionsContainer.contains(targetEl)) {
            let text =
                targetEl.getAttribute('data-tooltip') ||
                targetEl.getAttribute('aria-label') ||
                (useTitle && targetEl.getAttribute('title'));
            if (!text) {
                const span = targetEl.querySelector('span[data-i18n], span');
                if (span) text = span.textContent?.trim();
            }

            if (text) {
                // Calculate fixed position centered under the focused button relative to actionsContainer.
                // Uses offset metrics rather than getBoundingClientRect to prevent 1-2px vertical jitter
                // caused by scale(1.05) focus animations.
                const btnCenterX = targetEl.offsetLeft + targetEl.offsetWidth / 2;
                const btnBottomY = targetEl.offsetTop + targetEl.offsetHeight;

                bar.style.left = `${btnCenterX}px`;
                // Both styles hang from the focused button, so a wrapped second row gets its own label
                bar.style.top = `${btnBottomY}px`;
                label.textContent = text;
                bar.classList.add('visible');
                return;
            }
        }

        bar.classList.remove('visible');
    };

    eventBus.on('focus:changed', page._onFocusChangedForTooltip);

    const actionsContainer = page.$(selector);
    if (actionsContainer) {
        const removers = [];
        page._removeTooltipListeners = () => removers.forEach((remove) => remove());
        const listen = (type, handler, options) => {
            actionsContainer.addEventListener(type, handler, options);
            removers.push(() => actionsContainer.removeEventListener(type, handler, options));
        };
        listen('mouseover', (e) => {
            const btn = e.target.closest('.btn, button');
            if (btn) page._onFocusChangedForTooltip?.(btn);
        });

        listen('mouseout', (e) => {
            const bar = liveBar ? page.$('#action-tooltip-bar') : tooltipBar;
            const related = e.relatedTarget;
            if (!related || !actionsContainer.contains(related)) {
                const activeInActions = document.activeElement && actionsContainer.contains(document.activeElement);
                if (activeInActions) {
                    page._onFocusChangedForTooltip?.(document.activeElement);
                } else if (bar) {
                    bar.classList.remove('visible');
                }
            } else {
                const newBtn = related.closest('.btn, button');
                if (newBtn) {
                    page._onFocusChangedForTooltip?.(newBtn);
                }
            }
        });

        /*
         * ANDROID TOUCH press-and-hold reveal: the tooltip shows while the
         * finger is down on an action button and folds away on release —
         * mirroring the sidebar label behavior. Only bound on the touch
         * shell (see _isTouchTooltipShell above).
         */
        if (page._isTouchTooltipShell) {
            const passive = { passive: true };
            listen(
                'pointerdown',
                (e) => {
                    const btn = e.target.closest('.btn, button');
                    if (!btn) return;
                    page._tooltipPressActive = true;
                    page._onFocusChangedForTooltip?.(btn);
                },
                passive
            );
            const endPress = () => {
                if (!page._tooltipPressActive) return;
                page._tooltipPressActive = false;
                tooltipBar.classList.remove('visible');
            };
            listen('pointerup', endPress, passive);
            listen('pointercancel', endPress, passive);
        }
    }

    // Run initial evaluation so tooltip displays immediately for initial focused button
    page._tooltipTimers = [];
    const updateInitial = () => {
        if (typeof page._onFocusChangedForTooltip !== 'function') return;
        const targetEl = initialTarget();
        if (targetEl) {
            page._onFocusChangedForTooltip?.(targetEl);
        }
    };
    updateInitial();
    page._tooltipFrame = requestAnimationFrame(updateInitial);
    page._tooltipTimers.push(setTimeout(updateInitial, 150));
    page._tooltipTimers.push(setTimeout(updateInitial, 400));
}

export function disposeActionTooltips(page) {
    if (page._tooltipFrame != null) {
        cancelAnimationFrame(page._tooltipFrame);
        page._tooltipFrame = null;
    }
    if (page._tooltipTimers) {
        page._tooltipTimers.forEach((t) => clearTimeout(t));
        page._tooltipTimers = null;
    }
    if (page._onFocusChangedForTooltip) {
        eventBus.off('focus:changed', page._onFocusChangedForTooltip);
        page._onFocusChangedForTooltip = null;
    }
    if (page._removeTooltipListeners) {
        page._removeTooltipListeners();
        page._removeTooltipListeners = null;
    }
}
