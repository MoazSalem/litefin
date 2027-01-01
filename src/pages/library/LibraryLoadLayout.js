import CardRenderer from '../../utils/CardRenderer.js';
import { storage } from '../../utils/StorageService.js';

export const LibraryLoadLayout = {
    _prepareLibraryLayout() {
        // Show Skeleton instead of spinner
        // Pre-emptive Cleanup: Hide horizontal rows early if switching to grid
        const isHorizontalLayout = this._usesLibraryRows();
        const rowsContainer = this.$('#library-rows');
        const grid = this.$('#library-grid');

        const isLandscape =
            this.state.viewType === 'Episodes' ||
            this.state.viewType === 'Upcoming' ||
            this.state.viewType === 'Networks' ||
            this.params.includeItemTypes === 'Episode';

        const contentContainer = this.$('.library-content');

        if (!isHorizontalLayout) {
            if (rowsContainer) {
                rowsContainer.style.display = 'none';
                rowsContainer.innerHTML = ''; // Clear stale horizontal rows immediately
            }
            if (grid) {
                grid.style.display = '';
                grid.innerHTML = ''; // Clear stale grid content
            }
        } else {
            if (rowsContainer) {
                rowsContainer.style.display = '';
                rowsContainer.innerHTML = ''; // Clear for new horizontal load
            }
            if (grid) {
                grid.style.display = 'none';
                grid.innerHTML = ''; // Clear grid content
            }
        }

        if (contentContainer) {
            if (this.state.viewType === 'Suggestions' || this.state.viewType === 'Upcoming') {
                contentContainer.classList.add('horizontal-rows');
            } else {
                contentContainer.classList.remove('horizontal-rows');
            }
        }

        if (grid && !isHorizontalLayout) {
            /*
             * ================================================================
             * Skeleton Layout Resolution
             * ================================================================
             * Render skeleton placeholders matching the active layout mode.
             * Defaults to 'thumb' for landscape collections when not set.
             * ================================================================
             */
            const skeletonMode = this.state.viewMode || (isLandscape ? 'thumb' : 'poster');
            const hideLibraryLabels = storage.getItem('pref:hideLibraryLabels') === 'true';
            const isModern = document.documentElement.getAttribute('data-layout-media-rows') === 'modern';
            const isLibraryView =
                this.state.viewMode === 'library' || this.state.libraryInfo?.CollectionType === 'folders';
            const shouldHideLabels = (isLibraryView && hideLibraryLabels) || (isLibraryView && isModern);

            // Pass landscape boolean only if the active mode is thumb layout
            grid.innerHTML = CardRenderer.createSkeletonHtml(
                12,
                skeletonMode === 'thumb' && isLandscape,
                skeletonMode,
                shouldHideLabels
            );
        }
        return isLandscape;
    },

    _resolvePageLimit(isLandscape) {
        // --------------------------------------------------------------------
        // DYNAMIC PAGE SIZE AND INFINITE PAGINATION RESOLUTION
        // Always resolve the active limit directly from StorageService so setting
        // changes apply immediately to subsequent loads and refreshes.
        // --------------------------------------------------------------------
        const isInfinite = storage.getItem('pref:libraryPageSize') === 'unlimited';
        this.state.isInfinite = isInfinite;
        if (isInfinite) {
            this.state.limit = 100;
        } else {
            this.state.limit = parseInt(storage.getItem('pref:libraryPageSize') || 50, 10);
        }

        // Align limit to grid columns so the last rendered row is always full.
        // For list view, column count is always 1 (upstream fix).
        const effectiveLimitCols =
            this.state.viewMode === 'list'
                ? 1
                : isLandscape && this.state.viewMode !== 'thumb'
                  ? this._getDefaultColumnsForMode('thumb')
                  : this.state.gridColumns || this._getDefaultColumnsForMode(this.state.viewMode);
        // ANDROID PORTRAIT: apply the portrait column override AFTER the stock
        // resolution above, so landscape and TV behavior are untouched.
        const portraitLimitCols =
            this.state.gridMode === 'dynamic' ? this._getPortraitColumnOverride(this.state.viewMode) : null;
        const alignCols = this.state.gridMode === 'dynamic' ? portraitLimitCols || effectiveLimitCols : 0;
        if (alignCols > 0) {
            this.state.limit = Math.ceil(this.state.limit / alignCols) * alignCols;
        }

        // Keep startIndex aligned with the effective limit if a specific page was requested
        if (this.params.page) {
            const pageNum = parseInt(this.params.page, 10);
            if (!isNaN(pageNum) && pageNum > 0) {
                this.state.startIndex = (pageNum - 1) * this.state.limit;
            }
        }
        return isInfinite;
    }
};
