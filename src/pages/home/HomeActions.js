import { bindBrowseCards } from '../browse/shared/BrowseRow.js';
import { cardRoute, isPersonType } from '../shared/CardRoute.js';
import { bindMediaActions } from '../../ui/MediaCardActions.js';
import { state } from '../../core/StateManager.js';
import { router } from '../../core/Router.js';
import { storage } from '../../utils/StorageService.js';
import { quickPlayItem } from '../../utils/QuickPlay.js';
import { isHssPseudoId } from '../../utils/HomeScreenSectionsMapper.js';
import { log } from './HomeConfig.js';

export const HomeActions = {
    /** Delegate to the stable page so newly mounted and recycled cards work too. */
    _attachDelegatedListeners() {
        const container = this.$('#home-rows');
        if (!container) return;
        const refresh = (itemId) => this._applyPendingItemChanges(null, new Set([itemId]), false, true);
        bindMediaActions(this, {
            groups: () => Array.from(this._rowRegistry.values(), (entry) => entry.virtualRow?.items),
            accept: (card) =>
                container.contains(card) &&
                card.dataset.contextType !== 'library' &&
                !isHssPseudoId(card.dataset.itemId),
            remember: (card) => this._rememberHomeCard(card),
            refresh,
            options: {
                reconcile: (full) => this._reconcileItemWithLastStopped(full),
                onUserData: (changed) => {
                    const changes = new Map([[changed.Id, { userData: changed.UserData, seriesId: changed.SeriesId }]]);
                    const parents = ['Series', 'Season'].includes(changed.Type) ? new Set([changed.Id]) : null;
                    return this._applyPendingItemChanges(changes, parents, false, false);
                }
            }
        });
        bindBrowseCards(container, this._rowRegistry, {
            activate: (card) => {
                this._rememberHomeCard(card);
                if (isHssPseudoId(card.dataset.itemId)) {
                    this._activateHssCard(card);
                    return;
                }
                const { contextType, collectionType, itemId, type, seriesId } = card.dataset;
                if (contextType === 'library') {
                    router.navigate(collectionType === 'livetv' ? '/livetv' : `/library/${itemId}`);
                } else if (type === 'Season' && seriesId) {
                    router.navigate(`/details/${seriesId}`);
                } else {
                    router.navigate(cardRoute(card.dataset));
                }
            },
            focus: (card, section) => this._checkNearbyRowPrefetch(section)
        });

        // ── Remote Play key → play the focused card directly ─────────────────
        // Mirrors the official Jellyfin app: pressing the dedicated Play (or
        // Play/Pause) key on a focused show/episode card starts playback without
        // first opening its details page. Both events are bound because remotes
        // expose either a discrete Play key (key:play) or a combined toggle
        // (key:playPause). Page._subscriptions auto-unbinds these on destroy.
        this.on('key:play', () => this._playFocusedCard());
        this.on('key:playPause', () => this._playFocusedCard());
    },

    _rememberHomeCard(card) {
        if (storage.getItem('pref:disableFocusRestore') === 'true') return;
        state.set('home:lastFocusedItem', {
            itemId: card.dataset.itemId,
            rowId: card.closest('section[data-row-id]')?.getAttribute('data-row-id') || null
        });
    },

    /**
     * Launch playback of the currently focused media card (remote Play key).
     * Skips cards that aren't directly playable (library folders, people).
     */
    _playFocusedCard() {
        const card = this.$('.media-card.focused');
        if (!card?.dataset?.itemId) {
            log.debug('Play key pressed but no focused media card');
            return;
        }

        const { itemId, type, contextType } = card.dataset;

        // Library/collection cards open a library view; people open a person
        // page — neither is directly playable, so let the Play key fall through.
        if (contextType === 'library') return;
        if (isPersonType(type)) return;
        // Home Screen Sections Discover / Upcoming cards have no playable item
        if (isHssPseudoId(itemId)) return;

        this._rememberHomeCard(card);
        log.info(`Play key: quick-playing focused card ${itemId} (${type || 'unknown'})`);
        quickPlayItem(itemId);
    },

    /**
     * Finds the registry entry for the row that contains a given card element.
     *
     * @param {HTMLElement} cardEl
     * @returns {{ descriptor: RowDescriptor, sectionEl: HTMLElement, virtualRow: VirtualCardRow }|null}
     */
    _getRowEntryForCard(cardEl) {
        const sectionEl = cardEl.closest('section[data-row-id]');
        if (!sectionEl) return null;
        const rowId = sectionEl.getAttribute('data-row-id');
        return this._rowRegistry.get(rowId) || null;
    }
};
