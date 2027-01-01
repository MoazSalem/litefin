import { i18n } from '../../../utils/i18n.js';
import { catalogQueryFromLibraryParams, seerrSortParam } from '../../../api/SeerrCatalog.js';
import { getGenreNameById } from '../../../utils/seerrGenres.js';

export const SeerrLibrary = {
    _prepareSeerrQuery() {
        // Filters → Seerr call dispatch lives in SeerrCatalog (shared with Discover custom rows)
        const seerrSortBy = seerrSortParam(this.state.sortBy, this.state.sortOrder);
        const catalogQuery = catalogQueryFromLibraryParams(this.params, this.state.filters, seerrSortBy);
        const mediaType = catalogQuery.mediaType;
        const selectedGenre = catalogQuery.genre;

        // Dynamically update title if genre filter changed
        if (selectedGenre) {
            const genreIds = selectedGenre.split(',').filter(Boolean);
            if (genreIds.length === 1) {
                const gName = getGenreNameById(genreIds[0], mediaType);
                if (gName) {
                    this.$('#library-title').textContent = gName;
                    this.title = gName;
                }
            } else if (genreIds.length > 1) {
                const names = genreIds.map((id) => getGenreNameById(id, mediaType)).filter(Boolean);
                const titleStr = names.join(' & ');
                this.$('#library-title').textContent = titleStr || i18n.t('Genres') || 'Genres';
                this.title = titleStr || i18n.t('Genres') || 'Genres';
            }
        }

        // Calculate active page for Seerr request (each page contains 100 items merged from 5 upstream pages)
        const seerrPage = Math.floor(this.state.startIndex / 100) + 1;
        return { catalogQuery, seerrPage };
    },

    _showSeerrPage(catalogQuery, seerrPage, items) {
        this._lastFetchContext = {
            viewType: 'seerr',
            isSeerr: true,
            catalogQuery
        };
        this.state.items = items || [];
        this.state.limit = 100;
        this.state.totalRecordCount =
            items.totalResults ||
            (items.totalPages ? items.totalPages * 100 : items.length ? (seerrPage + 1) * 100 : 0);

        const grid = this.$('#library-grid');
        if (grid) {
            grid.style.display = '';
            this._renderGrid(this.state.items);
        }
        this._updatePaginationUI();
        if (!this._pendingNavState) {
            this.setLoading(false);
        }
    }
};
