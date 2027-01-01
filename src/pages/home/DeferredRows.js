import { eventBus } from '../../core/EventBus.js';
import { focusManager } from '../../ui/FocusManager.js';
import { scrollController } from '../../ui/ScrollController.js';
import { idleGate } from '../../utils/IdleGate.js';
import { markPerfOperation } from '../../utils/PerfMarker.js';
import { log } from './HomeConfig.js';

/**
 * Number of deferred rows to fetch per lazy-load batch.
 *
 * DEFERRED_BATCH_SIZE (2) applies to explicit user requests (D-pad boundary trigger)
 * so pressing Down mounts a comfortable buffer of rows instead of hitting a dead stop
 * on every single row. DEFERRED_BATCH_SIZE_BACKGROUND (2) applies to background prefetch.
 */
const DEFERRED_BATCH_SIZE = 2;
const DEFERRED_BATCH_SIZE_BACKGROUND = 2;

export const DeferredRows = {
    /**
     * Fetches and renders the next batch of deferred P2 descriptors.
     *
     * Called by:
     *   - The IntersectionObserver sentinel when the user scrolls near the bottom.
     *   - The D-pad leaveDown hook on the last rendered live row.
     *   - The idle prefetch timer (shortly after initial rows are painted).
     *
     * @param {boolean} [autoFocus=false] - Whether to move D-pad focus to the
     *   first newly rendered row (true when triggered by D-pad leaveDown).
     */
    async _loadNextDeferredBatch(autoFocus = false) {
        // Guard against concurrent fetches and stale callbacks after navigation
        if (this._isDeferredLoading || !this._isMounted) return;
        if (this._nextDeferredDescIndex >= this._deferredDescriptors.length) return;

        // If viewport is actively running a scroll animation and this isn't an explicit
        // user navigation request (autoFocus), defer the DOM render until scrolling settles.
        // Asynchronous network prefetching starts immediately so network latency overlaps
        // with the animation rather than stalling after the scroll finishes.
        const isScrollAnimating =
            (scrollController && scrollController.isAnimating) ||
            (typeof window !== 'undefined' && window.__scrollController && window.__scrollController.isAnimating);

        if (!autoFocus && isScrollAnimating) {
            // Kick off asynchronous HTTP prefetch for the next batch immediately
            const peekStart = this._nextDeferredDescIndex;
            const peekEnd = Math.min(peekStart + DEFERRED_BATCH_SIZE_BACKGROUND, this._deferredDescriptors.length);
            const peekBatch = this._deferredDescriptors.slice(peekStart, peekEnd);
            for (const d of peekBatch) {
                this._prefetchRow(d);
            }

            // Register a single-shot listener to mount immediately once the current scroll step finishes
            if (!this._pendingScrollFinishedBatch) {
                this._pendingScrollFinishedBatch = true;
                const onScrollFinish = () => {
                    this._pendingScrollFinishedBatch = false;
                    eventBus.off('scroll:finished', onScrollFinish);
                    if (
                        this._isMounted &&
                        !this._isDeferredLoading &&
                        this._nextDeferredDescIndex < this._deferredDescriptors.length
                    ) {
                        this._loadNextDeferredBatch(false);
                    }
                };
                eventBus.once('scroll:finished', onScrollFinish);
            }
            return;
        }

        this._isDeferredLoading = true;
        if (typeof markPerfOperation === 'function') markPerfOperation('HomePage._loadNextDeferredBatch');

        // Check if a pending boundary Down press requested autofocus
        let shouldAutoFocus = Boolean(autoFocus || this._autoFocusOnLoad);
        this._autoFocusOnLoad = false;

        // Slice out the next batch from the deferred descriptor queue.
        // Explicit user triggers consume DEFERRED_BATCH_SIZE (2) to ensure a smooth cushion
        const batchSize = shouldAutoFocus ? DEFERRED_BATCH_SIZE : DEFERRED_BATCH_SIZE_BACKGROUND;
        const startIdx = this._nextDeferredDescIndex;
        const endIdx = Math.min(startIdx + batchSize, this._deferredDescriptors.length);
        const batch = this._deferredDescriptors.slice(startIdx, endIdx);
        this._nextDeferredDescIndex = endIdx;

        log.debug(`Loading deferred batch [${startIdx}–${endIdx - 1}] (${batch.length} rows)`);

        // Insert placeholder sections for all batch rows up-front so
        // layout doesn't jump when each row resolves independently
        this._insertSkeletonRows(batch);

        // Move the sentinel below the newly inserted skeletons so the observer
        // fires at the correct position for the NEXT batch
        const sentinel = this.$('#home-rows-sentinel');
        const container = this.$('#home-rows');
        if (sentinel && container) {
            container.appendChild(sentinel);
        }

        // Track rendered rows for autofocus
        let firstRenderedDescId = null;
        let renderedCount = 0;

        // Progressive frame-by-frame rendering:
        // Spreads DOM element creation and VirtualCardRow instantiation across animation frames
        for (const descriptor of batch) {
            if (!this._isMounted) break;
            try {
                const rendered = await this._loadAndRenderRow(descriptor);
                if (rendered) {
                    renderedCount++;
                    if (!firstRenderedDescId) firstRenderedDescId = descriptor.id;
                }

                // Yield to the browser between row renders
                await new Promise((resolve) => requestAnimationFrame(resolve));
            } catch (err) {
                log.warn(`Deferred row "${descriptor.id}" failed`, err);
            }
        }

        // Re-check if a boundary Down press arrived mid-flight while this batch was mounting.
        // Captures any late D-pad trigger that occurred while earlier rows in this batch were awaiting.
        if (this._autoFocusOnLoad) {
            shouldAutoFocus = true;
            this._autoFocusOnLoad = false;
        }

        // If this batch was triggered by a user boundary press and all descriptors in the batch
        // were empty (e.g. 0-item plugin rows or empty libraries), automatically continue
        // consuming subsequent descriptors until at least 1 non-empty row renders or queue empties.
        while (
            shouldAutoFocus &&
            renderedCount === 0 &&
            this._isMounted &&
            this._nextDeferredDescIndex < this._deferredDescriptors.length
        ) {
            const nextDesc = this._deferredDescriptors[this._nextDeferredDescIndex++];
            this._insertSkeletonRows([nextDesc]);
            if (sentinel && container) {
                container.appendChild(sentinel);
            }
            try {
                const rendered = await this._loadAndRenderRow(nextDesc);
                if (rendered) {
                    renderedCount++;
                    if (!firstRenderedDescId) firstRenderedDescId = nextDesc.id;
                }
                await new Promise((resolve) => requestAnimationFrame(resolve));
            } catch (err) {
                log.warn(`Follow-up deferred row "${nextDesc.id}" failed`, err);
            }
        }

        // Clear sentinel loading state now that mounting is complete
        this._setSentinelLoading(false);

        if (!this._isMounted) {
            this._isDeferredLoading = false;
            return;
        }

        // Move D-pad focus to the first newly rendered row
        // Do NOT autofocus if a modal focus trap (e.g. ExitDialog) is open
        if (shouldAutoFocus && firstRenderedDescId && !focusManager.isTrapped()) {
            const entry = this._rowRegistry.get(firstRenderedDescId);
            if (entry && entry.sectionEl) {
                const rowId = firstRenderedDescId;
                this.setActiveSection(`home-row-${rowId}`);
                const firstCard = entry.sectionEl.querySelector('.media-card');
                if (firstCard) {
                    focusManager.focusElement(firstCard);
                }
            }
        }

        this._isDeferredLoading = false;
        this._lastDeferredBatchAt = Date.now();

        // If there are still rows left, schedule the next idle row prefetch
        // and keep asynchronous network prefetching replenished ahead of navigation
        if (this._nextDeferredDescIndex < this._deferredDescriptors.length) {
            this._scheduleDeferredBatchFollowup();
            this._scheduleDeferredNetworkPrefetch(200);
        } else {
            // All deferred rows are loaded — queue cache serialization and scroll-cache
            // prewarming ONCE here behind an idle task instead of running them after
            // intermediate batches. Finalize readiness immediately.
            this._scheduleDeferredBatchCacheRefresh();
            this.restoreScrollFocusWhenReady();
            this.markReady();
        }
    },

    /**
     * Queues a deduplicated idle task that prewarms the ScrollController offset
     * cache and serializes the page cache for back-navigation.
     *
     * Both operations walk every rendered row and are far too expensive to run
     * synchronously inside `_loadNextDeferredBatch()` while the user is holding
     * Down at the bottom of the page.
     *
     * @private
     */
    _scheduleDeferredBatchCacheRefresh() {
        if (this._deferredCacheTask) return; // one pending task covers all batches

        this._deferredCacheTask = idleGate.runWhenIdle(
            () => {
                this._deferredCacheTask = null;
                if (!this._isMounted) return;

                // Re-defer if a scroll animation resumed right as the idle callback fired
                if (scrollController && scrollController.isAnimating) {
                    this._scheduleDeferredBatchCacheRefresh();
                    return;
                }

                this._prewarmScrollCache();

                if (!this._wasPageCached) {
                    this._savePageCache();
                }
            },
            2000,
            0 // unbounded: wait for a genuinely quiet UI
        );
    },

    /**
     * Sets up the IntersectionObserver on #home-rows-sentinel.
     * Triggers _loadNextDeferredBatch() as the user scrolls near the bottom
     * of the last rendered P2 batch. Mirrors DiscoverPage._setupScrollObserver().
     * @private
     */
    _setupHomeScrollObserver() {
        const sentinel = this.$('#home-rows-sentinel');
        if (!sentinel || typeof IntersectionObserver === 'undefined') return;

        // Disconnect any previously-attached observer before creating a new one
        if (this._homeSentinelObserver) {
            this._homeSentinelObserver.disconnect();
        }

        // rootMargin '1200px 0px' triggers loading 3 full row heights before the sentinel
        // enters the viewport, giving ample lookahead before the user scrolls near the bottom.
        this._homeSentinelObserver = new IntersectionObserver(
            (entries) => {
                const entry = entries[0];
                if (
                    entry &&
                    entry.isIntersecting &&
                    !this._isDeferredLoading &&
                    this._nextDeferredDescIndex < this._deferredDescriptors.length
                ) {
                    this._loadNextDeferredBatch(false);
                }
            },
            { rootMargin: '1200px 0px', threshold: 0.01 }
        );

        this._homeSentinelObserver.observe(sentinel);
        log.debug('Home scroll sentinel observer attached');
    }
};
