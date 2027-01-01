import { focusManager } from '../../ui/FocusManager.js';
import { idleGate } from '../../utils/IdleGate.js';
import { log } from './HomeConfig.js';

export const RowLoading = {
    /**
     * Serializes row DOM builds across separate macrotask turns when a parallel
     * batch resolves together (e.g. cached or `/Litefin/Items/Latest` rows).
     * The first row renders synchronously without delay; each subsequent row
     * yields via `setTimeout(0)` so input/compositing never wait behind 6+ rows.
     *
     * @private
     * @returns {Promise<void>}
     */
    _acquireRowRenderTurn() {
        const nextTurn = this._rowRenderQueue.then(() => {
            if (!this._isMounted || !this._rowRenderGateActive) {
                return undefined;
            }
            if (!this._hasRenderedRowInTurn) {
                this._hasRenderedRowInTurn = true;
                return undefined;
            }
            return new Promise((resolve) => setTimeout(resolve, 0));
        });
        // Keep queue settled even if an upstream caller is interrupted
        this._rowRenderQueue = nextTurn.catch(() => {});
        return nextTurn;
    },

    /**
     * Loads data for a single row descriptor, then replaces its skeleton
     * placeholder with the fully rendered VirtualCardRow.
     *
     * This is the core of the progressive render pattern. Each row is
     * completely independent — a slow network request for one row does NOT
     * block other rows from appearing.
     *
     * @param {RowDescriptor} descriptor
     * @returns {Promise<boolean>} true when the row was actually rebuilt from
     *   fresh data this call; false when it was skipped (duplicate, empty, or failed)
     */
    async _loadAndRenderRow(descriptor) {
        if (!this._isMounted) return false;

        // Defensive guard: if row is already fully rendered in the registry, avoid duplicate load
        if (this._rowRegistry.has(descriptor.id)) {
            return false;
        }

        try {
            // Fetch this row's data via its individual fetch function.
            // A background prefetch (see _prefetchRow) may already have the request
            // in flight — reuse that promise so the network round-trip overlaps
            // with whatever triggered this load instead of restarting from zero.
            const items = await (descriptor._prefetchPromise || descriptor.fetchFn());

            if (!this._isMounted) return false;

            // If the fetch returned no items, remove the skeleton placeholder
            if (!items || items.length === 0) {
                // Drop the skeleton's FocusManager registration before removing
                // its DOM container (skeleton sections are real nav targets now)
                focusManager.unregister(`home-row-${descriptor.id}`);
                const placeholder = this.$(`[data-row-id="${descriptor.id}"]`);
                if (placeholder) {
                    placeholder.remove();
                }
                log.debug(`Row "${descriptor.id}" has no items, removed placeholder.`);
                this._checkFocusRestoration(descriptor.id, false);

                // Relink remaining rows so the new top row connects to home-hero
                const container = this.$('#home-rows');
                if (container) {
                    const firstRow =
                        container.querySelector('section[data-row-id]:not(.media-row--skeleton)') ||
                        container.querySelector('section[data-row-id]');
                    if (firstRow) {
                        const firstRowId = firstRow.getAttribute('data-row-id');
                        this._relinkAdjacentSections(container, firstRow, firstRowId);
                    }
                }
                return false;
            }

            // Wait for our staggered macrotask turn when batch-mounting multiple rows
            if (this._rowRenderGateActive) {
                await this._acquireRowRenderTurn();
                if (!this._isMounted || this._rowRegistry.has(descriptor.id)) {
                    return false;
                }
            }

            // Find the placeholder and replace it with a live row
            this._renderRow(descriptor, items);

            // Gate speculative image pre-warming behind idleGate so row card decoding
            // and ScrollController animations on /home never compete with background bursts.
            const prewarmTask = idleGate.runWhenIdle(
                () => {
                    if (this._isMounted) {
                        this._preWarmImagesForRow(descriptor, items);
                    }
                },
                4000,
                0
            );
            if (prewarmTask && this._rowPrewarmTasks) {
                this._rowPrewarmTasks.push(prewarmTask);
            }
            this._checkFocusRestoration(descriptor.id, true);
            return true;
        } catch (error) {
            log.error(`Failed to load row "${descriptor.id}"`, error);

            // Remove the failed row's skeleton so we don't show an empty shimmer forever
            focusManager.unregister(`home-row-${descriptor.id}`);
            const placeholder = this.$(`[data-row-id="${descriptor.id}"]`);
            if (placeholder) {
                placeholder.remove();
            }
            this._checkFocusRestoration(descriptor.id, false);
            return false;
        }
    }
};
