import { idleGate } from '../../utils/IdleGate.js';
import { log } from './HomeConfig.js';

/**
 * Minimum real-time gap (ms) between two deferred batch renders.
 * Spaced by 150ms to yield to the compositor between DOM mount operations.
 */
const DEFERRED_BATCH_MIN_SPACING_MS = 150;

export const DeferredScheduling = {
    /**
     * Schedules a low-priority idle background prefetch.
     * Silently loads deferred rows in small batches so content is ready
     * before the user scrolls or navigates down to it.
     *
     * @param {number} [delay=350] - Quiet threshold in ms before triggering prefetch
     * @private
     */
    _scheduleHomeIdlePrefetch(delay = 350) {
        if (this._homeIdlePrefetchTask) {
            idleGate.cancel(this._homeIdlePrefetchTask);
            this._homeIdlePrefetchTask = null;
        }
        if (this._homeIdlePrefetchTimer) {
            clearTimeout(this._homeIdlePrefetchTimer);
            this._homeIdlePrefetchTimer = null;
        }

        this._homeIdlePrefetchTask = idleGate.runWhenIdle(
            () => {
                this._homeIdlePrefetchTask = null;
                if (this._isMounted && this._nextDeferredDescIndex < this._deferredDescriptors.length) {
                    log.debug('Home idle prefetch triggered');
                    this._loadNextDeferredBatch(false);
                }
            },
            delay,
            0 // unbounded: wait for genuine idleness so D-pad scrolling is never disturbed
        );
    },

    /**
     * Schedules the next deferred batch after a minimum real-time gap.
     * Enforces a 150ms spacing between batch renders to yield frames to the compositor.
     *
     * @private
     */
    _scheduleDeferredBatchFollowup() {
        if (this._homeIdlePrefetchTimer) {
            clearTimeout(this._homeIdlePrefetchTimer);
            this._homeIdlePrefetchTimer = null;
        }

        const elapsed = Date.now() - (this._lastDeferredBatchAt || 0);
        const wait = DEFERRED_BATCH_MIN_SPACING_MS - elapsed;

        const registerNext = () => {
            this._homeIdlePrefetchTimer = null;
            if (!this._isMounted) return;
            // Schedule the next idle prefetch with snappy 350ms threshold
            this._scheduleHomeIdlePrefetch(350);
        };

        if (wait > 0) {
            // Hold the task back until the previous batch has fully settled
            log.debug(`Deferring next home batch by ${Math.round(wait)}ms`);
            this._homeIdlePrefetchTimer = setTimeout(registerNext, wait);
        } else {
            registerNext();
        }
    },

    /**
     * Proactively prefetches media data over the network for upcoming deferred descriptors
     * without blocking the UI thread or touching the DOM.
     *
     * Staggers HTTP calls by 150ms to keep connection pools balanced while ensuring items
     * are already in memory before the user scrolls down.
     *
     * @param {number} [delay=300] - Initial delay before starting prefetch
     * @private
     */
    _scheduleDeferredNetworkPrefetch(delay = 300) {
        if (this._networkPrefetchTimer) {
            clearTimeout(this._networkPrefetchTimer);
            this._networkPrefetchTimer = null;
        }

        this._networkPrefetchTimer = setTimeout(() => {
            this._networkPrefetchTimer = null;
            if (!this._isMounted || this._nextDeferredDescIndex >= this._deferredDescriptors.length) {
                return;
            }

            // Cancel any pending staggered timers from a previous round
            if (this._networkPrefetchStaggerTimers && this._networkPrefetchStaggerTimers.length > 0) {
                for (let i = 0; i < this._networkPrefetchStaggerTimers.length; i++) {
                    clearTimeout(this._networkPrefetchStaggerTimers[i]);
                }
                this._networkPrefetchStaggerTimers = [];
            }

            const start = this._nextDeferredDescIndex;
            const count = Math.min(4, this._deferredDescriptors.length - start);
            const lookahead = this._deferredDescriptors.slice(start, start + count);

            lookahead.forEach((descriptor, idx) => {
                const timer = setTimeout(() => {
                    if (this._isMounted) {
                        this._prefetchRow(descriptor);
                    }
                }, idx * 150);

                if (this._networkPrefetchStaggerTimers) {
                    this._networkPrefetchStaggerTimers.push(timer);
                }
            });
        }, delay);
    },

    /**
     * Displays or clears a loading indicator at the bottom scroll sentinel.
     * Provides visual feedback when user navigates to the bottom boundary.
     *
     * @param {boolean} loading - Whether to show the loading indicator
     * @private
     */
    _setSentinelLoading(loading) {
        const sentinel = this.$('#home-rows-sentinel');
        if (!sentinel) return;

        if (loading) {
            sentinel.innerHTML =
                '<div class="home-sentinel-loader" style="display:flex;align-items:center;justify-content:center;padding:20px 0;width:100%;">' +
                '<div class="loading-spinner-small"></div>' +
                '</div>';
        } else {
            sentinel.innerHTML = '';
        }
    },

    /**
     * Handles boundary D-pad Down navigation when the user is on the last visible row.
     * If a batch is already loading, sets the _autoFocusOnLoad flag so focus advances
     * immediately upon mount. If idle, kicks off the next batch with autofocus.
     *
     * @private
     */
    _handleBoundaryLeaveDown() {
        if (this._nextDeferredDescIndex >= this._deferredDescriptors.length) {
            return;
        }

        // Set autofocus flag and surface visual feedback
        this._autoFocusOnLoad = true;
        this._setSentinelLoading(true);

        if (!this._isDeferredLoading) {
            this._loadNextDeferredBatch(true);
        }
    }
};
