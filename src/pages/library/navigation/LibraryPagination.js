import { router } from '../../../core/Router.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { i18n } from '../../../utils/i18n.js';

export const LibraryPagination = {
    _updatePaginationUI() {
        const grid = this.$('#library-grid');
        if (this.state.isInfinite) {
            if (grid) grid.style.paddingBottom = 'calc(100vh - 250px)';
            const footer = this.$('#library-pagination');
            if (footer) footer.style.display = 'none';

            const btnPrevTop = this.$('#btn-prev-top');
            const btnNextTop = this.$('#btn-next-top');
            if (btnPrevTop) btnPrevTop.style.display = 'none';
            if (btnNextTop) btnNextTop.style.display = 'none';

            const countIndicator = this.$('#count-indicator');
            if (countIndicator) {
                const total = this.state.totalRecordCount || this.state.items.length;
                countIndicator.textContent = i18n.t('ListPaging', [1, this.state.items.length, total]);
            }
            return;
        }

        const { startIndex, limit, totalRecordCount } = this.state;
        const pageParam = this.params.page ? parseInt(this.params.page, 10) : null;
        const currentPage = !isNaN(pageParam) && pageParam > 0 ? pageParam : Math.floor(startIndex / (limit || 1)) + 1;
        const totalPages = Math.ceil(totalRecordCount / (limit || 1));

        this.$('#pagination-info').textContent = i18n.t('PageNumberXOfY', [currentPage, totalPages || 1]);

        // Hide/Show logic for single page or horizontal row views (Genres/Suggestions)
        if (grid) grid.style.paddingBottom = '';

        const isHorizontalView =
            this.state.viewType === 'Genres' ||
            this.state.viewType === 'MusicGenres' ||
            this.state.viewType === 'Suggestions';
        const isSinglePage = totalPages <= 1 || isHorizontalView;

        // Hide bottom footer entirely if single page or horizontal view
        const footer = this.$('#library-pagination');
        if (footer) footer.style.display = isSinglePage ? 'none' : 'flex';

        // Disable/Enable buttons
        const isPrevDisabled = startIndex <= 0;
        const isNextDisabled = startIndex + limit >= totalRecordCount;

        this.$('#btn-prev').disabled = isPrevDisabled;
        this.$('#btn-next').disabled = isNextDisabled;

        const btnPrevTop = this.$('#btn-prev-top');
        const btnNextTop = this.$('#btn-next-top');

        if (btnPrevTop) {
            btnPrevTop.disabled = isPrevDisabled;
            btnPrevTop.style.display = isSinglePage ? 'none' : '';
        }
        if (btnNextTop) {
            btnNextTop.disabled = isNextDisabled;
            btnNextTop.style.display = isSinglePage ? 'none' : '';
        }

        // Ensure we invalidate focus cache if we hide elements
        if (isSinglePage) {
            focusManager.invalidateCache('library-controls');
        }
    },

    async _handlePageChange(direction) {
        if (this.state.isInfinite) return;
        // ====================================================================
        // RELIABLE PAGE-BASED PAGINATION
        // ====================================================================
        // Derive targetPage directly from the current page number rather than
        // raw byte/item offsets, which eliminates rounding mismatches caused by
        // dynamic column limit alignment (e.g., 100 aligned to 105).
        // ====================================================================
        const isSeerr = this.state.libraryId === 'seerr';
        const pageLimit = isSeerr ? 100 : this.state.limit || 100;
        const currentPage = Math.floor(this.state.startIndex / pageLimit) + 1;
        const totalPages = Math.ceil(this.state.totalRecordCount / pageLimit) || 1;
        const targetPage = currentPage + direction;

        // Bounds check: ensure target page stays within valid [1, totalPages] range
        if (targetPage < 1 || targetPage > totalPages) return;

        if (isSeerr) {
            const currentParams = new URLSearchParams();
            if (this.params.seerrType) currentParams.set('seerrType', this.params.seerrType);
            if (this.params.mediaType) currentParams.set('mediaType', this.params.mediaType);
            // Preserve Seerr filter selections across pages
            const activeGenre = this.state.filters?.genre || this.params.genreId || this.params.genre;
            if (activeGenre) currentParams.set('genreId', activeGenre);
            const activeLang = this.state.filters?.language || this.params.language;
            if (activeLang) currentParams.set('language', activeLang);
            const activeCert = this.state.filters?.certification || this.params.certification;
            if (activeCert) currentParams.set('certification', activeCert);
            if (this.params.studioId || this.params.studio)
                currentParams.set('studioId', this.params.studioId || this.params.studio);
            if (this.params.networkId || this.params.network)
                currentParams.set('networkId', this.params.networkId || this.params.network);
            if (this.params.keywordId || this.params.keywords || this.params.keyword)
                currentParams.set('keywordId', this.params.keywordId || this.params.keywords || this.params.keyword);
            if (this.params.name) currentParams.set('name', this.params.name);
            currentParams.set('page', targetPage);

            router.navigate(`/library/seerr?${currentParams.toString()}`);
            return;
        }

        // ====================================================================
        // PRESERVE ROUTE QUERY PARAMETERS ACROSS PAGE CHANGES
        // ====================================================================
        // Start from existing route parameters so deep links (e.g. season details
        // "See More" with parentId, includeItemTypes, viewModeIndex), custom search,
        // or favorite subsets don't lose their context when the user navigates pages.
        // ====================================================================
        const currentParams = new URLSearchParams();

        // Copy over all existing parameters from this.params except route path 'id' and 'page'
        if (this.params && typeof this.params === 'object') {
            for (const [key, value] of Object.entries(this.params)) {
                if (key !== 'id' && key !== 'page' && value !== undefined && value !== null && value !== '') {
                    currentParams.set(key, value);
                }
            }
        }

        // Active alphabet picker / character filter override
        const selectedChar = this.state.nameStartsWith || this.params.char;
        if (selectedChar) {
            currentParams.set('char', selectedChar);
        } else {
            currentParams.delete('char');
        }

        // ====================================================================
        // ACTIVE TAB / CATEGORY PRESERVATION
        // ====================================================================
        // Transmit the active category viewType (such as Collections, Favorites,
        // Episodes, Genres, or Albums) to ensure pagination keeps browsing the
        // current category instead of resetting back to the primary library default.
        // ====================================================================
        const activeTab = this.state.viewType || this.params.tab;
        if (activeTab && activeTab !== 'Items') {
            currentParams.set('tab', activeTab);
        } else {
            currentParams.delete('tab');
            currentParams.delete('viewType');
        }

        // ====================================================================
        // ACTIVE FILTERS PRESERVATION ACROSS PAGES
        // ====================================================================
        // When paginating with active filters (e.g. Unplayed, Genres, Ratings),
        // serialize and transmit state.filters in currentParams so the target
        // page request preserves all filter constraints rather than reverting
        // back to unfiltered defaults.
        // ====================================================================
        const activeFilters = this.state.filters;
        if (activeFilters && typeof activeFilters === 'object' && Object.keys(activeFilters).length > 0) {
            currentParams.set('filters', JSON.stringify(activeFilters));
        } else {
            currentParams.delete('filters');
        }

        // Apply updated target page
        currentParams.set('page', targetPage);

        router.navigate(`/library/${this.state.libraryId}?${currentParams.toString()}`);
    },

    /**
     * Toggles visibility of the subtle activity indicator at the bottom of the grid.
     * @param {boolean} show
     */
    _showInfiniteLoading(show) {
        const loader = this.$('#infinite-scroll-loader');
        if (loader) {
            if (show) {
                loader.classList.remove('hidden');
            } else {
                loader.classList.add('hidden');
            }
        }
    }
};
