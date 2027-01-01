import { bindBrowseCards } from '../browse/shared/BrowseRow.js';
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
            remember: (card) => this._rememberDiscoverCard(card)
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

        bindBrowseCards(container, this._rowRegistry, {
            activate: (card) => {
                this._rememberDiscoverCard(card);
                this._openDiscoverItem(card.dataset.itemId);
            },
            focus: (card, section, rowId, row) => {
                if (row && storage.getItem('pref:disableFocusRestore') !== 'true') {
                    rememberCard(rowId, card.dataset.itemId, row.currentIndex);
                }
                const index = this._orderedRowKeys.indexOf(rowId);
                if (index !== -1 && index >= this._orderedRowKeys.length - 2 && this._hasMoreRows()) {
                    this._loadNextBatch(false);
                }
            }
        });
    },

    _rememberDiscoverCard(card) {
        if (storage.getItem('pref:disableFocusRestore') === 'true') return;
        const rowId = card.closest('section[data-row-id]')?.getAttribute('data-row-id');
        if (rowId) rememberCard(rowId, card.dataset.itemId, this._rowRegistry.get(rowId)?.virtualRow.currentIndex || 0);
    },

    _openDiscoverItem(itemId) {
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
    }
};
