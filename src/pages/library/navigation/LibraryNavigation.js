import { focusManager } from '../../../ui/FocusManager.js';
import { platformInfo } from '../../../utils/PlatformInfo.js';
import { state } from '../../../core/StateManager.js';
import { storage } from '../../../utils/StorageService.js';
import { log } from '../LibraryConfig.js';

export const LibraryNavigation = {
    _activePageSize() {
        const activePageSize = storage.getItem('pref:libraryPageSize');
        const activeIsInfinite = activePageSize === 'unlimited';
        const activeLimit = activeIsInfinite ? 100 : parseInt(activePageSize, 10) || 50;
        return { activeIsInfinite, activeLimit };
    },

    _getCacheKey() {
        const parts = [`library:state:${this.params.id}`];
        if (this.params.parentId) parts.push(`parent:${this.params.parentId}`);
        if (this.params.includeItemTypes) parts.push(`types:${this.params.includeItemTypes}`);
        if (this.params.genreId) parts.push(`genre:${this.params.genreId}`);
        if (this.params.studioId) parts.push(`studio:${this.params.studioId}`);
        if (this.params.networkId) parts.push(`network:${this.params.networkId}`);
        if (this.params.year) parts.push(`year:${this.params.year}`);
        if (this.params.personId) parts.push(`person:${this.params.personId}`);
        if (this.params.tagName) parts.push(`tag:${this.params.tagName}`);
        if (this.params.searchTerm) parts.push(`search:${this.params.searchTerm}`);
        // --------------------------------------------------------------------
        // Category / tab partition: ensure memory caches do not collide
        // across different tabs within the same library ID.
        // --------------------------------------------------------------------
        const tab =
            this.params.tab || this.params.viewType || (this.state?.viewType !== 'Items' ? this.state?.viewType : null);
        if (tab) parts.push(`tab:${tab}`);
        if (this.params.viewModeIndex !== undefined) parts.push(`vmIdx:${this.params.viewModeIndex}`);
        if (this.params.viewMode) parts.push(`vm:${this.params.viewMode}`);
        // --------------------------------------------------------------------
        // Filter partition: isolate cached memory snapshots by active filters
        // so unfiltered library pages and filtered subsets never collide.
        // --------------------------------------------------------------------
        const filterStr =
            this.params.filters ||
            (this.state?.filters && Object.keys(this.state.filters).length > 0
                ? JSON.stringify(this.state.filters)
                : null);
        if (filterStr) parts.push(`filters:${filterStr}`);
        // Fall back to state.nameStartsWith if route params have not been synced yet
        const char = this.params.char || this.state?.nameStartsWith;
        if (char) parts.push(`char:${char}`);
        if (this.params.page) parts.push(`page:${this.params.page}`);
        return parts.join(':');
    },

    _saveState(focusSectionId, focusItemId) {
        if (storage.getItem('pref:disableLibraryCache') === 'true') return;
        state.set(this._getCacheKey(), {
            stateData: this.state,
            focusSectionId: storage.getItem('pref:disableFocusRestore') === 'true' ? null : focusSectionId,
            focusItemId: storage.getItem('pref:disableFocusRestore') === 'true' ? null : focusItemId,
            lastFetchContext: this._lastFetchContext
        });
    },

    /**
     * Get page state for navigation history.
     * Saves filters, sort, pagination, tab selection, view mode, grid sizing config,
     * and loaded items for seamless infinite scroll restoration.
     */
    getNavigationState() {
        // Persist full library state into state manager cache prior to navigation
        const focused = focusManager.getFocused();
        const sectionId = focusManager.getSectionForElement(focused);
        const focusItemId = focused?.dataset?.itemId || focused?.id || null;
        this._saveState(sectionId, focusItemId);

        return {
            viewType: this.state.viewType,
            sortBy: this.state.sortBy,
            sortOrder: this.state.sortOrder,
            filters: { ...this.state.filters }, // Clone object
            nameStartsWith: this.state.nameStartsWith,
            startIndex: this.state.startIndex,
            limit: this.state.limit,
            isInfinite: this.state.isInfinite,
            viewMode: this.state.viewMode,
            gridMode: this.state.gridMode,
            gridColumns: this.state.gridColumns,
            // Preserve loaded media items and total count across router navigation
            items: this.state.items ? [...this.state.items] : null,
            totalRecordCount: this.state.totalRecordCount,
            // Keep the active server query so letter jumps keep working after back navigation
            lastFetchContext: this._lastFetchContext
        };
    },

    /**
     * Restore page state from navigation history.
     * Applied BEFORE content loads, so _loadItems uses these values.
     */
    setNavigationState(savedState) {
        if (!savedState) return;

        // --------------------------------------------------------------------
        // ACTIVE SETTING MISMATCH CHECK
        // If the user modified the library items limit in Settings while away,
        // we must not restore stale item arrays or obsolete page limits.
        // --------------------------------------------------------------------
        const { activeIsInfinite, activeLimit } = this._activePageSize();

        const limitMismatch =
            savedState.limit != null &&
            (savedState.limit !== activeLimit || savedState.isInfinite !== activeIsInfinite);

        // Merge saved state into current state
        // This will be used when _loadItems() is called in onInit()
        Object.assign(this.state, {
            viewType: savedState.viewType || this.state.viewType,
            sortBy: savedState.sortBy || this.state.sortBy,
            sortOrder: savedState.sortOrder || this.state.sortOrder,
            filters: savedState.filters || {},
            nameStartsWith: savedState.nameStartsWith || null,
            startIndex: limitMismatch ? 0 : savedState.startIndex || 0,
            limit: activeLimit,
            isInfinite: activeIsInfinite,
            // Restore view mode and column layouts from nav state
            viewMode: savedState.viewMode || this.state.viewMode,
            gridMode: savedState.gridMode || this.state.gridMode,
            gridColumns: savedState.gridColumns || this.state.gridColumns
        });

        // Restore loaded item collection ONLY if limit configuration has not changed
        if (!limitMismatch && savedState.items && savedState.items.length > 0) {
            this.state.items = savedState.items;
            this.state.totalRecordCount = savedState.totalRecordCount || savedState.items.length;
        } else if (limitMismatch) {
            log.info(
                `Discarding restored items in setNavigationState due to limit mismatch (${savedState.limit} vs ${activeLimit})`
            );
            this.state.items = [];
            this.state.totalRecordCount = 0;
        }

        // Restore query context for infinite scrolling and letter jump calculation
        if (!limitMismatch && savedState.lastFetchContext) {
            this._lastFetchContext = savedState.lastFetchContext;
        }

        log.info('Navigation state restored:', savedState);
    },

    /**
     * =========================================================================
     * SCROLL / FOCUS RESTORATION COMPLETION HOOK
     * =========================================================================
     * Invoked by NavigationState after scroll offset has been synchronized and
     * focus has landed securely on the restored target item.
     *
     * By releasing the loading overlay here instead of at the end of data fetch,
     * the intermediate state (where focus temporarily rests at the top of the
     * page before snapping to the restored item) remains completely hidden.
     * =========================================================================
     */
    onScrollFocusRestored() {
        // Clear safety fallback timer since restoration completed normally
        if (this._focusRestoreSafetyTimeout) {
            clearTimeout(this._focusRestoreSafetyTimeout);
            this._focusRestoreSafetyTimeout = null;
        }

        // Release pending navigation state reference
        this._pendingNavState = null;

        // Reveal page layout now that focus has securely landed on target item
        this.setLoading(false);
        if (platformInfo.isWebOS) this._schedulePosterResume();
    }
};
