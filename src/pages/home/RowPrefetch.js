import { api } from '../../api/index.js';
import { storage } from '../../utils/StorageService.js';
import { fireHomeRowPrefetch, consumeHomeRowPrefetch } from '../../utils/HomeRowPrefetch.js';
import { log } from './HomeConfig.js';

export const RowPrefetch = {
    /**
     * Fire the Continue Watching / Next Up prefetch (delegates to the shared
     * HomeRowPrefetch coordinator, which App.init also calls at the earliest
     * boot moment so the requests overlap the HomePage chunk download and
     * lazy style loading). Idempotent: if the requests are already in flight
     * for this user, this is a no-op and the row fetchFns consume the
     * in-flight promises via _consumePrefetch().
     * @private
     */
    _fireRowPrefetch() {
        fireHomeRowPrefetch(api._userId);
    },

    /**
     * Consume an in-flight prefetch promise armed by the HomeRowPrefetch
     * coordinator. Returns the promise (still pending or already settled)
     * exactly once - the key is nulled after read so a later pipeline run
     * cannot reuse a stale response. Awaiting a rejected prefetch rethrows
     * into the row's normal error handling.
     * @param {string} key - 'merged' | 'resume' | 'nextUp'
     * @returns {Promise<Object>|null}
     * @private
     */
    _consumePrefetch(key) {
        return consumeHomeRowPrefetch(key, api._userId);
    },

    /**
     * Starts a single row's network fetch in the background WITHOUT touching the
     * DOM or consuming the deferred queue. The resulting promise is cached on the
     * descriptor so the later real load (_loadAndRenderRow) reuses it.
     *
     * This lets the network round-trip overlap with an in-flight scroll animation:
     * the data can be fully received by the time the scroll settles, so the
     * boundary keypress (D-pad past the last rendered row) no longer waits for a
     * network request before focus can move.
     *
     * @param {RowDescriptor} descriptor
     */
    _prefetchRow(descriptor) {
        if (descriptor._prefetchPromise) return descriptor._prefetchPromise;
        descriptor._prefetchPromise = descriptor.fetchFn().catch((err) => {
            log.warn(`Prefetch failed for row "${descriptor.id}"`, err);
            return null;
        });
        return descriptor._prefetchPromise;
    },

    /**
     * Pre-fetches all visible latest library rows in 1 single HTTP request via Litefin plugin.
     * @param {RowDescriptor[]} descriptors
     */
    async _preFetchLatestRows(descriptors) {
        const useBatchPlugin = storage.getItem('pref:useBatchLatestPlugin') !== 'false';
        if (!useBatchPlugin) return;

        const latestDescriptors = (descriptors || []).filter((d) => d.id?.startsWith('latest-'));
        if (latestDescriptors.length === 0) return;

        const libraryIds = latestDescriptors.map((d) => d.id.replace('latest-', ''));
        // Resolve whether watched content should be omitted from batch pre-fetch
        const hidePlayed = this._shouldHidePlayedInLatest();
        // Ensure we read the canonical pref:homeRowsLimit user preference (defaulting to 12)
        const homeRowLimit = parseInt(storage.getItem('pref:homeRowsLimit') || '12', 10);

        try {
            const batchMap = await api.getBatchLatest(libraryIds, {
                limit: homeRowLimit,
                // Append rating fields when card rating badges are enabled, so the
                // pre-fetched latest rows already carry the scores they need to render.
                fields: `BackdropImageTags,ParentBackdropImageTags,Tags,Status,EndDate,SeriesPrimaryImageTag${storage.getItem('pref:cardRatingsEnabled') === 'true' ? ',CommunityRating,CriticRating' : ''}`,
                ...(hidePlayed ? { isPlayed: false } : {})
            });

            if (batchMap) {
                const normalizedMap = {};
                for (const [key, val] of Object.entries(batchMap)) {
                    normalizedMap[key.replace(/-/g, '').toLowerCase()] = val;
                }

                latestDescriptors.forEach((d) => {
                    const libId = d.id.replace('latest-', '').replace(/-/g, '').toLowerCase();
                    if (normalizedMap[libId]) {
                        const items = normalizedMap[libId];
                        items.forEach((item) => {
                            if (item.Id) item.Id = String(item.Id).replace(/-/g, '').toLowerCase();
                            if (item.ServerId) item.ServerId = String(item.ServerId).replace(/-/g, '').toLowerCase();
                        });
                        d._preFetchedItems = items;
                    }
                });
            }
        } catch (err) {
            log.debug('Batch latest pre-fetch skipped or unavailable', err);
        }
    },

    /**
     * Loads remaining priority groups in the background after the splash overlay
     * has been hidden. Rows within each priority group fire in parallel, but groups
     * run sequentially to avoid overwhelming the TV's limited HTTP connection pool.
     *
     * Once all background rows complete, runs post-render cleanup (prewarm scroll
     * cache, markReady, save page cache, library thumb enrichment).
     *
     * @param {number[]} remainingPriorities - Priority values to load
     * @param {Map<number, RowDescriptor[]>} priorityGroups
     */
    async _loadBackgroundRows(remainingPriorities, priorityGroups) {
        for (const p of remainingPriorities) {
            if (!this._isMounted) return;
            const group = priorityGroups.get(p);
            if (group) {
                // Stagger row DOM mounts when a priority bucket contains multiple rows
                if (group.length > 1) {
                    this._rowRenderGateActive = true;
                    this._hasRenderedRowInTurn = false;
                }
                try {
                    await Promise.all(group.map((d) => this._loadAndRenderRow(d)));
                } finally {
                    this._rowRenderGateActive = false;
                    this._hasRenderedRowInTurn = false;
                }
            }
        }

        // ─── Post-background cleanup ──────────────────────────────────────
        if (!this._isMounted) return;

        // Mark ready right away and defer the full-row offsetTop walk + cache
        // write until idle so scrolling stays free of synchronous layout flushes.
        this.restoreScrollFocusWhenReady();
        this.markReady();
        this._scheduleDeferredBatchCacheRefresh();
    },

    /**
     * Proactive lookahead prefetch: triggers loading of the next deferred row
     * whenever the user focuses a row within 2 rows of the last rendered section.
     * This ensures the row below is always mounted and ready before navigation occurs.
     *
     * @param {HTMLElement} sectionEl
     * @private
     */
    _checkNearbyRowPrefetch(sectionEl) {
        if (this._isDeferredLoading || this._nextDeferredDescIndex >= this._deferredDescriptors.length) {
            return;
        }

        const container = this.$('#home-rows');
        if (!container) return;

        const liveSections = Array.from(container.querySelectorAll('section[data-row-id]:not(.media-row--skeleton)'));
        const currentIndex = liveSections.indexOf(sectionEl);
        if (currentIndex === -1) return;

        // If the focused section is near the bottom (within 2 rows of the end),
        // proactively mount the next deferred row in the background ahead of time.
        if (currentIndex >= liveSections.length - 2) {
            this._loadNextDeferredBatch(false);
        }
    }
};
