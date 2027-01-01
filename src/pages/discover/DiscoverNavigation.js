import { focusManager } from '../../ui/FocusManager.js';
import { state } from '../../core/StateManager.js';
import { storage } from '../../utils/StorageService.js';

export const DiscoverNavigation = {
    /**
     * Rebuilds the bidirectional vertical navigation chain across all mounted rows.
     * Ensures leaveUp and leaveDown seamlessly link adjacent visible sections.
     * @private
     */
    _rebuildNavigationChain() {
        const container = this.$('#discover-rows');
        if (!container) return;

        // Query the live DOM order of all mounted discovery rows
        const currentSections = Array.from(container.querySelectorAll('section[data-row-id]'));
        this._orderedRowKeys = currentSections.map((el) => el.getAttribute('data-row-id')).filter(Boolean);

        const rowCount = this._orderedRowKeys.length;

        // Update each focus section configuration with its true adjacent neighbors
        this._orderedRowKeys.forEach((key, index) => {
            const sectionName = `discover-row-${key}`;
            const config = focusManager.getSectionConfig(sectionName);
            if (!config) return;

            const prevKey = index > 0 ? this._orderedRowKeys[index - 1] : null;
            const nextKey = index < rowCount - 1 ? this._orderedRowKeys[index + 1] : null;

            config.leaveUp = prevKey ? `discover-row-${prevKey}` : null;
            config.leaveDown = nextKey ? `discover-row-${nextKey}` : null;

            // If this is the last rendered row but more descriptors exist, trigger on-demand load when navigating down
            if (!nextKey && this._hasMoreRows()) {
                config.leaveDown = () => {
                    this._loadNextBatch(true);
                    return false;
                };
            }

            focusManager.register(sectionName, config.container, config);
        });

        // Invalidate FocusManager cache so updated leaveUp/leaveDown take effect immediately
        focusManager.invalidateCache();
    },

    /**
     * Smoothly restores focus and scroll position to the target row and card.
     * Keeps loading state active during alignment to prevent jumping/flashing.
     * @param {string|null} targetRowKey - The key of the row to focus (e.g. 'movies').
     * @param {Object|null} savedFocusObj - State containing rowId, itemId, and card index.
     * @private
     */
    _restoreFocusTarget(targetRowKey, savedFocusObj) {
        if (!targetRowKey || storage.getItem('pref:disableFocusRestore') === 'true') {
            if (this._orderedRowKeys.length > 0) {
                this.setActiveSection(`discover-row-${this._orderedRowKeys[0]}`);
            }
            this.setLoading(false);
            this.markReady();
            return;
        }

        const sectionName = `discover-row-${targetRowKey}`;
        const rowEntry = this._rowRegistry.get(targetRowKey);

        if (rowEntry && rowEntry.virtualRow) {
            // Determine target card index (from savedFocusObj, itemId, or pendingNavState)
            let targetIdx = savedFocusObj?.index;
            if (targetIdx == null && savedFocusObj?.itemId) {
                const foundIdx = rowEntry.virtualRow.items.findIndex(
                    (item) =>
                        String(item.Id) === String(savedFocusObj.itemId) ||
                        String(item._tmdbId) === String(savedFocusObj.itemId)
                );
                if (foundIdx !== -1) targetIdx = foundIdx;
            }
            if (targetIdx == null && this._pendingNavState?.focusElementIndex != null) {
                targetIdx = this._pendingNavState.focusElementIndex;
            }
            if (targetIdx == null || isNaN(targetIdx)) {
                targetIdx = 0;
            }

            // Ensure virtual card DOM node is created and mounted in track
            rowEntry.virtualRow._updateWindow(targetIdx);
            rowEntry.virtualRow.currentIndex = targetIdx;
            rowEntry.virtualRow._hasBeenFocused = true;

            // Set active section without triggering premature focus event
            this.setActiveSection(sectionName, false);

            // Directly focus target node with instantScroll
            const cardNode =
                rowEntry.virtualRow.domNodes.get(targetIdx) ||
                rowEntry.sectionEl.querySelector(`[data-virtual-index="${targetIdx}"]`);
            if (cardNode) {
                focusManager.focusElement(cardNode, { instantScroll: true });
            }

            // Clean up state key
            state.delete('discover:lastFocusedItem');
        } else if (this._orderedRowKeys.length > 0) {
            this.setActiveSection(`discover-row-${this._orderedRowKeys[0]}`);
        }

        // Apply scroll position from pending navigation state if available
        if (this._pendingNavState && this._pendingNavState.scrollTop > 0) {
            const scrollContainer = this.el.querySelector('.page-content') || this.el;
            if (scrollContainer) {
                scrollContainer.scrollTop = this._pendingNavState.scrollTop;
            }
            this._pendingNavState = null;
        }

        // Reveal the page now that focus and scroll are in place
        requestAnimationFrame(() => {
            if (this._isDestroyed) return;
            this.setLoading(false);
            this.markReady();
        });
    },

    /**
     * Serializes page navigation state for Router history snapshots.
     * @returns {Object}
     */
    getNavigationState() {
        return {
            nextRowIndexToLoad: this._nextRowIndexToLoad,
            lastFocusedItem: state.get('discover:lastFocusedItem')
        };
    },

    /**
     * Restores page navigation state on back-navigation.
     * @param {Object} pageState
     */
    setNavigationState(pageState) {
        if (pageState && pageState.lastFocusedItem) {
            state.set('discover:lastFocusedItem', pageState.lastFocusedItem);
        }
    }
};
