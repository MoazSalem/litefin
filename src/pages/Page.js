/**
 * ============================================================================
 * Litefin Tizen - Base Page Class
 * ============================================================================
 * Base class for all pages. Extends Component with page-specific features:
 * - Route parameter handling
 * - Focus section registration
 * - Back navigation handling
 * ============================================================================
 */

import Component from '../core/Component.js';
import { eventBus } from '../core/EventBus.js';
import { focusManager } from '../ui/FocusManager.js';
import { router } from '../core/Router.js';
import { navigationState } from '../core/NavigationState.js';
import CardRenderer from '../utils/CardRenderer.js';
import { lazyLoader } from '../utils/LazyLoader.js';
import { logger } from '../utils/Logger.js';

const log = logger.create('Page');

class Page extends Component {
    /**
     * Create a page
     * @param {Object} [options] - Page options
     */
    constructor(options = {}) {
        super(options);

        // Route parameters
        this.params = {};

        // Page title
        this.title = '';

        // Registered focus sections for this page
        this._focusSections = [];

        // Promise to track when the page is fully rendered and ready for interaction
        this._readyResolve = null;
        this.ready = new Promise((resolve) => {
            this._readyResolve = resolve;
        });

        // Back handler
        // REMOVED: App.js handles this directly
        // this._onBack = this._onBack.bind(this);
    }

    /**
     * Mark the page as fully loaded and rendered.
     */
    markReady() {
        if (this._readyResolve) {
            this._readyResolve();
            this._readyResolve = null;
        }

        // Ensure DOM has painted the new state before revealing it
        setTimeout(() => {
            eventBus.emit('app:hideSplash');
        }, 10);
    }

    /**
     * Initialize the page with route params
     * Called by router after construction
     * @param {Object} params - Route parameters
     */
    init(params = {}) {
        this.params = params;

        // Record mount/init timestamp to detect user manual navigation during async loading
        this._initTimestamp = Date.now();

        // Get main container
        this.container = document.getElementById('page-container') || document.getElementById('app');

        // ====================================================================
        // Container Stale Page Purge Guard
        // ====================================================================
        // Ensure that page-container only ever hosts a single active page element.
        // If an aborted navigation or async race left an orphaned page element in
        // the DOM, remove it before mounting the fresh page to prevent split-screen
        // flex container distortion.
        // ====================================================================
        if (this.container && this.container.id === 'page-container') {
            const stalePages = this.container.querySelectorAll('.page');
            stalePages.forEach((staleEl) => {
                // Pages kept alive by the router (hidden, see suspend()) are not stale
                if (staleEl.classList.contains('page-suspended')) return;
                if (staleEl !== this.el && staleEl.parentNode) {
                    staleEl.parentNode.removeChild(staleEl);
                }
            });
        }

        // Mount the page
        this.mount();

        // Register back handler
        // REMOVED: App.js now coordinates back events
        // eventBus.on('key:back', this._onBack);

        // Set document title
        if (this.title) {
            document.title = `${this.title} - Litefin`;
        }

        // PHASE 1: Restore page-specific state BEFORE onInit
        // This ensures filters, sort, pagination are set before content loads
        const pendingState = router._isBackNavigation ? router._pendingRestoreState : null;
        if (pendingState) {
            navigationState.restorePageState(this, pendingState);
            // Store for deferred restoration (async pages)
            this._pendingNavState = pendingState;
        }

        // Clear router flags immediately
        if (router._isBackNavigation) {
            router._pendingRestoreState = null;
            router._isBackNavigation = false;
        }

        // Call page-specific initialization (may be async)
        // If page is sync, _pendingNavState will be consumed below
        // If page is async, page must call restoreScrollFocusWhenReady() after content loads
        this.onInit();

        // PHASE 2: For SYNC pages, restore scroll/focus immediately
        // Async pages should call restoreScrollFocusWhenReady() themselves
        // We use a small delay to allow sync onInit to complete
        if (this._pendingNavState && !this._isAsyncPage) {
            requestAnimationFrame(() => {
                if (this._pendingNavState) {
                    navigationState.restoreScrollFocus(this, this._pendingNavState);
                    this._pendingNavState = null;
                }
            });
        }
    }

    /**
     * Call this from async pages after content is fully loaded
     * to trigger scroll/focus restoration
     */
    restoreScrollFocusWhenReady() {
        if (this._pendingNavState) {
            log.debug('Restoring scroll/focus (deferred)');
            navigationState.restoreScrollFocus(this, this._pendingNavState);
            this._pendingNavState = null;
        }
    }

    /**
     * Override in subclass for page-specific init
     */
    onInit() {}

    /**
     * Handle back button press
     * Override for custom behavior
     * @returns {boolean} True if handled, False to trigger default router back
     */
    onBack() {
        return false; // Not handled by default
    }

    /**
     * Get page-specific state for navigation history.
     * Override in subclass to save filters, sort, pagination, etc.
     * @returns {Object|null} State object or null
     */
    getNavigationState() {
        return null;
    }

    /**
     * Restore page-specific state from navigation history.
     * Override in subclass to restore filters, sort, pagination, etc.
     * Called BEFORE scroll/focus restoration, so DOM changes happen first.
     * @param {Object} state - Previously captured state
     */
    setNavigationState(state) {
        // Override in subclass
    }

    /**
     * Register a focus section for this page
     * @param {string} name - Section name
     * @param {HTMLElement} container - Section container
     * @param {Object} [options] - Focus options
     */
    registerFocusSection(name, container, options = {}) {
        focusManager.register(name, container, options);
        // Track each section once — repeated registration of the same section
        // (mount + layout refresh) must not grow the teardown list.
        if (this._focusSections.indexOf(name) === -1) {
            this._focusSections.push(name);
        }
    }

    /**
     * Unregister a focus section
     * @param {string} name - Section identifier
     */
    unregisterFocusSection(name) {
        focusManager.unregister(name);
        const idx = this._focusSections.indexOf(name);
        if (idx !== -1) {
            this._focusSections.splice(idx, 1);
        }
    }

    /**
     * Set the active focus section
     * @param {...any} args - Arguments passed to focusManager.setActiveSection
     */
    setActiveSection(...args) {
        focusManager.setActiveSection(...args);
    }

    // ========================================================================
    // Keep-alive (see Router): a page can stay mounted but hidden while a
    // sub-page (details, person, season, ...) is open, so Back shows it again
    // instantly — same DOM, layers, focus and scroll — instead of rebuilding.
    // ========================================================================

    /**
     * Whether the router may keep this page alive when leaving it for a sub-page.
     * @param {string} [destPath] - Destination path (without query)
     * @returns {boolean}
     */
    canKeepAlive(destPath) {
        return false;
    }

    /**
     * Hide the page and detach it from navigation without destroying it.
     */
    suspend() {
        this._actionDialog?.destroy();
        if (this._suspended || !this.el) return;
        this._suspended = true;
        this._suspendedAt = Date.now();

        // Remember focus and scroll, then take the page's sections out of the
        // focus manager (a new page may register sections with the same names).
        const focused = focusManager.getFocused();
        this._resumeFocus = focused && this.el.contains(focused) ? focused : null;
        this._savedSections = [];
        // Also the sections registered straight through focusManager (e.g. LibraryPage's
        // grid): left registered, a page opened on top that registers the same names
        // would take them over and leave this page's grid without a section on Back.
        const names = this._focusSections.slice();
        if (focusManager._sections) {
            focusManager._sections.forEach((config, name) => {
                if (names.indexOf(name) === -1 && config && this.el.contains(config.container)) names.push(name);
            });
        }
        for (const name of names) {
            const config = focusManager.getSectionConfig(name);
            if (!config) continue;
            this._savedSections.push({
                name,
                config: { ...config },
                memory: focusManager._focusMemory ? focusManager._focusMemory.get(name) : undefined
            });
        }
        for (const entry of this._savedSections) {
            focusManager.unregister(entry.name);
        }
        const scroller = this.el.querySelector('.page-content');
        this._resumeScroll = scroller ? { el: scroller, top: scroller.scrollTop } : null;

        lazyLoader.clearContainer(this.el);
        this.onSuspend();
        this.el.classList.add('page-suspended');
    }

    /**
     * Show a suspended page again and give focus back where it was.
     */
    resume() {
        if (!this._suspended || !this.el) return;
        this.el.classList.remove('page-suspended');
        this._suspended = false;

        for (const entry of this._savedSections || []) {
            if (!document.contains(entry.config.container)) continue;
            focusManager.register(entry.name, entry.config.container, entry.config);
            if (entry.memory !== undefined && focusManager._focusMemory) {
                focusManager._focusMemory.set(entry.name, entry.memory);
            }
        }
        this._savedSections = null;

        if (this._resumeScroll && document.contains(this._resumeScroll.el)) {
            this._resumeScroll.el.scrollTop = this._resumeScroll.top;
        }
        this.reobserveImages();
        this.onResume();

        const target = this._resumeFocus;
        this._resumeFocus = null;
        if (target && document.contains(target)) {
            focusManager.focusElement(target, { skipScroll: true });
        } else if (this._focusSections.length) {
            focusManager.setActiveSection(this._focusSections[0], true);
        }
    }

    /** Hook: give the page's images back to the lazy loader after a resume. */
    reobserveImages() {
        lazyLoader.observe(this.el);
    }

    /** Hook: pause timers / background work while hidden. */
    onSuspend() {}

    /** Hook: restart what onSuspend paused. */
    onResume() {}

    /**
     * Clean up the page
     */
    destroy() {
        this._actionDialog?.destroy();
        // Clean up lazy loader observers before removing DOM
        if (this.el) {
            lazyLoader.clearContainer(this.el);
        }

        // Unregister focus sections
        for (const name of this._focusSections) {
            focusManager.unregister(name);
        }
        this._focusSections = [];

        // Remove back handler
        eventBus.off('key:back', this._onBack);

        // Remove the page's DOM element gracefully
        if (this.el && this.el.parentNode) {
            this.el.parentNode.removeChild(this.el);
        }

        // Call parent destroy
        super.destroy();
    }

    setLoading(show) {
        if (!this.el) return;

        const isCurrentlyLoading = this.el.classList.contains('loading');

        if (show) {
            // Reuse existing loader if present — never re-create the
            // DOM element, because that restarts the CSS animation.
            let loader = this.el.querySelector('.page-loading');
            if (!loader) {
                loader = document.createElement('div');
                loader.className = 'page-loading';
                loader.innerHTML = '<div class="loading-spinner"></div>';
                this.el.appendChild(loader);
            }

            // Only toggle the class if not already loading (prevents
            // redundant style recalcs from repeated setLoading(true) calls)
            if (!isCurrentlyLoading) {
                this.el.classList.add('loading');
            }
        } else if (isCurrentlyLoading) {
            this.el.classList.remove('loading');

            // Ensure DOM has painted the new state before revealing it
            setTimeout(() => {
                eventBus.emit('app:hideSplash');
            }, 10);
        }
    }

    /**
     * Show error message
     * @param {string} message - Error message
     */
    showError(message) {
        const errorEl = this.$('.page-error');
        if (errorEl) {
            errorEl.textContent = message;
            errorEl.style.display = 'block';
        }
    }

    /**
     * Hide error message
     */
    hideError() {
        const errorEl = this.$('.page-error');
        if (errorEl) {
            errorEl.style.display = 'none';
        }
    }
    /**
     * Render a standard media card
     * Unified method for Home and Details pages
     */
    _renderMediaCard(item, isLandscape = false, type = 'poster', contextType = null) {
        // Derive context from class name if not provided (e.g. HomePage -> home)
        const derivedContext = contextType || this.constructor.name.replace('Page', '').toLowerCase();
        return CardRenderer.createCardHtml(item, { isLandscape, type, contextType: derivedContext });
    }
}

export default Page;
