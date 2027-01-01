import { router } from '../../../core/Router.js';
import CardRenderer from '../../../utils/CardRenderer.js';
import { lazyLoader } from '../../../utils/LazyLoader.js';
import { loadVisibleLibraryPosters } from '../../../utils/LibraryPosterResume.js';
import { storage } from '../../../utils/StorageService.js';
import { eventBus } from '../../../core/EventBus.js';
import { log } from '../LibraryConfig.js';

export const LibraryKeepAlive = {
    /**
     * The library stays alive behind details/person/season pages so Back is
     * instant (follows the library cache preference, like today's Back restore).
     * @returns {boolean}
     */
    canKeepAlive(destPath = '') {
        // Not through playback: played state and progress in the grid would go stale
        if (destPath.indexOf('/player') === 0) return false;
        return !this._isDestroyed && storage.getItem('pref:disableLibraryCache') !== 'true';
    },

    /**
     * Leaving for a sub-page ends fast-scroll mode: its image hold is app-wide and
     * would keep the page opened on top from loading its first images.
     */
    onSuspend() {
        this._cancelPosterResume();
        this._cancelFastScroll();
        if (this._cancelDeferredRowLoad) {
            this._cancelDeferredRowLoad();
            this._cancelDeferredRowLoad = null;
        }
        this._deferredRowLoad = null;

        // Track item mutations while suspended so resume applies exact patches
        // or targeted refreshes without throwing away the kept-alive grid.
        this._pendingUserDataChanges = new Map();
        this._pendingMetadataIds = new Set();
        this._pendingMetadataAll = false;

        this._onHiddenUserDataChange = (payload) => {
            if (!payload || !payload.itemId) return;
            const existing = this._pendingUserDataChanges.get(payload.itemId);
            const mergedUserData = existing
                ? { ...existing.userData, ...(payload.userData || {}) }
                : { ...(payload.userData || {}) };
            this._pendingUserDataChanges.set(payload.itemId, {
                userData: mergedUserData,
                seriesId: payload.seriesId || existing?.seriesId || null,
                seasonId: payload.seasonId || existing?.seasonId || null,
                type: payload.type || existing?.type || null
            });
        };
        eventBus.on('item:userDataChanged', this._onHiddenUserDataChange);

        this._onHiddenMetadataChange = (payload) => {
            if (!payload) return;
            if (payload.scope === 'all') {
                this._pendingMetadataAll = true;
            } else {
                if (payload.itemId) this._pendingMetadataIds.add(payload.itemId);
                if (payload.seriesId) this._pendingMetadataIds.add(payload.seriesId);
                if (payload.seasonId) this._pendingMetadataIds.add(payload.seasonId);
            }
        };
        eventBus.on('item:metadataChanged', this._onHiddenMetadataChange);
    },

    onResume() {
        this._stopWatchingWhileHidden();

        const userDataChanges =
            this._pendingUserDataChanges && this._pendingUserDataChanges.size > 0
                ? new Map(this._pendingUserDataChanges)
                : null;
        const metadataIds =
            this._pendingMetadataIds && this._pendingMetadataIds.size > 0
                ? new Set(this._pendingMetadataIds)
                : null;
        const metadataAll = this._pendingMetadataAll;

        this._pendingUserDataChanges = new Map();
        this._pendingMetadataIds = new Set();
        this._pendingMetadataAll = false;

        if (!userDataChanges && !metadataIds && !metadataAll) return;

        const items = this.state.items || [];
        let patchedAny = false;
        let needsReload = metadataAll;

        // ── Option 1: patch UserData badges in place (zero network) ─────────
        if (userDataChanges && items.length > 0) {
            const grid = this.$('#library-grid');
            for (const [itemId, change] of userDataChanges) {
                let matchedDirect = false;
                for (let i = 0; i < items.length; i++) {
                    const item = items[i];
                    if (!item) continue;

                    if (item.Id === itemId) {
                        matchedDirect = true;
                        patchedAny = true;
                        item.UserData = { ...(item.UserData || {}), ...change.userData };
                        if (grid) {
                            const cards = grid.querySelectorAll(`.media-card[data-item-id="${itemId}"]`);
                            for (let c = 0; c < cards.length; c++) {
                                CardRenderer.patchCardUserData(cards[c], item);
                            }
                        }
                    } else if (
                        change.userData &&
                        change.userData.Played !== undefined &&
                        change.seriesId &&
                        item.Id === change.seriesId
                    ) {
                        // Episode watched toggle affects parent Series unplayed count badge
                        needsReload = true;
                    }
                }
                // Keep unused variable quiet while allowing future extension
                void matchedDirect;
            }
        }

        // ── Option 2: reload current grid page if mutated item is present ───
        if (!needsReload && metadataIds && items.length > 0) {
            needsReload = items.some(
                (item) =>
                    item &&
                    (metadataIds.has(item.Id) ||
                        (item.SeriesId && metadataIds.has(item.SeriesId)) ||
                        (item.SeasonId && metadataIds.has(item.SeasonId)))
            );
        }

        if (patchedAny || needsReload) {
            CardRenderer.clearCache();
        }

        if (needsReload && !this._isDestroyed) {
            this._loadItems().catch((err) => log.warn('Library targeted refresh on resume failed', err));
        }
    },

    /** @private */
    _stopWatchingWhileHidden() {
        if (this._onHiddenUserDataChange) {
            eventBus.off('item:userDataChanged', this._onHiddenUserDataChange);
            this._onHiddenUserDataChange = null;
        }
        if (this._onHiddenMetadataChange) {
            eventBus.off('item:metadataChanged', this._onHiddenMetadataChange);
            this._onHiddenMetadataChange = null;
        }
    },

    /** Re-arm visible poster loading without route reload, scroll or focus changes. */
    _schedulePosterResume() {
        this._cancelPosterResume();
        const run = () => {
            if (this._isDestroyed || this._suspended || document.hidden || router.getCurrentPage() !== this) return;
            const grid = this.$('#library-grid');
            const viewport = this.$('#library-scroll-container') || this.el?.querySelector('.page-content');
            if (!grid || !viewport || !grid.isConnected) return;
            loadVisibleLibraryPosters(grid, viewport, lazyLoader, window.innerWidth, window.innerHeight);
        };
        // The first frame can still have stale layout after webOS foregrounds
        // the app. A second frame and one bounded retry also cover late images.
        this._posterResumeFrame = requestAnimationFrame(() => {
            this._posterResumeFrame = requestAnimationFrame(() => {
                this._posterResumeFrame = null;
                run();
            });
        });
        this._posterResumeTimer = setTimeout(() => {
            this._posterResumeTimer = null;
            run();
        }, 500);
    },

    _cancelPosterResume() {
        if (this._posterResumeFrame != null) cancelAnimationFrame(this._posterResumeFrame);
        if (this._posterResumeTimer != null) clearTimeout(this._posterResumeTimer);
        this._posterResumeFrame = null;
        this._posterResumeTimer = null;
    }
};
