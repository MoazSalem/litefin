import { creditMediaType } from './PersonCredits.js';
import { appearancesTitle, destroyPersonGrids, mountPersonGrid } from '../person/PersonGrids.js';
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
        destroyPersonGrids(this);
        worksContainer.innerHTML = '';

        const filter = this._selectedFilter; // 'all' | 'movie' | 'tv'

        // Helper filter to match media types
        const matchesFilter = (item) => {
            if (!item) return false;
            if (filter === 'all') return true;
            return creditMediaType(item) === filter;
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

        const creditCard = (item, crew) => {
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
            const role = item.Role || item._roleName || (crew ? item.job || item.department : item.character) || '';
            const poster = item.posterPath || item.poster_path || item.PosterPath || tmdbPathOf(item._imageUrl);

            return {
                Id: item.id || item.Id || `tmdb-${itemMediaType}-${item.id || item._tmdbId}`,
                Name: item.title || item.name || item.Name || '',
                Type: itemMediaType === 'tv' ? 'Series' : 'Movie',
                ProductionYear: releaseYear || null,
                _mediaType: itemMediaType,
                _tmdbId: item._tmdbId || item.id || item.Id,
                ...(crew ? { _isCrew: true } : {}),
                Role: role,
                _roleName: role,
                _imageUrl: poster ? tmdbUrl('w342', poster) : item._imageUrl || '',
                _detailImageUrl: poster ? tmdbUrl('w500', poster) : item._detailImageUrl || '',
                _seerrStatus: item.mediaInfo?.status || item._seerrStatus || 0,
                _rating: item.voteAverage || item.vote_average || item.CommunityRating || 0
            };
        };

        const mountCredits = (credits, crew) => {
            const sorted = credits.filter(matchesFilter).sort(sortByDateDesc);
            const items = this._mergeCredits(sorted, crew).map((item) => creditCard(item, crew));
            if (!items.length) return;
            mountPersonGrid(this, worksContainer, crew ? 'crew' : 'appearances', items, {
                title: crew ? i18n.t('HeaderCrew') || i18n.t('Crew') || 'Crew' : appearancesTitle(),
                gridClass: 'person-grid seerr-person-grid',
                contextType: 'discover',
                limit: 200,
                allowSeeMore: false
            });
        };
        mountCredits(this._allCast, false);
        mountCredits(this._allCrew, true);

        // Re-link focus chain for newly mounted grids
        this._registerWorkSections();
    }
};
