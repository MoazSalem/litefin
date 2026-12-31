import MediaGrid from '../../../components/MediaGrid.js';
import { i18n } from '../../../utils/i18n.js';
import { tmdbUrl } from '../../../api/seerrNormalize.js';

/**
 * Recovers the TMDB file path ("/abc.jpg") from an image URL built by tmdbUrl,
 * whether it points at TMDB or at the server plugin's image proxy.
 * @param {string} url
 * @returns {string} The path, or '' when the URL is not a TMDB image
 */
function tmdbPathOf(url) {
    const match = typeof url === 'string' ? url.match(/\/t\/p\/[^/]+(\/[^/?#]+)$/) : null;
    return match ? match[1] : '';
}

export const PersonWorks = {
    /**
     * Filters cast and crew data based on the active tab and mounts MediaGrid components.
     */
    _renderFilteredGrids() {
        const worksContainer = this.$('#person-works');
        if (!worksContainer) return;

        // Clear previous grid components
        Object.values(this._grids).forEach((comp) => comp.destroy());
        this._grids = {};
        worksContainer.innerHTML = '';

        const filter = this._selectedFilter; // 'all' | 'movie' | 'tv'

        // Helper filter to match media types
        const matchesFilter = (item) => {
            if (!item) return false;
            if (filter === 'all') return true;
            const itemType =
                item.mediaType ||
                item.media_type ||
                item._mediaType ||
                (item.Type === 'Series' ? 'tv' : item.Type === 'Movie' ? 'movie' : '') ||
                (item.title || item.releaseDate || item.release_date ? 'movie' : 'tv');
            return itemType === filter;
        };

        // Helper to extract timestamp score from various date properties
        const getItemDateScore = (item) => {
            const rawDate =
                item.releaseDate ||
                item.release_date ||
                item.firstAirDate ||
                item.first_air_date ||
                item.ReleaseDate ||
                item.PremiereDate ||
                '';
            if (!rawDate) return 0;
            const parsed = new Date(rawDate).getTime();
            return isNaN(parsed) ? 0 : parsed;
        };

        // Date descending comparator with popularity tie-breaker
        const sortByDateDesc = (a, b) => {
            const dateA = getItemDateScore(a);
            const dateB = getItemDateScore(b);
            if (dateA !== dateB) {
                return dateB - dateA; // Newest first
            }
            return (b.popularity || b.voteAverage || 0) - (a.popularity || a.voteAverage || 0);
        };

        // ────────────────────────────────────────────────────────────
        // 1. Process Appearances (Cast)
        // ────────────────────────────────────────────────────────────
        // Filter by media category, sort chronologically, and merge repeating titles
        const rawFilteredCast = this._allCast.filter(matchesFilter).sort(sortByDateDesc);

        const mergedCast = this._mergeCredits(rawFilteredCast, false);

        const filteredCast = mergedCast.map((item) => {
            const itemMediaType =
                item._mediaType ||
                item.mediaType ||
                item.media_type ||
                (item.Type === 'Series' ? 'tv' : item.Type === 'Movie' ? 'movie' : '') ||
                (item.title || item.releaseDate || item.release_date ? 'movie' : 'tv');

            const releaseDateStr =
                item.releaseDate ||
                item.release_date ||
                item.firstAirDate ||
                item.first_air_date ||
                item.ReleaseDate ||
                '';
            const releaseYear = releaseDateStr ? releaseDateStr.substring(0, 4) : '';
            const role = item.Role || item._roleName || item.character || '';
            const poster = item.posterPath || item.poster_path || item.PosterPath || tmdbPathOf(item._imageUrl);

            return {
                Id: item.id || item.Id || `tmdb-${itemMediaType}-${item.id || item._tmdbId}`,
                Name: item.title || item.name || item.Name || '',
                Type: itemMediaType === 'tv' ? 'Series' : 'Movie',
                ProductionYear: releaseYear || null,
                _mediaType: itemMediaType,
                _tmdbId: item._tmdbId || item.id || item.Id,
                Role: role,
                _roleName: role,
                _imageUrl: poster ? tmdbUrl('w342', poster) : item._imageUrl || '',
                _detailImageUrl: poster ? tmdbUrl('w500', poster) : item._detailImageUrl || '',
                _seerrStatus: item.mediaInfo?.status || item._seerrStatus || 0,
                _rating: item.voteAverage || item.vote_average || item.CommunityRating || 0
            };
        });

        // ────────────────────────────────────────────────────────────
        // 2. Process Crew Credits
        // ────────────────────────────────────────────────────────────
        // Filter by media category, sort chronologically, and merge repeating titles
        const rawFilteredCrew = this._allCrew.filter(matchesFilter).sort(sortByDateDesc);

        const mergedCrew = this._mergeCredits(rawFilteredCrew, true);

        const filteredCrew = mergedCrew.map((item) => {
            const itemMediaType =
                item._mediaType ||
                item.mediaType ||
                item.media_type ||
                (item.Type === 'Series' ? 'tv' : item.Type === 'Movie' ? 'movie' : '') ||
                (item.title || item.releaseDate || item.release_date ? 'movie' : 'tv');

            const releaseDateStr =
                item.releaseDate ||
                item.release_date ||
                item.firstAirDate ||
                item.first_air_date ||
                item.ReleaseDate ||
                '';
            const releaseYear = releaseDateStr ? releaseDateStr.substring(0, 4) : '';
            const job = item.Role || item._roleName || item.job || item.department || '';
            const poster = item.posterPath || item.poster_path || item.PosterPath || tmdbPathOf(item._imageUrl);

            return {
                Id: item.id || item.Id || `tmdb-${itemMediaType}-${item.id || item._tmdbId}`,
                Name: item.title || item.name || item.Name || '',
                Type: itemMediaType === 'tv' ? 'Series' : 'Movie',
                ProductionYear: releaseYear || null,
                _mediaType: itemMediaType,
                _tmdbId: item._tmdbId || item.id || item.Id,
                _isCrew: true,
                Role: job,
                _roleName: job,
                _imageUrl: poster ? tmdbUrl('w342', poster) : item._imageUrl || '',
                _detailImageUrl: poster ? tmdbUrl('w500', poster) : item._detailImageUrl || '',
                _seerrStatus: item.mediaInfo?.status || item._seerrStatus || 0,
                _rating: item.voteAverage || item.vote_average || item.CommunityRating || 0
            };
        });

        // Mount Appearances Grid if items are present
        if (filteredCast.length > 0) {
            this._grids.appearances = new MediaGrid({
                id: 'person-appearances',
                title: i18n.t('HeaderAppearances') || i18n.t('Appearances') || 'Appearances',
                items: filteredCast,
                type: 'poster',
                gridClass: 'person-grid seerr-person-grid',
                contextType: 'discover',
                limit: 200,
                allowSeeMore: false,
                onClick: (card) => this._saveStateAndNavigate('person-appearances-items', card)
            });
            this._grids.appearances.mount(worksContainer);
        }

        // Mount Crew Grid if items are present
        if (filteredCrew.length > 0) {
            this._grids.crew = new MediaGrid({
                id: 'person-crew',
                title: i18n.t('HeaderCrew') || i18n.t('Crew') || 'Crew',
                items: filteredCrew,
                type: 'poster',
                gridClass: 'person-grid seerr-person-grid',
                contextType: 'discover',
                limit: 200,
                allowSeeMore: false,
                onClick: (card) => this._saveStateAndNavigate('person-crew-items', card)
            });
            this._grids.crew.mount(worksContainer);
        }

        // Re-link focus chain for newly mounted grids
        this._registerWorkSections();
    }
};
