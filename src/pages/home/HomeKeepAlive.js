import { watchItemChanges } from '../browse/shared/ItemChanges.js';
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
        this._finishItemChanges = watchItemChanges(eventBus);

        this._onHiddenCacheChange = () => {
            this._cacheChangedWhileHidden = true;
        };
        state.subscribe('home:pageCache', this._onHiddenCacheChange);

        this._onHiddenPlaybackStop = () => {
            this._fullRefreshOnResume = true;
        };
        eventBus.on('player:stopped', this._onHiddenPlaybackStop);
    },

    onResume() {
        const { userDataChanges, metadataIds, metadataAll, imagesChanged } = this._stopWatchingWhileHidden();

        // If the server was still starting up (HTTP 503) when we navigated away,
        // resume the 5s readiness poll and probe immediately in case it is ready now.
        if (this._waitingForServerReady) {
            this._startServerReadyPolling();
            this._probeServerReadyOnce();
            return;
        }

        const needFullRefresh = this._fullRefreshOnResume;
        const needFallbackRefresh = this._staleWhileHidden || this._cacheChangedWhileHidden;

        this._staleWhileHidden = false;
        this._cacheChangedWhileHidden = false;
        this._fullRefreshOnResume = false;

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
        const changes = this._finishItemChanges?.();
        this._finishItemChanges = null;
        return changes || {};
    }
};
