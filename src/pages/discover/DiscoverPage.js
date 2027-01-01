import '../../styles/discover.css';

import Page from '../Page.js';
import { composePage } from '../details/shared/ComposePage.js';
import { seerr } from '../../api/seerrClient.js';
import { state } from '../../core/StateManager.js';
import { storage } from '../../utils/StorageService.js';
import { i18n } from '../../utils/i18n.js';
import { DiscoverActions } from './DiscoverActions.js';
import { log } from './DiscoverConfig.js';
import { DiscoverCache } from './DiscoverCache.js';
import { DiscoverLoading } from './DiscoverLoading.js';
import { DiscoverRows } from './DiscoverRows.js';
import { DiscoverNavigation } from './DiscoverNavigation.js';
import { DiscoverMessages } from './DiscoverMessages.js';

class DiscoverPage extends Page {
    constructor() {
        super();
        this._isAsyncPage = true;
        this._virtualRows = [];
        this._rowRegistry = new Map();
        this._orderedRowKeys = [];

        // Ordered row descriptors from DiscoverRowSet ({ key, title, cardType, noCardLabels, load })
        this._rows = [];
        // Opaque DiscoverRowSet cache entry, stored with the page cache for instant back navigation
        this._rowSetCache = null;

        // Track index in this._rows of next batch to fetch
        this._nextRowIndexToLoad = 0;
        this._isLoadingMore = false;
        this._isDestroyed = false;

        // Intersection observer for scroll sentinel trigger
        this._sentinelObserver = null;
        this._idlePrefetchTimer = null;
    }

    render() {
        return `
            <div class="page discover-page">
                <main class="page-content discover-content">
                    <div class="discover-rows" id="discover-rows"></div>

                    <!-- Sentinel element observed by IntersectionObserver for smooth lazy loading on scroll -->
                    <div class="discover-sentinel" id="discover-sentinel" style="height: 20px; width: 100%;"></div>

                    <div class="discover-message hidden" id="discover-message"></div>
                </main>
            </div>
        `;
    }

    async onInit() {
        this._bindMediaActions();

        this.title = i18n.t('SeerrDiscover');

        // Show page loading indicator immediately to mask initial render and focus restoration
        this.setLoading(true);

        i18n.translateDOM(this.el);

        // Attach event delegation for clicks and focus tracking on cards
        this._attachDelegatedListeners();

        // Check if there is a pending focus restoration target (back navigation)
        const savedFocusObj =
            storage.getItem('pref:disableFocusRestore') !== 'true' ? state.get('discover:lastFocusedItem') : null;
        const targetRowKey = savedFocusObj
            ? savedFocusObj.rowId
            : this._pendingNavState?.focusSectionName?.replace('discover-row-', '') || null;
        const hasFocusTarget = Boolean(targetRowKey || this._pendingNavState);

        // Check if a valid in-memory page cache exists for instant back-navigation
        const cache = this._getValidCache();
        if (cache) {
            log.info('Restoring Discover page from cache');
            // Rebuild rows from the cached slider config: no network round trip on back navigation.
            // Caches written before row sets existed hold the built-in rows, i.e. sliders: null.
            await this._resolveRows(cache.rowSet || { sliders: null });
            this._restoreFromCache(cache, hasFocusTarget);

            // If target row wasn't in cache, fetch rows up to target row
            if (targetRowKey && !this._rowRegistry.has(targetRowKey) && this._hasMoreRows()) {
                const targetDefIndex = this._rows.findIndex((d) => d.key === targetRowKey);
                if (targetDefIndex !== -1) {
                    while (this._nextRowIndexToLoad <= targetDefIndex && this._hasMoreRows() && !this._isDestroyed) {
                        await this._loadNextBatch(false);
                    }
                }
            }
        } else {
            // Verify that the server-side Seerr integration is available before fetching fresh data.
            // Use cached session status so routine navigation never stalls on an upstream probe.
            const status = await seerr.status();
            if (!status.available) {
                this.setLoading(false);
                this._showMessage(i18n.t('SeerrNotConfigured'), true);
                this.markReady();
                return;
            }

            // Resolve which rows to show (Seerr discover sliders, or the built-in list)
            await this._resolveRows();
            if (this._isDestroyed) return;

            // Load the initial prioritized batch of rows (extended if target row is requested)
            await this._loadInitialRows(targetRowKey);
        }

        if (this._isDestroyed) return;

        // Restore focus smoothly before revealing the page to prevent jumping and flashing
        if (hasFocusTarget) {
            this._restoreFocusTarget(targetRowKey, savedFocusObj);
        } else {
            if (this._orderedRowKeys.length > 0) {
                this.setActiveSection(`discover-row-${this._orderedRowKeys[0]}`);
            }
            this.setLoading(false);
            this.markReady();
        }

        // Setup the intersection observer sentinel and background prefetch ONLY AFTER rows are mounted
        this._setupScrollObserver();
        this._scheduleIdlePrefetch();
    }

    /**
     * Clears the in-memory cached row state so subsequent navigations
     * to DiscoverPage re-fetch live data from the server.
     */
    static invalidateCache() {
        state.delete('discover:pageCache');
        log.info('Discover page cache invalidated');
    }

    destroy() {
        this._isDestroyed = true;
        this._stopRowLoading();
        this._savePageCache();
        this._destroyVirtualRows();
        super.destroy();
    }
}

composePage(
    DiscoverPage,
    DiscoverActions,
    DiscoverCache,
    DiscoverLoading,
    DiscoverRows,
    DiscoverNavigation,
    DiscoverMessages
);

export default DiscoverPage;
