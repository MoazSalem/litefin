import { storage } from '../../../utils/StorageService.js';
import { log } from '../LibraryConfig.js';

export const LibraryPreferences = {
    /**
     * Load the persisted view mode for the current library from StorageService.
     *
     * Rules:
     *  - Sub-views (genre/studio/person/tag/year filters) always reset to 'poster'
     *    so Browse paths never inherit a list or thumb preference.
     *  - All libraries default to 'poster' when no saved preference exists.
     *
     * IMPORTANT: 'viewMode' is a layout concept (grid width, orientation).
     * The card image type (poster vs square vs backdrop) is resolved separately
     * in _resolveCardType() so that viewMode always maps to one of the 5 picker
     * options regardless of library type.
     */
    _loadPersistedViewMode() {
        const validModes = ['poster', 'small-poster', 'thumb', 'banner', 'list'];

        // Determine if the current tab/collection defaults to 16:9 landscape orientation
        const isLandscape =
            this.state.viewType === 'Episodes' ||
            this.state.viewType === 'Upcoming' ||
            this.state.viewType === 'Networks' ||
            this.state.libraryInfo?.CollectionType === 'musicvideos' ||
            this.state.libraryInfo?.CollectionType === 'homevideos' ||
            this.state.libraryInfo?.CollectionType === 'photos' ||
            (this.params.includeItemTypes && this.params.includeItemTypes.includes('Episode'));

        const isSeerr = this.state.libraryId === 'seerr' || this.state.libraryInfo?.CollectionType === 'seerr';

        /*
         * =====================================================================
         * Tab-Specific & Sub-View Storage Key Resolution
         * =====================================================================
         * Preserve separate view mode preferences for non-default tabs
         * (e.g., Episodes tab in TV Shows, Photos/Videos in Home Videos).
         * =====================================================================
         */
        const isTabSpecific = Boolean(this.state.viewType && this.state.viewType !== 'Items');
        const tabStorageKey = isTabSpecific
            ? `pref:library:viewMode:${this.state.libraryId}:${this.state.viewType}`
            : null;
        const libStorageKey = isSeerr ? 'pref:seerr:viewMode' : `pref:library:viewMode:${this.state.libraryId}`;

        // ---------------------------------------------------------------------
        // 1. Resolve Active View Mode
        // ---------------------------------------------------------------------
        // Priority order:
        //  a) Explicit URL numerical index (?viewModeIndex=2 -> 'thumb')
        //  b) Explicit URL string (?viewMode=thumb)
        //  c) Saved local storage preference for this tab / library
        //  d) Standard fallback: 'thumb' for landscape collections, 'poster' otherwise
        // ---------------------------------------------------------------------
        if (this.params.viewModeIndex !== undefined) {
            const index = parseInt(this.params.viewModeIndex, 10);
            if (!isNaN(index) && validModes[index]) {
                this.state.viewMode = validModes[index];
                log.info(`[ViewMode] Loaded view mode index from URL: ${index} -> ${this.state.viewMode}`);
            }
        } else if (this.params.viewMode && validModes.includes(this.params.viewMode)) {
            this.state.viewMode = this.params.viewMode;
            log.info(`[ViewMode] Loaded view mode string from URL: ${this.state.viewMode}`);
        } else {
            // Retrieve saved preference (checking tab-specific key before library-level key)
            const saved = (tabStorageKey && storage.getItem(tabStorageKey)) || storage.getItem(libStorageKey);

            // Resolve fallback default layout mode from global settings
            const configuredDefault = storage.getItem('pref:defaultLibraryViewMode');
            const defaultMode =
                configuredDefault && validModes.includes(configuredDefault) ? configuredDefault : 'poster';

            if (saved) {
                // Validate that the persisted library-specific value is still an allowed option
                const allowedModes = isSeerr ? ['poster', 'small-poster'] : validModes;
                this.state.viewMode = allowedModes.includes(saved) ? saved : isLandscape ? 'thumb' : defaultMode;
            } else {
                // Universal default is 'thumb' for landscape collections/tabs, user-configured default otherwise
                this.state.viewMode = isLandscape ? 'thumb' : defaultMode;
            }
        }

        log.info(
            `[ViewMode] Active view mode: ${this.state.viewMode} for library ${this.state.libraryId} (tab: ${this.state.viewType || 'Items'})`
        );

        /*
         * =========================================================================
         * REHYDRATE GRID CONFIGURATIONS
         * =========================================================================
         * Loads whether we are using Static or Dynamic sizing modes, and the specific
         * custom column counts selected for this viewMode.
         * =========================================================================
         */
        const tabModeKey = isTabSpecific
            ? `pref:library:gridMode:${this.state.libraryId}:${this.state.viewType}`
            : null;
        const libModeKey = isSeerr ? 'pref:seerr:gridMode' : `pref:library:gridMode:${this.state.libraryId}`;
        const savedMode = (tabModeKey && storage.getItem(tabModeKey)) || storage.getItem(libModeKey);
        this.state.gridMode = savedMode === 'static' ? 'static' : 'dynamic';

        const effectiveMode = this.state.viewMode;
        const tabColsKey = isTabSpecific
            ? `pref:library:gridColumns:${this.state.libraryId}:${this.state.viewType}:${effectiveMode}`
            : null;
        const colsKey = isSeerr
            ? `pref:seerr:gridColumns:${effectiveMode}`
            : `pref:library:gridColumns:${this.state.libraryId}:${effectiveMode}`;
        const savedCols = parseInt((tabColsKey && storage.getItem(tabColsKey)) || storage.getItem(colsKey), 10);
        this.state.gridColumns = !isNaN(savedCols) ? savedCols : this._getDefaultColumnsForMode(effectiveMode);
    },

    _loadPersistedSortMode() {
        if (this._isSubView()) {
            return; // Sub-views should fallback to defaults
        }

        const isSeerr = this.state.libraryId === 'seerr' || this.state.libraryInfo?.CollectionType === 'seerr';
        const sortByKey = `pref:library:sortBy:${this.state.libraryId}`;
        const sortOrderKey = `pref:library:sortOrder:${this.state.libraryId}`;

        const savedSortBy = storage.getItem(sortByKey);
        const savedSortOrder = storage.getItem(sortOrderKey);

        if (isSeerr) {
            const validSeerrSorts = ['popularity', 'release_date', 'first_air_date', 'vote_average', 'original_title'];
            this.state.sortBy = savedSortBy && validSeerrSorts.includes(savedSortBy) ? savedSortBy : 'popularity';
            this.state.sortOrder = savedSortOrder || 'Descending';
            return;
        }

        if (savedSortBy) {
            this.state.sortBy = savedSortBy;
        }
        if (savedSortOrder) {
            this.state.sortOrder = savedSortOrder;
        }
    },

    /**
     * ========================================================================
     * Filter State Preservation and Rehydration
     * ========================================================================
     * Load the user's previously applied filters for this specific library.
     * Preserving filter preferences ensures a personalized and streamlined
     * navigation experience across sessions, conforming to state-preservation
     */
    _loadPersistedFilters() {
        // Skip sub-views (genre, studio, tag pages, etc.) to prevent overriding
        // their specific query parameters with the general library filters.
        // Also skip when filters are explicitly supplied by route parameters
        // (e.g. during pagination or deep link queries) to prevent overwriting.
        if (this._isSubView() || (this.params.filters && Object.keys(this.state.filters || {}).length > 0)) {
            return;
        }

        // Retrieve saved filters for this library from local storage
        const filtersKey = `pref:library:filters:${this.state.libraryId}`;
        const savedFilters = storage.getItem(filtersKey);

        if (savedFilters) {
            try {
                // Parse the JSON string back into a filters object
                const parsed = JSON.parse(savedFilters);

                // Sanitize any stale GUID-based genre strings stored from previous test sessions
                if (parsed.Genres) {
                    const firstGenre = parsed.Genres.split(/[,|]/)[0]?.trim();
                    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(firstGenre)) {
                        delete parsed.Genres;
                    }
                }

                this.state.filters = parsed;
                log.info(
                    `[Filters] Rehydrated persisted filters for library ${this.state.libraryId}:`,
                    this.state.filters
                );
            } catch (e) {
                // Fallback gracefully on parsing errors to keep the application stable
                log.error('Failed to parse persisted filters, falling back to empty state', e);
                this.state.filters = {};
            }
        }
    }
};
