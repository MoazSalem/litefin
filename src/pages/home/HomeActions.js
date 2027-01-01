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
            groups: () => Array.from(this._rowRegistry.values(), entry => entry.virtualRow?.items),
            accept: card => container.contains(card) && card.dataset.contextType !== 'library' && !isHssPseudoId(card.dataset.itemId),
            remember: card => state.set('home:lastFocusedItem', {
                itemId: card.dataset.itemId, rowId: card.closest('section[data-row-id]')?.dataset.rowId
            }),
            refresh,
            options: {
                reconcile: full => this._reconcileItemPlaybackState(full),
                onUserData: changed => {
                    const changes = new Map([[changed.Id, { userData: changed.UserData, seriesId: changed.SeriesId }]]);
                    const parents = ['Series', 'Season'].includes(changed.Type) ? new Set([changed.Id]) : null;
                    return this._applyPendingItemChanges(changes, parents, false, false);
                }
            }
        });
        let lastActivateTime = 0;

        const handleActivate = (e) => {
            const card = e.target.closest('.media-card');
            if (!card?.dataset?.itemId) return;

            const now = Date.now();
            // Debounce to prevent double-navigation on hardware that fires both events
            if (now - lastActivateTime < 400) return;
            lastActivateTime = now;

            // Stop propagation to avoid bubbling to unwanted handlers
            e.stopPropagation();

            // Save focused item + its row ID for exact focus restoration on back-nav
            if (storage.getItem('pref:disableFocusRestore') !== 'true') {
                const sectionEl = card.closest('section[data-row-id]');
                const rowId = sectionEl ? sectionEl.getAttribute('data-row-id') : null;

                state.set('home:lastFocusedItem', {
                    itemId: card.dataset.itemId,
                    rowId
                });
            }

            // Home Screen Sections Discover / Upcoming cards are not library items
            if (isHssPseudoId(card.dataset.itemId)) {
                this._activateHssCard(card);
                return;
            }

            // Navigate based on context type
            const ctxType = card.dataset.contextType;
            if (ctxType === 'library') {
                if (card.dataset.collectionType === 'livetv') {
                    router.navigate('/livetv');
                } else {
                    router.navigate(`/library/${card.dataset.itemId}`);
                }
            } else {
                const itemType = card.dataset.type;
                if (
                    itemType === 'Person' ||
                    itemType === 'MusicArtist' ||
                    itemType === 'Artist' ||
                    itemType === 'AlbumArtist'
                ) {
                    router.navigate(`/person/${card.dataset.itemId}`);
                } else if (itemType === 'Season' && card.dataset.seriesId) {
                    router.navigate(`/details/${card.dataset.seriesId}`);
                } else {
                    router.navigate(`/details/${card.dataset.itemId}`);
                }
            }
        };

        // Activate on click only (not mousedown) so drag-scrolling and long-press
        // hold gestures on media cards can resolve before navigation fires.
        container.addEventListener('click', handleActivate);

        // ── FocusIn → Sync VirtualCardRow index & lookahead prefetch ──────────
        // When focus jumps to a card via SpatialNavigator (bypassing onMove),
        // we must sync the VirtualCardRow's internal currentIndex to match.
        // We also check if the user is nearing the bottom of loaded rows so we
        // can mount the next deferred row in advance before they reach it.
        container.addEventListener('focusin', (e) => {
            if (!e.target.classList.contains('media-card')) return;

            const sectionEl = e.target.closest('section[data-row-id]');
            if (!sectionEl) return;

            const rowId = sectionEl.getAttribute('data-row-id');
            const rowEntry = this._rowRegistry.get(rowId);
            if (rowEntry) {
                rowEntry.virtualRow.syncIndexFromNode(e.target);
            }

            // Proactive lookahead: mount the next row early before user presses Down
            this._checkNearbyRowPrefetch(sectionEl);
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
        if (['Person', 'MusicArtist', 'Artist', 'AlbumArtist'].includes(type)) return;
        // Home Screen Sections Discover / Upcoming cards have no playable item
        if (isHssPseudoId(itemId)) return;

        // Persist focus for back-nav restoration, mirroring handleActivate().
        if (storage.getItem('pref:disableFocusRestore') !== 'true') {
            const sectionEl = card.closest('section[data-row-id]');
            state.set('home:lastFocusedItem', {
                itemId,
                rowId: sectionEl ? sectionEl.getAttribute('data-row-id') : null
            });
        }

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
