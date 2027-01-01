import CardRenderer from '../../../utils/CardRenderer.js';
import { i18n } from '../../../utils/i18n.js';

export const LibraryGrid = {
    _renderGrid(items) {
        const grid = this.$('#library-grid');
        if (!grid) return;

        // Invalidate the CardRenderer HTML cache — items or view options may
        // have changed since the last render (new data, view mode switch, etc.)
        CardRenderer.clearCache();

        // Cleanup: Hide horizontal rows if they exist and restore grid
        const rowsContainer = this.$('#library-rows');
        if (rowsContainer) {
            rowsContainer.style.display = 'none';
        }
        grid.style.display = ''; // Restore grid display

        const pagination = this.$('#library-pagination');
        if (pagination) pagination.style.display = ''; // Restore pagination

        // Use landscape cards via CSS class if needed (e.g. for Episodes, Upcoming, Networks, Music Videos, Home Videos, Photos)
        // These viewTypes/collections default to landscape (thumb) mode when no preference is saved.
        const isLandscape =
            this.state.viewType === 'Episodes' ||
            this.state.viewType === 'Upcoming' ||
            this.state.viewType === 'Networks' ||
            this.state.libraryInfo?.CollectionType === 'musicvideos' ||
            this.state.libraryInfo?.CollectionType === 'homevideos' ||
            this.state.libraryInfo?.CollectionType === 'photos' ||
            (this.params.includeItemTypes && this.params.includeItemTypes.includes('Episode'));

        /*
         * --------------------------------------------------------------------
         * Apply View Mode CSS Modifier Class to Grid Container
         * --------------------------------------------------------------------
         * Cleanly toggle modifier classes matching the selected view mode.
         * 'poster' uses base styles (no class). 'small-poster', 'thumb',
         * 'banner', and 'list' each apply their specific CSS layout rule.
         * --------------------------------------------------------------------
         */
        const viewModeClasses = ['view-small-poster', 'view-thumb', 'view-banner', 'view-list'];
        viewModeClasses.forEach((cls) => grid.classList.remove(cls));
        grid.classList.remove('landscape');

        const nonDefaultModes = ['small-poster', 'thumb', 'banner', 'list'];
        if (nonDefaultModes.includes(this.state.viewMode)) {
            grid.classList.add(`view-${this.state.viewMode}`);
        }

        /*
         * =========================================================================
         * DYNAMIC LAYOUT ENGINE RESOLUTION
         * =========================================================================
         * When Dynamic columns mode is enabled (and we are not in single-column List
         * view), we dynamically inject the CSS variables onto the grid node and
         * calculate the exact pixel width of each card.
         * =========================================================================
         */
        let cardWidth = null;
        if (this.state.gridMode === 'dynamic' && this.state.viewMode !== 'list') {
            grid.classList.add('mode-dynamic');

            // Effective columns must reflect forced-landscape tabs (e.g. Episodes = 4 cols, not poster's 7).
            // Single source of truth: _resolveDynamicGridColumns (also used by
            // the chunk sizer and the Android portrait rotation handler).
            const effectiveMode = isLandscape ? 'thumb' : this.state.viewMode;
            const effectiveColumns = this._resolveDynamicGridColumns(effectiveMode);

            grid.style.setProperty('--grid-columns', effectiveColumns);
            grid.dataset.gridColumns = effectiveColumns;

            // Compute card width minus margins to feed ImageService parameters
            const containerWidth = grid.clientWidth || 1720;
            const columns = effectiveColumns || 7;
            const margin = 20; // Must align with --grid-card-margin in library.css
            cardWidth = Math.round((containerWidth - (columns - 1) * margin) / columns);
        } else {
            grid.classList.remove('mode-dynamic');
            grid.style.removeProperty('--grid-columns');
            delete grid.dataset.gridColumns;
        }

        if (!items || items.length === 0) {
            this._renderEmptyGrid(grid);
            return;
        }

        this.$('#empty-state').classList.add('hidden');

        // Update Count
        const start = this.state.isInfinite ? 1 : this.state.startIndex + 1;
        const end = this.state.isInfinite
            ? this.state.items.length
            : Math.min(this.state.startIndex + this.state.limit, this.state.totalRecordCount);
        this.$('#count-indicator').textContent = i18n.t('ListPaging', [start, end, this.state.totalRecordCount]);

        // Resolve card type based on the active view mode and library/tab context.
        // Special viewTypes (Episodes, Networks) always override the user preference.
        const resolvedCardType = this._resolveCardType(isLandscape);

        // ====================================================================
        // PROGRESSIVE DOM INSERTION
        // ====================================================================
        // PROBLEM: Rendering all 100 items at once puts 100 flex nodes into the
        // layout engine simultaneously. Even with lazy IMAGE loading, every
        // D-pad keypress forces a flexbox layout pass, style recalculation, and
        // compositor evaluation over all 100 nodes — this is what makes 100-item
        // libraries noticeably laggier than 25-item ones.
        //
        // SOLUTION: Render only the first visible chunk immediately, then append
        // more rows as the user navigates toward the bottom. The DOM stays at
        // ~25-35 items at any given time regardless of total library size.
        //
        // Chunk sizing: (columns × 5 rows) gives ~2 visible screens worth of content.
        // ====================================================================
        const effectiveMode = isLandscape ? 'thumb' : this.state.viewMode;
        let columns = this._resolveDynamicGridColumns(effectiveMode);

        // In List view, there is strictly 1 card per row regardless of gridColumns settings
        if (this.state.viewMode === 'list') {
            columns = 1;
        }

        // Store rendering context + column count on state so _appendGridChunk
        // and _prependGridChunk can access them without re-deriving
        this.state._gridRenderContext = {
            isLandscape,
            resolvedCardType,
            cardWidth
        };
        this.state._gridColumns = columns;
        grid.dataset.gridColumns = columns;

        this._mountGridRows(grid, items, columns, resolvedCardType, isLandscape);
        this._registerGridNavigation(grid, columns);
    },

    /**
     * Resolve the CardRenderer card type string based on the active viewMode,
     * viewType override (Episodes, Networks), and library collection type.
     *
     * Priority: forced landscape tab types > music library > user view mode
     *
     * @param {boolean} isLandscape - Whether the current tab forces landscape
     * @returns {string} Card type string for CardRenderer.createCardHtml()
     */
    _resolveCardType(isLandscape) {
        // Forced tab-type overrides: always resolve before checking user preference
        if (
            this.state.viewType === 'Episodes' ||
            this.state.viewType === 'Upcoming' ||
            this.params.includeItemTypes === 'Episode'
        ) {
            return 'episode';
        }
        if (this.state.viewType === 'Networks') {
            return 'backdrop';
        }

        // Custom layout requests from deep links (Music, TV Channels, Artists, People)
        const squareTypes = ['TvChannel', 'MusicAlbum', 'MusicArtist,Artist', 'MusicArtist', 'Audio'];
        if (
            this.state.libraryInfo?.CollectionType === 'musicvideos' ||
            this.state.libraryInfo?.CollectionType === 'homevideos'
        ) {
            return 'backdrop';
        }
        if (
            this.state.libraryInfo?.CollectionType === 'music' ||
            (this.params.includeItemTypes && squareTypes.includes(this.params.includeItemTypes))
        ) {
            // For thumb/banner, use backdrop if available; fall back gracefully
            if (this.state.viewMode === 'thumb' || this.state.viewMode === 'banner') {
                return 'backdrop';
            }
            return 'square';
        }

        if (this.params.includeItemTypes === 'Person') {
            return 'person';
        }

        // Map user view mode to card type
        // - poster, small-poster, list: portrait primary image
        // - thumb, banner: landscape backdrop/thumb image
        switch (this.state.viewMode) {
            case 'thumb':
            case 'banner':
                return 'backdrop';
            case 'poster':
                return 'poster';
            case 'small-poster':
                return 'small-poster';
            case 'list':
            default:
                return 'poster';
        }
    }
};
