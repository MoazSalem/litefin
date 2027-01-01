import { bindMediaActions } from '../../ui/MediaCardActions.js';
import { router } from '../../core/Router.js';
import { state } from '../../core/StateManager.js';
import { storage } from '../../utils/StorageService.js';

function rememberCard(rowId, itemId, index) {
    state.set('discover:lastFocusedItem', { rowId, itemId, index });
}

export const DiscoverActions = {
    _bindMediaActions() {
        bindMediaActions(this, {
            groups: () => Array.from(this._rowRegistry.values(), (entry) => entry.virtualRow?.items),
            options: {
                onWatchlist: () => {
                    // Avoid writing the old watchlist back when the route is rebuilt.
                    this._watchlistChanged = true;
                    router.reload();
                }
            },
            remember: (card) => {
                const rowId = card.closest('section[data-row-id]')?.dataset.rowId;
                if (rowId)
                    rememberCard(
                        rowId,
                        card.dataset.itemId,
                        this._rowRegistry.get(rowId)?.virtualRow.currentIndex || 0
                    );
            }
        });
    },

    /**
     * Attaches event delegation on #discover-rows for fast card activation and index syncing.
     * Also triggers prefetching when focus approaches the bottom of rendered rows.
     * @private
     */
    _attachDelegatedListeners() {
        const container = this.$('#discover-rows');
        if (!container) return;

        let lastActivateTime = 0;
        const handleActivate = (e) => {
            const card = e.target.closest('.media-card');
            if (!card) return;

            const now = Date.now();
            if (now - lastActivateTime < 400) return;
            lastActivateTime = now;

            e.stopPropagation();

            const itemId = card.dataset.itemId;
            if (!itemId) return;

            const sectionEl = card.closest('section[data-row-id]');
            const rowId = sectionEl ? sectionEl.getAttribute('data-row-id') : null;
            const rowEntry = rowId ? this._rowRegistry.get(rowId) : null;
            const cardVirtualIndex = rowEntry ? rowEntry.virtualRow.currentIndex : 0;

            // Persist focused item state for seamless back-navigation restoration
            if (rowId && storage.getItem('pref:disableFocusRestore') !== 'true') {
                rememberCard(rowId, itemId, cardVirtualIndex);
            }

            // Find item in registry across all virtual rows
            let found = null;
            for (const [, entry] of this._rowRegistry) {
                found = entry.virtualRow.items.find((i) => i.Id === itemId);
                if (found) break;
            }

            if (!found) return;

            // Route based on item entity type
            if (found._isGenreCard) {
                router.navigate(
                    `/library/seerr?seerrType=genre&mediaType=${found._mediaType}&genreId=${found._genreId}&name=${encodeURIComponent(found.Name)}`
                );
            } else if (found._isStudioCard) {
                router.navigate(
                    `/library/seerr?seerrType=studio&studioId=${found._studioId}&name=${encodeURIComponent(found.Name)}`
                );
            } else if (found._isNetworkCard) {
                router.navigate(
                    `/library/seerr?seerrType=network&networkId=${found._networkId}&name=${encodeURIComponent(found.Name)}`
                );
            } else if (found._mediaType && found._tmdbId) {
                router.navigate(`/seerr/${found._mediaType}/${found._tmdbId}`);
            }
        };

        // Activate on click only so drag-scrolling and long-press hold gestures
        // on media cards can resolve before navigation fires.
        container.addEventListener('click', handleActivate);

        // Track focus in events to sync virtual index and check proximity for prefetching
        container.addEventListener('focusin', (e) => {
            if (!e.target.classList.contains('media-card')) return;
            const sectionEl = e.target.closest('section[data-row-id]');
            if (!sectionEl) return;
            const rowId = sectionEl.getAttribute('data-row-id');
            const rowEntry = this._rowRegistry.get(rowId);
            if (rowEntry) {
                rowEntry.virtualRow.syncIndexFromNode(e.target);

                if (storage.getItem('pref:disableFocusRestore') !== 'true') {
                    rememberCard(rowId, e.target.dataset.itemId, rowEntry.virtualRow.currentIndex);
                }
            }

            // If focus is near the bottom (within the last 2 mounted rows), trigger prefetching
            const rowIndex = this._orderedRowKeys.indexOf(rowId);
            if (rowIndex !== -1 && rowIndex >= this._orderedRowKeys.length - 2 && this._hasMoreRows()) {
                this._loadNextBatch(false);
            }
        });
    }
};
