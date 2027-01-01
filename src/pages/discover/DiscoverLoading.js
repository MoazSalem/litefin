import { focusManager } from '../../ui/FocusManager.js';
import { i18n } from '../../utils/i18n.js';
import { resolveDiscoverRows } from './DiscoverRowSet.js';
import { INITIAL_ROW_COUNT } from './DiscoverConfig.js';

const BATCH_ROW_COUNT = 3;

// DiscoverRowSet converts endpoint failures to empty rows. Preserve the definition
// index even when a later request completes first.
async function loadRow(def, index) {
    return { def, items: await def.load(), index };
}

export const DiscoverLoading = {
    /**
     * Resolves the ordered row list (Seerr discover sliders or built-in rows).
     * @param {Object} [cached] - Row set cache entry from the page cache; skips the network when given.
     * @private
     */
    async _resolveRows(cached) {
        const { rows, cacheEntry } = await resolveDiscoverRows(cached === undefined ? {} : { cached });
        this._rows = rows;
        this._rowSetCache = cacheEntry;
    },

    _mountLoadedRows(results) {
        let count = 0;
        let firstKey = null;
        for (const { def, items, index } of results) {
            if (!items || !items.length) continue;
            this._renderAndMountRow(def, items, index);
            count++;
            if (!firstKey) firstKey = def.key;
        }
        return { count, firstKey };
    },

    /**
     * Loads the initial prioritized batch of discovery rows (Recently Added, My Requests, Watchlist).
     * If a target row key is specified for focus restoration, extends the initial batch to include that row.
     * @param {string|null} [targetRowKey=null] - Target row to prioritize if restoring focus.
     * @private
     */
    async _loadInitialRows(targetRowKey = null) {
        // Lock loading mutex to prevent any concurrent background/sentinel triggers
        this._isLoadingMore = true;
        this._hideMessage();

        // Determine how many initial rows to fetch (extend if focus restoration targets a deeper row)
        let initialTargetCount = INITIAL_ROW_COUNT;
        if (targetRowKey) {
            const targetDefIndex = this._rows.findIndex((d) => d.key === targetRowKey);
            if (targetDefIndex !== -1) {
                initialTargetCount = Math.min(this._rows.length, Math.max(INITIAL_ROW_COUNT, targetDefIndex + 1));
            }
        }

        // Fetch initial prioritized batch in parallel
        const initialBatch = this._rows.slice(0, initialTargetCount);
        this._nextRowIndexToLoad = initialTargetCount;

        const results = await Promise.all(initialBatch.map((def, idx) => loadRow(def, idx)));

        if (this._isDestroyed) {
            this._isLoadingMore = false;
            return;
        }

        // Render each populated row in strict descriptor sequence
        let renderedCount = this._mountLoadedRows(results).count;

        // If the initial batch yielded fewer than 2 populated rows, fetch next rows progressively
        while (renderedCount < 2 && this._nextRowIndexToLoad < this._rows.length && !this._isDestroyed) {
            const nextIdx = this._nextRowIndexToLoad++;
            const def = this._rows[nextIdx];
            const res = await loadRow(def, nextIdx);

            renderedCount += this._mountLoadedRows([res]).count;
        }

        // If no items were found across all available rows, display a failure message
        if (renderedCount === 0 && this._nextRowIndexToLoad >= this._rows.length) {
            this._showMessage(i18n.t('SeerrLoadFailed'), false);
            this._isLoadingMore = false;
            return;
        }

        // Rebuild the vertical D-pad navigation chain across all mounted rows
        this._rebuildNavigationChain();

        // Snapshot loaded rows into in-memory page cache
        this._savePageCache();

        // Release the initial loading lock so subsequent scrolling can trigger next batches
        this._isLoadingMore = false;
    },

    /**
     * Lazily loads the next batch of discovery rows as the user scrolls or approaches the bottom.
     * @param {boolean} [autoFocus=false] - Whether to shift focus to the newly added row.
     * @private
     */
    async _loadNextBatch(autoFocus = false) {
        if (this._isLoadingMore || this._isDestroyed) return;
        if (this._nextRowIndexToLoad >= this._rows.length) return;

        this._isLoadingMore = true;

        const startIndex = this._nextRowIndexToLoad;
        const endIndex = Math.min(startIndex + BATCH_ROW_COUNT, this._rows.length);
        const batchDefs = this._rows.slice(startIndex, endIndex);
        this._nextRowIndexToLoad = endIndex;

        // Fetch the batch in parallel
        const results = await Promise.all(batchDefs.map((def, i) => loadRow(def, startIndex + i)));

        if (this._isDestroyed) {
            this._isLoadingMore = false;
            return;
        }

        const { firstKey: addedFirstKey } = this._mountLoadedRows(results);

        // Re-link the vertical navigation chain with the new rows
        this._rebuildNavigationChain();

        // Update in-memory cache with newly loaded rows
        this._savePageCache();

        // If requested, navigate to the first newly added row
        if (autoFocus && addedFirstKey) {
            this.setActiveSection(`discover-row-${addedFirstKey}`);
            const entry = this._rowRegistry.get(addedFirstKey);
            if (entry) {
                const initialNode = entry.virtualRow.domNodes.get(0) || entry.sectionEl.querySelector('.media-card');
                if (initialNode) focusManager.focusElement(initialNode);
            }
        }

        this._isLoadingMore = false;
    },

    /**
     * Checks if there are more row descriptors waiting to be fetched.
     * @returns {boolean}
     * @private
     */
    _hasMoreRows() {
        return this._nextRowIndexToLoad < this._rows.length;
    },

    /**
     * Schedules a low-priority background prefetch for the next row batch.
     * @private
     */
    _scheduleIdlePrefetch() {
        if (this._idlePrefetchTimer) clearTimeout(this._idlePrefetchTimer);
        this._idlePrefetchTimer = setTimeout(() => {
            if (!this._isDestroyed && this._hasMoreRows()) {
                this._loadNextBatch(false);
            }
        }, 1200);
    },

    /**
     * Sets up the IntersectionObserver on the bottom sentinel element to trigger
     * lazy loading as the user scrolls down.
     * @private
     */
    _setupScrollObserver() {
        const sentinel = this.$('#discover-sentinel');
        if (!sentinel || typeof IntersectionObserver === 'undefined') return;

        if (this._sentinelObserver) {
            this._sentinelObserver.disconnect();
        }

        // Trigger loading when the sentinel is within 600px of entering the viewport
        this._sentinelObserver = new IntersectionObserver(
            (entries) => {
                const entry = entries[0];
                if (entry && entry.isIntersecting && !this._isLoadingMore && this._hasMoreRows()) {
                    this._loadNextBatch(false);
                }
            },
            { rootMargin: '600px 0px', threshold: 0.01 }
        );

        this._sentinelObserver.observe(sentinel);
    },

    _stopRowLoading() {
        if (this._idlePrefetchTimer) clearTimeout(this._idlePrefetchTimer);
        if (this._sentinelObserver) {
            this._sentinelObserver.disconnect();
            this._sentinelObserver = null;
        }
    }
};
