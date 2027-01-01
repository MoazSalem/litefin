import { i18n } from '../../utils/i18n.js';
import { getGenreNameById, getStudioNameById, getNetworkNameById } from '../../utils/seerrGenres.js';
import { log } from './LibraryConfig.js';

export const LibraryRoute = {
    _readLibraryRoute(isSeerrLibrary) {
        if (this.params.char) {
            this.state.nameStartsWith = decodeURIComponent(this.params.char);
        }

        // ====================================================================
        // PERSISTED CATEGORY / TAB REHYDRATION
        // ====================================================================
        // When paginating or following deep links to non-default library tabs
        // (such as Collections, Genres, Favorites, Episodes, Albums, etc.),
        // restore viewType from the route parameters so category context is
        // preserved rather than resetting back to the primary library default.
        // ====================================================================
        const tabParam = this.params.tab || this.params.viewType;
        if (tabParam) {
            // Unescape and apply the requested tab identifier to the state model
            this.state.viewType = decodeURIComponent(tabParam);
        }

        // ====================================================================
        // PERSISTED ROUTE FILTERS REHYDRATION
        // ====================================================================
        // When paginating or navigating via deep link with attached query filters,
        // restore state.filters from the route parameter so active filter subsets
        // (such as Unplayed, Genres, Parental Ratings, etc.) are preserved
        // across pages without reverting back to unfiltered defaults.
        // ====================================================================
        if (this.params.filters) {
            try {
                // Handle both direct JSON strings and URI-encoded query strings
                let parsedRouteFilters = this.params.filters;
                if (typeof parsedRouteFilters === 'string') {
                    try {
                        parsedRouteFilters = JSON.parse(parsedRouteFilters);
                    } catch {
                        parsedRouteFilters = JSON.parse(decodeURIComponent(parsedRouteFilters));
                    }
                }

                // Merge deserialized filters into existing page state
                if (parsedRouteFilters && typeof parsedRouteFilters === 'object') {
                    this.state.filters = Object.assign(this.state.filters || {}, parsedRouteFilters);
                }
            } catch (e) {
                log.error('Failed to parse route filters parameter', e);
            }
        }

        if (this.params.page) {
            const pageNum = parseInt(this.params.page, 10);
            if (!isNaN(pageNum) && pageNum > 0) {
                const pageLimit = isSeerrLibrary ? 100 : this.state.limit;
                this.state.startIndex = (pageNum - 1) * pageLimit;
            }
        }
    },

    _setSeerrLibraryInfo() {
        const rawMediaType = this.params.mediaType || (this.params.seerrType === 'network' ? 'tv' : 'movie');
        const mediaType =
            rawMediaType === 'tv' || rawMediaType === 'series' || rawMediaType === 'tvshows' ? 'tv' : 'movie';
        let seerrTitle = this.params.name ? decodeURIComponent(this.params.name) : '';
        const gId = this.params.genreId || this.params.genre;
        if (!seerrTitle) {
            const sId = this.params.studioId || this.params.studio;
            const nId = this.params.networkId || this.params.network;
            if (gId) seerrTitle = getGenreNameById(gId, mediaType) || i18n.t('HeaderGenre') || 'Genre';
            else if (sId) seerrTitle = getStudioNameById(sId) || i18n.t('HeaderStudio') || 'Studio';
            else if (nId) seerrTitle = getNetworkNameById(nId) || i18n.t('Network') || 'Network';
            else seerrTitle = i18n.t('Discover') || 'Discover';
        }
        if (gId && !this.state.filters.genre) {
            this.state.filters.genre = gId.toString();
        }
        this.state.libraryInfo = {
            Name: seerrTitle,
            CollectionType: 'seerr'
        };
        this.$('#library-title').textContent = seerrTitle;
        this.title = seerrTitle;
    },

    _setVirtualLibraryInfo() {
        // Setup default state for virtual library
        let virtualTitle = i18n.t('SearchResults');

        if (this.params.personName) {
            virtualTitle = decodeURIComponent(this.params.personName);
        } else if (this.params.searchTerm) {
            virtualTitle = `${i18n.t('Search')}: ${decodeURIComponent(this.params.searchTerm)}`;
        } else if (this.params.IsFavorite === 'true') {
            // =============================================================
            // TRANSLATABLE TYPE-SPECIFIC FAVORITE HEADERS
            // =============================================================
            // Maps the includeItemTypes query filter parameters to localized
            // singular or plural display values (e.g. Movies, TV Shows, etc.).
            // =============================================================
            let typeLabel = '';
            if (this.params.includeItemTypes) {
                if (this.params.includeItemTypes.includes('Movie')) {
                    typeLabel = i18n.t('Movies') || 'Movies';
                } else if (this.params.includeItemTypes.includes('Series')) {
                    typeLabel = i18n.t('TypeOptionPluralSeries') || 'TV Shows';
                } else if (this.params.includeItemTypes.includes('Season')) {
                    typeLabel = i18n.t('HeaderSeasons') || 'Seasons';
                } else if (this.params.includeItemTypes.includes('Episode')) {
                    typeLabel = i18n.t('Episodes') || 'Episodes';
                } else if (this.params.includeItemTypes.includes('TvChannel')) {
                    typeLabel = i18n.t('LiveTv') || 'Live TV';
                } else if (this.params.includeItemTypes.includes('Person')) {
                    typeLabel = i18n.t('People') || 'People';
                } else if (this.params.includeItemTypes.includes('MusicArtist')) {
                    typeLabel = i18n.t('Artists') || 'Artists';
                } else if (this.params.includeItemTypes.includes('MusicAlbum')) {
                    typeLabel = i18n.t('Albums') || 'Albums';
                } else if (this.params.includeItemTypes.includes('Audio')) {
                    typeLabel = i18n.t('Songs') || 'Songs';
                }
            }

            // Format title as e.g. "Favorites - Movies" or just fallback to "Favorites"
            virtualTitle = `${i18n.t('Favorites') || 'Favorites'}${typeLabel ? ' - ' + typeLabel : ''}`;
        }

        this.state.libraryInfo = {
            Name: virtualTitle,
            CollectionType: 'all',
            // Propagate personId to libraryInfo so filters know the context if needed
            PersonId: this.params.personId
        };

        this.$('#library-title').textContent = virtualTitle;
        this.title = virtualTitle;
    }
};
