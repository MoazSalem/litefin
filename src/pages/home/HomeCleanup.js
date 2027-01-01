import { eventBus } from '../../core/EventBus.js';
import { idleGate } from '../../utils/IdleGate.js';
import { imageCache } from '../../utils/ImageCache.js';
import { log } from './HomeConfig.js';

export const HomeCleanup = {
    /**
     * Cancel idle prefetch, image pre-warm, cache and network prefetch timers.
     * @private
     */
    _cancelBackgroundWork() {
        if (this._homeIdlePrefetchTask) {
            idleGate.cancel(this._homeIdlePrefetchTask);
            this._homeIdlePrefetchTask = null;
        }
        if (this._homeIdlePrefetchTimer) {
            clearTimeout(this._homeIdlePrefetchTimer);
            this._homeIdlePrefetchTimer = null;
        }
        if (this._eagerCacheTimer) {
            clearTimeout(this._eagerCacheTimer);
            this._eagerCacheTimer = null;
        }
        if (this._deferredCacheTask) {
            idleGate.cancel(this._deferredCacheTask);
            this._deferredCacheTask = null;
        }
        if (this._rowPrewarmTasks && this._rowPrewarmTasks.length > 0) {
            for (let i = 0; i < this._rowPrewarmTasks.length; i++) {
                idleGate.cancel(this._rowPrewarmTasks[i]);
            }
            this._rowPrewarmTasks = [];
        }
        if (this._networkPrefetchTimer) {
            clearTimeout(this._networkPrefetchTimer);
            this._networkPrefetchTimer = null;
        }
        if (this._networkPrefetchStaggerTimers && this._networkPrefetchStaggerTimers.length > 0) {
            for (let i = 0; i < this._networkPrefetchStaggerTimers.length; i++) {
                clearTimeout(this._networkPrefetchStaggerTimers[i]);
            }
            this._networkPrefetchStaggerTimers = [];
        }
        this._stopServerReadyPolling();
    },

    /**
     * Preserves homepage state immediately before component destruction
     * so navigating away (/home -> /library) guarantees cached state.
     */
    onBeforeDestroy() {
        // Ensure homepage state is preserved for instant back-navigation even
        // if user navigates away before the deferred idle cache task executes.
        // Save before child components and hero carousel are torn down.
        if (!this._wasPageCached && this._rowRegistry && this._rowRegistry.size > 0) {
            try {
                this._cacheHomeState();
            } catch (err) {
                log.warn('Failed to cache home state during onBeforeDestroy:', err);
            }
        }
    },

    onDestroyed() {
        this._isMounted = false;
        // Disarm any pending row-render stagger gate left open during navigation
        this._rowRenderGateActive = false;
        this._hasRenderedRowInTurn = false;

        /*
         * CRITICAL: Cancel all pending background image preloads immediately.
         *
         * The home page queues dozens of `new Image()` preload requests. Each
         * one holds an HTTP connection slot. Chromium's per-host connection pool
         * is only 6 slots — if these preloads are still in-flight when the user
         * navigates to the next page, every API XHR/fetch call blocks for up to
         * 30s waiting for a free slot. cancel() sets img.src = '' on every
         * in-flight Image, which causes the browser to abort the TCP request
         * synchronously and return the slot to the pool.
         */
        imageCache.cancel();

        // Ensure homepage state is preserved for instant back-navigation even
        // if user navigates away before the deferred idle cache task executes.
        // Save before hero destruction so active hero items and metadata are captured.
        if (!this._wasPageCached && this._rowRegistry && this._rowRegistry.size > 0) {
            try {
                this._cacheHomeState();
            } catch (err) {
                log.warn('Failed to cache home state during onDestroyed:', err);
            }
        }

        if (this._hero) {
            this._hero.destroy();
            this._hero = null;
        }

        // Disconnect the scroll sentinel observer and clear any pending idle-prefetch timer
        if (this._homeSentinelObserver) {
            this._homeSentinelObserver.disconnect();
            this._homeSentinelObserver = null;
        }
        this._cancelBackgroundWork();
        this._stopWatchingWhileHidden();

        // Clean up modal trap popped listener
        if (this._onTrapPopped) {
            eventBus.off('focus:trapPopped', this._onTrapPopped);
            this._onTrapPopped = null;
        }

        this._pendingScrollFinishedBatch = false;
        this._autoFocusOnLoad = false;
        this._setSentinelLoading(false);
    }
};
