import { storage } from '../../../utils/StorageService.js';
import { log } from '../LibraryConfig.js';

export const LibraryQuery = {
    _buildLibraryQuery(capturedViewType, isInfinite) {
        const params = {
            SortBy: this.state.sortBy,
            SortOrder: this.state.sortOrder,
            StartIndex: this.state.startIndex,
            Limit: this.state.limit,
            Recursive: true,
            // Include MediaSources, MediaStreams, Genres, Tags, SeriesId, and Path for accurate anime and audio badge evaluation
            Fields: 'DateCreated,ProductionYear,CommunityRating,OfficialRating,MediaSourceCount,Genres,Tags,ProviderIds,Path,SortName,MediaSources,MediaStreams,SeriesId',
            ImageTypeLimit: 1,
            EnableImageTypes: 'Primary,Backdrop,Thumb',
            EnableTotalRecordCount: true
        };

        // Store active query context for infinite scroll batch fetching
        this._lastFetchContext = {
            viewType: capturedViewType,
            params,
            isSeerr: false
        };

        // Only set ParentId if it's not the virtual 'all' library
        if (this.state.libraryId && this.state.libraryId !== 'all') {
            params.ParentId = this.state.libraryId;
        } else if (this.params.parentId) {
            params.ParentId = this.params.parentId;
        }

        // Apply Search Term if expanding search results
        if (this.params.searchTerm) {
            params.SearchTerm = decodeURIComponent(this.params.searchTerm);
            params.Recursive = true; // Always recursive for search
        }

        // Apply explicit item types from route (used for search/person expansion)
        if (this.params.includeItemTypes) {
            params.IncludeItemTypes = this.params.includeItemTypes;
        }

        // If it's a folder-based library (generic/Home Videos) or we are explicitly
        // in a "Folders" tab, disable recursion so we can browse the hierarchy.
        // When inside a Game console subfolder, ensure Recursive is true so all games within are loaded.
        if (this.state.isFolderLibrary || this.state.viewType === 'Folders') {
            params.Recursive = false;
        } else if (this.state.isGameLibrary && this.state.isSubFolder) {
            params.Recursive = true;
        }

        // Apply Filters
        /* -------------------------------------------------------------
         * Alphabet Filter vs Scroll Mode:
         * In unlimited scroll mode, the full library is loaded without
         * single-letter NameStartsWith filtering so users can scroll
         * seamlessly across the entire collection.
         * ------------------------------------------------------------- */
        const isScrollToLetterMode = isInfinite && storage.getItem('pref:alphaPickerScrollMode') !== 'false';
        if (this.state.nameStartsWith && !isScrollToLetterMode) {
            if (this.state.nameStartsWith === '#') {
                params.NameLessThan = 'A';
            } else {
                params.NameStartsWith = this.state.nameStartsWith;
            }
        }

        let subViewItemTypes = 'Movie,Series'; // Exclude Episode by default for all genre/studio/tag views
        const info = this.state.libraryInfo;
        // Infer music collection if Type is MusicAlbum, MusicArtist, MusicGenre, or CollectionType is music
        const isMusic =
            info?.CollectionType === 'music' ||
            ['MusicAlbum', 'MusicArtist', 'Audio', 'MusicGenre'].includes(info?.Type);
        const isTv =
            info?.CollectionType === 'tvshows' ||
            ['Series', 'Season', 'Episode', 'TvChannel', 'TvProgram'].includes(info?.Type);
        const isGame =
            this.state.isGameLibrary ||
            (info?.CollectionType === 'games' &&
                info?.CollectionType !== 'homevideos' &&
                info?.CollectionType !== 'photos');

        if (isGame || info?.CollectionType === 'books') {
            subViewItemTypes = 'Book';
        } else if (isMusic) {
            subViewItemTypes = 'MusicAlbum,Audio';
        } else if (isTv) {
            subViewItemTypes = 'Series';
        } else if (info?.CollectionType === 'movies') {
            subViewItemTypes = 'Movie';
        } else if (info?.CollectionType === 'musicvideos') {
            subViewItemTypes = 'MusicVideo';
        } else {
            log.info(
                'Defaulting to Movie/TV subview types for unknown collection:',
                info?.Type,
                info?.CollectionType
            );
        }

        // Apply Genre Filter (From Route)
        if (this.params.genreId) {
            params.GenreIds = this.params.genreId;
            params.Recursive = true;
            params.IncludeItemTypes = this.params.includeItemTypes || subViewItemTypes; // Adapt to library type
        }

        // Apply Studio Filter (From Route)
        if (this.params.studioId) {
            params.StudioIds = this.params.studioId;
            params.IncludeItemTypes = this.params.includeItemTypes || subViewItemTypes;
        }

        // Apply Year Filter (From Route)
        if (this.params.year) {
            params.Years = decodeURIComponent(this.params.year);
            params.IncludeItemTypes = this.params.includeItemTypes || subViewItemTypes;
        }

        // Apply Person Filter (From Route)
        if (this.params.personId) {
            const itemTypes = this.params.includeItemTypes || subViewItemTypes;
            params.IncludeItemTypes = itemTypes;

            // Jellyfin uses ArtistIds instead of PersonIds for music tracks and albums
            if (itemTypes.includes('Audio') || itemTypes.includes('MusicAlbum')) {
                params.ArtistIds = this.params.personId;
            } else {
                params.PersonIds = this.params.personId;
            }
        }

        // Apply Tag Filter (From Route)
        if (this.params.tagName) {
            params.Tags = decodeURIComponent(this.params.tagName);
            params.IncludeItemTypes = this.params.includeItemTypes || subViewItemTypes;
        }

        // Apply Advanced Filters
        if (this.state.filters) {
            const f = this.state.filters;
            const filtersParam = [];

            // Boolean Filters that map to 'Filters' param
            if (f.IsPlayed) filtersParam.push('IsPlayed');
            if (f.IsUnplayed) filtersParam.push('IsUnplayed');
            if (f.IsResumable) filtersParam.push('IsResumable');
            if (f.IsFavorite) filtersParam.push('IsFavorite');

            if (filtersParam.length > 0) {
                if (params.Filters) {
                    params.Filters = params.Filters + ',' + filtersParam.join(',');
                } else {
                    params.Filters = filtersParam.join(',');
                }
            }

            // Boolean params
            if (f.HasSubtitles) params.HasSubtitles = true;
            if (f.HasTrailer) params.HasTrailer = true;
            if (f.HasSpecialFeature) params.HasSpecialFeature = true;
            if (f.HasThemeSong) params.HasThemeSong = true;
            if (f.HasThemeVideo) params.HasThemeVideo = true;

            // Video Type booleans
            if (f.IsHD !== undefined) params.IsHD = f.IsHD;
            if (f.Is4K) params.Is4K = true;
            if (f.Is3D) params.Is3D = true;

            // ------------------------------------------------------------------
            // Multi-Value Query Filters (Genres, Years, Ratings, Tags, Languages)
            // ------------------------------------------------------------------
            if (f.Genres) {
                // Pipe-delimited genre names are accepted universally across Jellyfin 10.x - 12.0+
                // (bound via PipeDelimitedCollectionModelBinder directly to InternalItemsQuery.Genres).
                // Split on either pipe or legacy comma to handle current and previously stored filters.
                const genreList = (f.Genres.includes('|') ? f.Genres.split('|') : f.Genres.split(','))
                    .map((g) => g.trim())
                    .filter(Boolean);

                // Filter out any stale raw GUIDs that were stored during early JF12 test sessions
                const validGenres = genreList.filter(
                    (g) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(g)
                );

                // Only attach parameter if valid genre names remain after sanitization
                if (validGenres.length > 0) {
                    params.Genres = validGenres.join('|');
                }
            }
            if (f.Years) params.Years = f.Years;
            if (f.OfficialRatings) {
                // Pipe-delimited parental ratings as expected by Jellyfin's PipeDelimitedCollectionModelBinder
                const ratingsList = (
                    f.OfficialRatings.includes('|') ? f.OfficialRatings.split('|') : f.OfficialRatings.split(',')
                )
                    .map((r) => r.trim())
                    .filter(Boolean);
                if (ratingsList.length > 0) {
                    params.OfficialRatings = ratingsList.join('|');
                }
            }
            if (f.Tags) {
                // Pipe-delimited tag names as expected by Jellyfin's PipeDelimitedCollectionModelBinder
                const tagsList = (f.Tags.includes('|') ? f.Tags.split('|') : f.Tags.split(','))
                    .map((t) => t.trim())
                    .filter(Boolean);
                if (tagsList.length > 0) {
                    params.Tags = tagsList.join('|');
                }
            }
            if (f.Studios) params.StudioIds = f.Studios;

            // Jellyfin 12+ Audio & Subtitle Language track filters (Comma-delimited collection binder)
            if (f.AudioLanguages) params.AudioLanguages = f.AudioLanguages;
            if (f.SubtitleLanguages) params.SubtitleLanguages = f.SubtitleLanguages;
        }
        return params;
    },

    _applyMainItemTypes(params) {
        // Standard Item Fetch
        if (this.state.isGameLibrary || this.state.libraryInfo?.CollectionType === 'games') {
            // When browsing a Game library at root as folders, do not restrict to 'Book'
            // so that Jellyfin returns top-level console Folders.
            // Inside subfolders, query 'Book' items (game ROMs).
            if (this.state.isSubFolder) {
                params.IncludeItemTypes = 'Book';
            } else {
                // At root folder level: leave IncludeItemTypes empty to return console Folders
                params.IncludeItemTypes = '';
            }
        } else if (this.state.libraryInfo?.CollectionType === 'books') {
            params.IncludeItemTypes = 'Book';
        } else if (this.state.libraryInfo?.CollectionType === 'tvshows') {
            params.IncludeItemTypes = 'Series';
        } else if (this.state.libraryInfo?.CollectionType === 'movies') {
            params.IncludeItemTypes = 'Movie';
        } else if (
            this.state.libraryInfo?.CollectionType === 'boxsets' ||
            this.state.libraryInfo?.CollectionType === 'playlists'
        ) {
            params.IncludeItemTypes =
                this.state.libraryInfo.CollectionType === 'boxsets' ? 'BoxSet' : 'Playlist';
            params.Recursive = true;
        } else if (this.state.libraryInfo?.CollectionType === 'music' && !this.params.genreId) {
            // For standard Item fetches in Music libraries without specific subview filters like genre
            params.IncludeItemTypes = 'MusicAlbum';
        } else if (this.state.libraryInfo?.CollectionType === 'musicvideos') {
            params.IncludeItemTypes = 'MusicVideo';
        }
    }
};
