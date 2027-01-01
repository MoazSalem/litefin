import { api } from '../../api/index.js';
import { state } from '../../core/StateManager.js';
import { scrollController } from '../../ui/ScrollController.js';
import { storage } from '../../utils/StorageService.js';
import { isRecommendationRowId } from '../../utils/BecauseYouWatched.js';
import { isHomeScreenSectionsEnabled } from '../../utils/HomeScreenSections.js';
import { log, PAGE_CACHE_TTL } from './HomeConfig.js';

export const HomeCache = {
    /**
     * Pre-warms the ScrollController offset cache for all rendered rows.
     * Called once after all rows are done rendering.
     *
     * This batches ALL offsetTop reads into a single layout flush, making
     * every subsequent D-pad Down press a pure O(1) WeakMap lookup.
     */
    _prewarmScrollCache() {
        const pageContent = this.$('.page-content');
        if (!pageContent) return;

        const mediaRows = this.$('#home-rows').querySelectorAll('.media-row');
        scrollController.prewarmOffsetCache(mediaRows, pageContent);
        log.debug(`Pre-warmed scroll cache for ${mediaRows.length} rows`);
    },

    /**
     * Returns the cached homepage data if it exists and hasn't expired.
     * @returns {Object|null} Cache object or null
     */
    _getValidCache() {
        // Respect user preference — caching can be disabled via settings
        if (storage.getItem('pref:homeScreenCache') === 'false') {
            state.delete('home:pageCache');
            return null;
        }

        const cache = state.get('home:pageCache');
        if (!cache || !cache.rows || !cache.libraries) return null;

        // Never serve cache from a different user or server
        if (cache.serverUrl !== api._serverUrl || cache.userId !== api._userId) {
            state.delete('home:pageCache');
            return null;
        }

        // Invalidate if the user changed the row items limit while the cache was active
        const currentHomeRowLimit = parseInt(storage.getItem('pref:homeRowsLimit') || 12, 10);
        if (cache.homeRowLimit !== undefined && cache.homeRowLimit !== currentHomeRowLimit) {
            state.delete('home:pageCache');
            return null;
        }

        // Invalidate if the user changed the hide played in latest preference
        const currentHidePlayed = this._shouldHidePlayedInLatest();
        if (cache.hidePlayedInLatest !== undefined && cache.hidePlayedInLatest !== currentHidePlayed) {
            state.delete('home:pageCache');
            return null;
        }

        if (Date.now() - cache.timestamp > PAGE_CACHE_TTL) {
            state.delete('home:pageCache');
            return null;
        }

        // Invalidate when the Home Screen Sections plugin was switched on or off since caching
        if (!!cache.hssEnabled !== isHomeScreenSectionsEnabled(storage)) {
            state.delete('home:pageCache');
            return null;
        }

        return cache;
    },

    /**
     * Restores libraries and thumbnails from cache, skipping network calls.
     * @param {Object} cache
     */
    _restoreFromCache(cache) {
        this._libraries = cache.libraries;

        // Only restore cached thumb URLs when in static mode — dynamic mode
        // should show fresh images each load, and off mode should show none.
        const thumbMode = storage.getItem('pref:libraryThumbMode') || 'off';
        if (thumbMode === 'static' && cache.thumbUrls) {
            for (const lib of this._libraries) {
                const url = cache.thumbUrls[lib.Id];
                if (url) lib._dynamicThumbUrl = url;
            }
        }
    },

    /**
     * Saves the current homepage data to the state cache,
     * so that back-navigation renders instantly without network calls.
     * Hero carousel items are also persisted so the carousel can be
     * re-initialized on restoration without any network calls.
     */
    _savePageCache() {
        // Respect user preference
        if (storage.getItem('pref:homeScreenCache') === 'false') {
            log.debug('Skipping _savePageCache: pref:homeScreenCache is disabled');
            return;
        }

        // If playback stopped within the last few seconds, avoid storing transitional
        // row data in the 24-hour page cache before the server fully settles.
        const lastStopped = state.get('playback:lastStopped');
        if (lastStopped && Date.now() - lastStopped.timestamp < 4000) {
            log.info('Skipping _savePageCache immediately after playback stop');
            return;
        }

        const rows = {};
        const rowTitles = {};
        for (const [id, entry] of this._rowRegistry) {
            if (entry.virtualRow && entry.virtualRow.items && entry.virtualRow.items.length > 0) {
                rows[id] = entry.virtualRow.items;
                // Recommendation titles name the chosen source, which is only known after the fetch.
                if (isRecommendationRowId(id)) rowTitles[id] = entry.descriptor.title;
            }
        }

        const thumbUrls = {};
        for (const lib of this._libraries) {
            if (lib._dynamicThumbUrl) {
                thumbUrls[lib.Id] = lib._dynamicThumbUrl;
            }
        }

        // Snapshot the hero carousel items so restoration skips the API call entirely.
        // HeroCarousel stores its items array on the instance as ._items.
        const heroItems = this._hero ? this._hero._items : [];

        // Track active homeRowLimit in snapshot so any future change automatically triggers invalidation
        const homeRowLimit = parseInt(storage.getItem('pref:homeRowsLimit') || 12, 10);

        // Snapshot current hidePlayedInLatest state so changes invalidate the page cache
        const hidePlayedInLatest = this._shouldHidePlayedInLatest();

        state.set('home:pageCache', {
            libraries: this._libraries,
            thumbUrls,
            rows,
            rowTitles,
            heroItems,
            hssSections: this._hssSections,
            hssEnabled: isHomeScreenSectionsEnabled(storage),
            hidePlayedInLatest,
            homeRowLimit,
            serverUrl: api._serverUrl,
            userId: api._userId,
            timestamp: Date.now()
        });

        log.info('Homepage data cached for instant back-navigation');
        this._wasPageCached = true;
    },

    /**
     * Serializes and caches homepage state for instant back-navigation.
     * Alias for _savePageCache().
     * @private
     */
    _cacheHomeState() {
        return this._savePageCache();
    }
};
