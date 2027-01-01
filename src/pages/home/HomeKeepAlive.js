import { state } from '../../core/StateManager.js';
import { eventBus } from '../../core/EventBus.js';
import { storage } from '../../utils/StorageService.js';
import { imageCache } from '../../utils/ImageCache.js';
import { log, PAGE_CACHE_TTL } from './HomeConfig.js';

export const HomeKeepAlive = {
    /**
     * Home stays alive behind sub-pages (details, library, ...) so Back is instant.
     * Follows the Home cache preference: with caching off, Back rebuilds fresh.
     * @returns {boolean}
     */
    canKeepAlive(destPath = '') {
        if (!this._isMounted || storage.getItem('pref:homeScreenCache') === 'false') return false;
        if (destPath.indexOf('/player') === 0) {
            // Through playback only where a hidden page costs nothing to keep
            // (content-visibility: no style, layout, paint or layers while hidden)
            // and never in Low VRAM mode.
            const cheapToHide =
                typeof CSS !== 'undefined' &&
                typeof CSS.supports === 'function' &&
                CSS.supports('content-visibility', 'hidden');
            return cheapToHide && document.documentElement.getAttribute('data-low-vram') !== 'true';
        }
        return true;
    },

    /**
     * True when a kept-alive Home is still fresh enough to show again
     * (same rule as the page cache it replaces).
     * @returns {boolean}
     */
    isKeepAliveFresh() {
        return !!this._suspendedAt && Date.now() - this._suspendedAt < PAGE_CACHE_TTL;
    },

    onSuspend() {
        // Free HTTP slots for the next page, like onDestroyed does, and start no
        // background work while hidden (playback needs the network and the CPU)
        imageCache.cancel();
        if (this._hero) this._hero._stopAutoScroll();
        this._cancelBackgroundWork();
        if (this._rowRegistry && this._rowRegistry.size > 0) {
            try {
                this._cacheHomeState();
            } catch (err) {
                log.warn('Failed to cache home state on suspend:', err);
            }
        }

        // Other pages mark Home out of date by deleting or replacing its page cache
        // (playback stop, played/favourite changes in Details, library scans). Watch
        // for both broad invalidations and fine-grained item events while hidden.
        this._staleWhileHidden = !state.get('home:pageCache');
        this._cacheChangedWhileHidden = false;
        this._fullRefreshOnResume = false;
        this._pendingUserDataChanges = new Map();
        this._pendingMetadataIds = new Set();
        this._pendingMetadataAll = false;
        this._pendingImagesChanged = false;

        this._onHiddenCacheChange = () => {
            this._cacheChangedWhileHidden = true;
        };
        state.subscribe('home:pageCache', this._onHiddenCacheChange);

        this._onHiddenPlaybackStop = () => {
            this._fullRefreshOnResume = true;
        };
        eventBus.on('player:stopped', this._onHiddenPlaybackStop);

        // Option 1: collect played/favourite updates for instant in-place patching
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

        // Option 2: collect metadata/image refreshes for targeted row & hero reloads
        this._onHiddenMetadataChange = (payload) => {
            if (!payload) return;
            if (payload.scope === 'all') {
                this._pendingMetadataAll = true;
            } else {
                if (payload.itemId) this._pendingMetadataIds.add(payload.itemId);
                if (payload.seriesId) this._pendingMetadataIds.add(payload.seriesId);
                if (payload.seasonId) this._pendingMetadataIds.add(payload.seasonId);
            }
            if (payload.imagesChanged) {
                this._pendingImagesChanged = true;
            }
        };
        eventBus.on('item:metadataChanged', this._onHiddenMetadataChange);
    },

    onResume() {
        this._stopWatchingWhileHidden();

        // If the server was still starting up (HTTP 503) when we navigated away,
        // resume the 5s readiness poll and probe immediately in case it is ready now.
        if (this._waitingForServerReady) {
            this._startServerReadyPolling();
            this._probeServerReadyOnce();
            return;
        }

        const hasUserDataChanges = this._pendingUserDataChanges && this._pendingUserDataChanges.size > 0;
        const hasMetadataChanges =
            this._pendingMetadataAll || (this._pendingMetadataIds && this._pendingMetadataIds.size > 0);
        const needFullRefresh = this._fullRefreshOnResume;
        const needFallbackRefresh = this._staleWhileHidden || this._cacheChangedWhileHidden;

        // Snapshot and reset pending buffers before kicking off any async work
        const userDataChanges = hasUserDataChanges ? new Map(this._pendingUserDataChanges) : null;
        const metadataIds = hasMetadataChanges ? new Set(this._pendingMetadataIds) : null;
        const metadataAll = this._pendingMetadataAll;
        const imagesChanged = this._pendingImagesChanged;

        this._staleWhileHidden = false;
        this._cacheChangedWhileHidden = false;
        this._fullRefreshOnResume = false;
        this._pendingUserDataChanges = new Map();
        this._pendingMetadataIds = new Set();
        this._pendingMetadataAll = false;
        this._pendingImagesChanged = false;

        if (needFullRefresh) {
            // Playback affects Resume, Next Up, unplayed counts, and order globally
            this._softRefreshRows().catch((err) => log.warn('Home refresh after return failed', err));
        } else if (userDataChanges || metadataIds || metadataAll) {
            // Targeted in-place patching (user data) + selective row/hero refetch (metadata/images)
            this._applyPendingItemChanges(userDataChanges, metadataIds, metadataAll, imagesChanged).catch((err) =>
                log.warn('Home targeted refresh after return failed', err)
            );
        } else if (needFallbackRefresh) {
            this._softRefreshRows().catch((err) => log.warn('Home refresh after return failed', err));
        }
    },

    /** @private */
    _stopWatchingWhileHidden() {
        if (this._onHiddenCacheChange) {
            state.unsubscribe('home:pageCache', this._onHiddenCacheChange);
            this._onHiddenCacheChange = null;
        }
        if (this._onHiddenPlaybackStop) {
            eventBus.off('player:stopped', this._onHiddenPlaybackStop);
            this._onHiddenPlaybackStop = null;
        }
        if (this._onHiddenUserDataChange) {
            eventBus.off('item:userDataChanged', this._onHiddenUserDataChange);
            this._onHiddenUserDataChange = null;
        }
        if (this._onHiddenMetadataChange) {
            eventBus.off('item:metadataChanged', this._onHiddenMetadataChange);
            this._onHiddenMetadataChange = null;
        }
    }
};
