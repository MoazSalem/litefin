/**
 * ============================================================================
 * Litefin Tizen - Toast Notification
 * ============================================================================
 * Simple auto-dismiss toast notifications for real-time feedback.
 * Positioned bottom-left per user preference.
 * ============================================================================
 */

// ============================================================================
// Toast Class
// ============================================================================

import { logger } from '../utils/Logger.js';

const log = logger.create('Toast');

class Toast {
    constructor() {
        // Container for toast messages
        this._container = null;

        // Queue of active toasts
        this._toasts = [];

        // Maximum concurrent toasts
        this._maxToasts = 3;
    }

    /**
     * Initialize toast container
     * Creates the DOM container if it doesn't exist
     * @private
     */
    _ensureContainer() {
        if (this._container) return;

        // Create container
        this._container = document.createElement('div');
        this._container.className = 'toast-container';
        this._container.setAttribute('aria-live', 'polite');
        this._container.setAttribute('aria-atomic', 'true');

        // ================================================================
        // TIZEN FIX: Apply inline styles directly for maximum compatibility
        // Tizen's older Chromium may have issues with stylesheet parsing
        // ================================================================
        const cs = this._container.style;
        cs.cssText = `
            position: fixed !important;
            bottom: 40px !important;
            left: 40px !important;
            z-index: 2147483647 !important;
            display: flex !important;
            flex-direction: column !important;
            pointer-events: none !important;
            visibility: visible !important;
            opacity: 1 !important;
        `;

        // Append to body
        document.body.appendChild(this._container);

        // Inject styles if not already present
        this._injectStyles();
    }

    /**
     * Inject toast styles into document
     * @private
     */
    _injectStyles() {
        if (document.getElementById('toast-styles')) return;

        const styles = document.createElement('style');
        styles.id = 'toast-styles';
        // ============================================================
        // TIZEN FIX: Using !important and explicit values to force
        // visibility on Tizen's older Chromium engine
        // ============================================================
        styles.textContent = `
            /* ============================================================ */
            /* Toast Container - Bottom Left                                */
            /* ============================================================ */
            /* CRITICAL: z-index 99999 ensures toast appears above player   */
            /* and OSD layers on Tizen. Using !important for Tizen.         */
            .toast-container {
                position: fixed !important;
                bottom: 40px !important;
                left: 40px !important;
                z-index: 2147483647 !important;
                display: -webkit-flex !important;
                display: flex !important;
                -webkit-flex-direction: column !important;
                flex-direction: column !important;
                pointer-events: none !important;
                visibility: visible !important;
                opacity: 1 !important;
            }

            .toast-container > .toast + .toast {
                margin-top: 12px;
            }

            /* ============================================================ */
            /* Individual Toast                                             */
            /* ============================================================ */
            /* Using solid background - backdrop-filter not supported on    */
            /* Tizen 4's Chromium 56. Starting with opacity:1 for compat.   */
            .toast {
                display: -webkit-flex !important;
                display: flex !important;
                -webkit-align-items: center !important;
                align-items: center !important;
                padding: 16px 24px !important;
                background: var(--jf-overlay-bg, rgba(20, 20, 20, 0.8)) !important;
                backdrop-filter: blur(20px) !important;
                -webkit-backdrop-filter: blur(20px) !important;
                border-radius: var(--jf-border-radius-lg, 16px) !important;
                border: 1px solid rgba(255, 255, 255, 0.15) !important;
                box-shadow: 0 12px 40px rgba(0, 0, 0, 0.6) !important;
                color: var(--jf-text-primary, #ffffff) !important;
                font-size: 1.1rem !important;
                font-weight: 500 !important;
                line-height: 1.4 !important;
                max-width: 500px !important;
                min-width: 260px !important;
                pointer-events: auto !important;
                opacity: 1 !important;
                visibility: visible !important;
                -webkit-transform: translateX(0) !important;
                transform: translateX(0) !important;
                -webkit-animation: toast-slide-in 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275) !important;
                animation: toast-slide-in 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275) !important;
            }

            /* Slide in from left */
            @-webkit-keyframes toast-slide-in {
                from {
                    -webkit-transform: translateX(-120%);
                    transform: translateX(-120%);
                    opacity: 0;
                }
                to {
                    -webkit-transform: translateX(0);
                    transform: translateX(0);
                    opacity: 1;
                }
            }
            @keyframes toast-slide-in {
                from {
                    -webkit-transform: translateX(-120%);
                    transform: translateX(-120%);
                    opacity: 0;
                }
                to {
                    -webkit-transform: translateX(0);
                    transform: translateX(0);
                    opacity: 1;
                }
            }

            /* Slide out to left */
            @-webkit-keyframes toast-slide-out {
                from {
                    -webkit-transform: translateX(0);
                    transform: translateX(0);
                    opacity: 1;
                }
                to {
                    -webkit-transform: translateX(-120%);
                    transform: translateX(-120%);
                    opacity: 0;
                }
            }
            @keyframes toast-slide-out {
                from {
                    -webkit-transform: translateX(0);
                    transform: translateX(0);
                    opacity: 1;
                }
                to {
                    -webkit-transform: translateX(-120%);
                    transform: translateX(-120%);
                    opacity: 0;
                }
            }

            .toast.toast-exit {
                -webkit-animation: toast-slide-out 0.25s ease-in forwards !important;
                animation: toast-slide-out 0.25s ease-in forwards !important;
            }

            /* ============================================================ */
            /* Toast Content Replacement Pulse Animation                    */
            /* ============================================================ */
            /* Subtle spring micro-interaction to acknowledge state changes */
            /* without re-sliding from off-screen or stacking duplicate UI  */
            @-webkit-keyframes toast-pulse {
                0% { -webkit-transform: scale(1); }
                35% { -webkit-transform: scale(1.04); }
                100% { -webkit-transform: scale(1); }
            }
            @keyframes toast-pulse {
                0% { transform: scale(1); }
                35% { transform: scale(1.04); }
                100% { transform: scale(1); }
            }

            .toast.toast-pulse {
                -webkit-animation: toast-pulse 0.25s cubic-bezier(0.175, 0.885, 0.32, 1.275) !important;
                animation: toast-pulse 0.25s cubic-bezier(0.175, 0.885, 0.32, 1.275) !important;
            }

            /* ============================================================ */
            /* Toast Icon                                                   */
            /* ============================================================ */
            .toast-icon {
                -webkit-flex-shrink: 0;
                flex-shrink: 0;
                width: 24px;
                height: 24px;
                -webkit-margin-end: 16px;
                margin-inline-end: 16px;
                fill: currentColor;
                opacity: 0.8;
            }

            /* ============================================================ */
            /* Toast Text                                                   */
            /* ============================================================ */
            .toast-text {
                -webkit-flex: 1;
                flex: 1;
                word-wrap: break-word;
            }

            /* ============================================================ */
            /* HDR / Dolby Vision Darker White Theme Override               */
            /* ============================================================ */
            /* Softens toast text, icon, and border during HDR/DV playback  */
            /* Uses CSS custom properties so DV can dim deeper than HDR10   */
            body.hdr-darker-white .toast {
                color: var(--hdr-dimmed-color, #a9a9a9) !important;
                border-color: var(--hdr-dimmed-border, rgba(169, 169, 169, 0.18)) !important;
            }

            body.hdr-darker-white .toast .toast-icon,
            body.hdr-darker-white .toast .toast-text {
                color: var(--hdr-dimmed-color, #a9a9a9) !important;
            }
        `;
        document.head.appendChild(styles);
        log.debug('Styles injected');
    }

    /**
     * Show a toast notification
     * @param {string} message - Message to display
     * @param {number} [duration=5000] - Auto-dismiss duration in ms (0 = no auto-dismiss)
     * @param {Object} [options] - Additional options
     * @param {string} [options.id] - Identifier to update an existing toast in-place
     * @param {boolean} [options.replace] - Replace active toast in-place instead of stacking
     * @param {string} [options.icon] - SVG icon HTML
     */
    show(message, duration = 5000, options = {}) {
        this._ensureContainer();

        /*
         * ====================================================================
         * IN-PLACE TOAST REPLACEMENT & DEDUPLICATION
         * ====================================================================
         * If an existing toast matches options.id, or if options.replace is true
         * and an active toast already exists, update the message and icon in-place
         * rather than stacking a new pill on screen. Resets the dismissal timer
         * and triggers a fluid micro-animation pulse to signal the change.
         * ====================================================================
         */
        let existingToast = null;
        if (options.id) {
            // Find existing non-exiting toast with matching ID
            existingToast = this._toasts.find((t) => t._toastId === options.id && !t.classList.contains('toast-exit'));
        } else if (options.replace && this._toasts.length > 0) {
            // Pick most recent active toast for replacement
            existingToast = this._toasts.find((t) => !t.classList.contains('toast-exit'));
        }

        if (existingToast) {
            // Cancel active auto-dismiss timer on the existing element
            if (existingToast._timeoutId) {
                clearTimeout(existingToast._timeoutId);
                existingToast._timeoutId = null;
            }

            // If options.replace is enabled, purge any other stacked toasts
            if (options.replace) {
                for (const otherToast of this._toasts) {
                    if (otherToast !== existingToast && !otherToast.classList.contains('toast-exit')) {
                        this._removeToast(otherToast);
                    }
                }
            }

            // Update icon if explicitly provided
            if (options.icon) {
                let iconEl = existingToast.querySelector('.toast-icon');
                if (!iconEl) {
                    iconEl = document.createElement('div');
                    iconEl.className = 'toast-icon';
                    existingToast.insertBefore(iconEl, existingToast.firstChild);
                }
                iconEl.innerHTML = options.icon;
            }

            // Update text content directly without DOM recreation
            const textEl = existingToast.querySelector('.toast-text');
            if (textEl) {
                textEl.textContent = message;
            }

            // Retrigger spring pulse animation for tactile visual confirmation
            existingToast.classList.remove('toast-pulse');
            void existingToast.offsetWidth; // Force DOM reflow to restart CSS animation
            existingToast.classList.add('toast-pulse');

            // Re-arm auto-dismiss timer with the updated duration
            if (duration > 0) {
                existingToast._timeoutId = setTimeout(() => {
                    this._removeToast(existingToast);
                }, duration);
            }

            return existingToast;
        }

        // Remove oldest toast if at max capacity
        if (this._toasts.length >= this._maxToasts) {
            this._removeToast(this._toasts[0]);
        }

        // If replace mode is requested, dismiss any existing toasts
        if (options.replace && this._toasts.length > 0) {
            for (const t of this._toasts) {
                if (!t.classList.contains('toast-exit')) {
                    this._removeToast(t);
                }
            }
        }

        // Create toast element
        const toastEl = document.createElement('div');
        toastEl.className = 'toast';
        toastEl._toastId = options.id || null;
        toastEl._timeoutId = null;

        // ================================================================
        // TIZEN FIX: Apply inline styles directly to ensure visibility
        // ================================================================
        toastEl.style.cssText = `
            display: flex !important;
            align-items: center !important;
            padding: 16px 24px !important;
            background: var(--jf-overlay-bg, rgba(20, 20, 20, 0.8)) !important;
            backdrop-filter: blur(20px) !important;
            -webkit-backdrop-filter: blur(20px) !important;
            border-radius: var(--jf-border-radius-lg, 16px) !important;
            border: 1px solid rgba(255, 255, 255, 0.15) !important;
            box-shadow: 0 12px 40px rgba(0, 0, 0, 0.6) !important;
            color: var(--jf-text-primary, #ffffff) !important;
            font-size: 1.1rem !important;
            font-weight: 500 !important;
            line-height: 1.4 !important;
            max-width: 500px !important;
            min-width: 260px !important;
            pointer-events: auto !important;
            opacity: 1 !important;
            visibility: visible !important;
        `;

        // Add icon if provided
        if (options.icon) {
            const iconEl = document.createElement('div');
            iconEl.className = 'toast-icon';
            iconEl.innerHTML = options.icon;
            toastEl.appendChild(iconEl);
        }

        // Add message text
        const textEl = document.createElement('div');
        textEl.className = 'toast-text';
        textEl.textContent = message;
        toastEl.appendChild(textEl);

        // Add to container
        this._container.appendChild(toastEl);
        this._toasts.push(toastEl);

        // Auto-dismiss after duration
        if (duration > 0) {
            toastEl._timeoutId = setTimeout(() => {
                this._removeToast(toastEl);
            }, duration);
        }

        return toastEl;
    }

    /**
     * Remove a toast with animation
     * @param {HTMLElement} toastEl - Toast element to remove
     * @private
     */
    _removeToast(toastEl) {
        if (!toastEl || !toastEl.parentNode) return;

        // Clear any running timer on this element
        if (toastEl._timeoutId) {
            clearTimeout(toastEl._timeoutId);
            toastEl._timeoutId = null;
        }

        // Add exit animation class
        toastEl.classList.add('toast-exit');

        // Remove after animation
        setTimeout(() => {
            if (toastEl.parentNode) {
                toastEl.parentNode.removeChild(toastEl);
            }
            const idx = this._toasts.indexOf(toastEl);
            if (idx >= 0) {
                this._toasts.splice(idx, 1);
            }
        }, 250); // Match animation duration
    }

    /**
     * Show a success toast
     * @param {string} message - Message to display
     * @param {number} [duration=4000] - Auto-dismiss duration in ms
     * @param {Object} [options] - Additional options
     */
    success(message, duration = 4000, options = {}) {
        return this.show(message, duration, { ...options, type: 'success' });
    }

    /**
     * Show an error toast
     * @param {string} message - Message to display
     * @param {number} [duration=5000] - Auto-dismiss duration in ms
     * @param {Object} [options] - Additional options
     */
    error(message, duration = 5000, options = {}) {
        return this.show(message, duration, { ...options, type: 'error' });
    }

    /**
     * Clear all toasts
     */
    clear() {
        this._toasts.forEach((t) => this._removeToast(t));
    }
}

// ============================================================================
// Export Singleton
// ============================================================================

export const toast = new Toast();
export default Toast;
