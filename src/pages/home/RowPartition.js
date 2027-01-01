import { EAGER_ROW_COUNT, EAGER_PREFETCH_CAP } from './HomeConfig.js';

export const RowPartition = {
    /**
     * Groups an array of RowDescriptors by their `priority` value.
     * Returns a Map<number, RowDescriptor[]> in insertion order (already sorted).
     *
     * @param {RowDescriptor[]} descriptors - Pre-sorted by priority
     * @returns {Map<number, RowDescriptor[]>}
     */
    _groupByPriority(descriptors) {
        const groups = new Map();
        for (const descriptor of descriptors) {
            if (!groups.has(descriptor.priority)) {
                groups.set(descriptor.priority, []);
            }
            groups.get(descriptor.priority).push(descriptor);
        }
        return groups;
    },

    /**
     * Replaces each descriptor's fetchFn to return cached items instantly.
     * @param {RowDescriptor[]} descriptors
     * @param {Object<string, Array>} rowCache - Row ID -> items map
     * @param {Object<string, string>} [rowTitles] - Row ID -> title for rows whose title is resolved while fetching
     */
    _applyCachedRowData(descriptors, rowCache, rowTitles) {
        for (const desc of descriptors) {
            const cachedItems = rowCache[desc.id];
            if (cachedItems) {
                // Mark as already resolved in memory so Step 5 mounts cached rows eagerly.
                desc._hasCachedData = true;
                desc.fetchFn = () => Promise.resolve(cachedItems);
                if (rowTitles && rowTitles[desc.id]) desc.title = rowTitles[desc.id];
            }
        }
    },

    /**
     * Returns true when a row descriptor's data is already resolved in memory
     * (page cache restore, batch /Litefin/Items/Latest pre-fetch, in-memory library list,
     * or boot-prefetched Continue Watching / Next Up) so mounting it before splash
     * dismissal avoids late mid-scroll DOM insertion without extra network stalls.
     *
     * @param {RowDescriptor} descriptor - Row descriptor to inspect
     * @returns {boolean}
     * @private
     */
    _isDescriptorEagerReady(descriptor) {
        if (!descriptor) return false;
        if (descriptor._hasCachedData || Array.isArray(descriptor._preFetchedItems)) {
            return true;
        }
        return descriptor.id === 'my-media' || descriptor.id === 'resume' || descriptor.id === 'next-up';
    },

    /**
     * Computes how many leading descriptors to mount eagerly before hiding splash.
     * Covers EAGER_ROW_COUNT (6), expands across pre-fetched/in-memory rows up to
     * EAGER_PREFETCH_CAP (10) without letting an un-cached row block subsequent
     * in-memory rows, and honors any saved focus restoration target.
     *
     * @param {RowDescriptor[]} descriptors - Ordered list of home row descriptors
     * @param {number} targetIndex - Index of focus restoration target, or -1
     * @returns {number} Number of leading descriptors to mount eagerly
     * @private
     */
    _resolveEagerRowCount(descriptors, targetIndex) {
        let eagerCount = Math.min(EAGER_ROW_COUNT, descriptors.length);
        const prefetchCap = Math.min(EAGER_PREFETCH_CAP, descriptors.length);

        // Scan up to prefetchCap: if any row is eager-ready (e.g. pre-fetched
        // /Litefin/Items/Latest rows or cached data), expand eagerCount to cover it
        // so an earlier un-cached row never blocks in-memory rows from mounting eagerly.
        for (let i = eagerCount; i < prefetchCap; i++) {
            if (this._isDescriptorEagerReady(descriptors[i])) {
                eagerCount = i + 1;
            }
        }

        if (targetIndex !== -1 && targetIndex >= eagerCount) {
            eagerCount = targetIndex + 1;
        }

        return eagerCount;
    }
};
