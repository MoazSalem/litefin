import { api } from '../../api/ApiClient.js';
import { state } from '../../core/StateManager.js';
import { storage } from '../../utils/StorageService.js';
import { i18n } from '../../utils/i18n.js';
import { INITIAL_ROW_COUNT, log } from './DiscoverConfig.js';

const PAGE_CACHE_TTL = 10 * 60 * 1000;

function cacheLanguage() {
    if (storage.getItem('pref:seerrUseAppLanguage') === 'false') return 'seerr-default';
    return i18n?.currentLang || storage.getItem('app_language') || 'en-us';
}

export const DiscoverCache = {
    /**
     * Returns the cached discover page data if it exists and hasn't expired.
     * Respects user preference 'pref:homeScreenCache' === 'false'.
     * @returns {Object|null}
     * @private
     */
    _getValidCache() {
        // Respect user preference — caching can be disabled via settings toggle
        if (storage.getItem('pref:homeScreenCache') === 'false') {
            state.delete('discover:pageCache');
            return null;
        }

        const cache = state.get('discover:pageCache');
        if (!cache || !cache.rows || typeof cache.rows !== 'object') return null;

        // Never serve cache from a different user, server instance, or interface language
        const currentLang = cacheLanguage();
        if (cache.serverUrl !== api._serverUrl || cache.userId !== api._userId || cache.lang !== currentLang) {
            state.delete('discover:pageCache');
            return null;
        }

        // Verify that cache hasn't expired past the TTL window
        if (Date.now() - cache.timestamp > PAGE_CACHE_TTL) {
            state.delete('discover:pageCache');
            return null;
        }

        return cache;
    },

    /**
     * Restores all previously rendered discovery rows from cache instantly without network calls.
     * @param {Object} cache - Serialized page cache object.
     * @param {boolean} [hasFocusTarget=false] - Whether a pending focus restoration target exists.
     * @private
     */
    _restoreFromCache(cache, hasFocusTarget = false) {
        this._hideMessage();

        const cachedRows = cache.rows || {};
        this._nextRowIndexToLoad = cache.nextRowIndexToLoad || INITIAL_ROW_COUNT;

        // Sort keys by their original defIndex so rows are mounted in exact sequence
        const sortedEntries = Object.entries(cachedRows).sort((a, b) => (a[1].defIndex || 0) - (b[1].defIndex || 0));

        // Mount each cached row into the DOM without making API requests
        for (const [key, data] of sortedEntries) {
            const def = this._rows.find((d) => d.key === key);
            if (def && data.items && data.items.length > 0) {
                this._renderAndMountRow(def, data.items, data.defIndex);
            }
        }

        // Rebuild the vertical D-pad navigation chain across all restored rows
        this._rebuildNavigationChain();

        // Only set active section to first row if not restoring a specific target
        if (!hasFocusTarget && this._orderedRowKeys.length > 0) {
            this.setActiveSection(`discover-row-${this._orderedRowKeys[0]}`);
        }
    },

    /**
     * Saves the current discovery page data to the state cache,
     * so that back-navigation renders instantly without network calls.
     * @private
     */
    _savePageCache() {
        if (this._watchlistChanged) return;
        // Respect user preference — abort if caching is disabled in settings
        if (storage.getItem('pref:homeScreenCache') === 'false') return;

        const rows = {};
        for (const [key, entry] of this._rowRegistry) {
            if (entry.virtualRow && entry.virtualRow.items && entry.virtualRow.items.length > 0) {
                rows[key] = {
                    defIndex: entry.defIndex,
                    items: entry.virtualRow.items
                };
            }
        }

        if (Object.keys(rows).length === 0) return;

        // Save serialized state in StateManager partitioned by active language
        const currentLang = cacheLanguage();
        state.set('discover:pageCache', {
            rows,
            nextRowIndexToLoad: this._nextRowIndexToLoad,
            rowSet: this._rowSetCache,
            serverUrl: api._serverUrl,
            userId: api._userId,
            lang: currentLang,
            timestamp: Date.now()
        });

        log.info('Discover page data cached for instant back-navigation');
    }
};
