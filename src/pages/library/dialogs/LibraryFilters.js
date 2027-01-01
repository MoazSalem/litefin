import { api } from '../../../api/index.js';
import { sortByLabel } from '../../../utils/TextCollation.js';
import { MOVIE_GENRES_FALLBACK, TV_GENRES_FALLBACK, SEERR_LANGUAGES, SEERR_MOVIE_CERTIFICATIONS, SEERR_TV_CERTIFICATIONS } from '../../../utils/seerrGenres.js';
import { log } from '../LibraryConfig.js';

export const LibraryFilters = {
    async _handleFilter() {
        const isSeerr = this.state.libraryId === 'seerr' || this.state.libraryInfo?.CollectionType === 'seerr';

        if (isSeerr) {
            const rawMediaType = this.params.mediaType || (this.params.seerrType === 'network' ? 'tv' : 'movie');
            const mediaType =
                rawMediaType === 'tv' || rawMediaType === 'series' || rawMediaType === 'tvshows' ? 'tv' : 'movie';
            const isTv = mediaType === 'tv';
            // Strictly show movie genres for movies, and TV genres for series
            const genreList = isTv ? TV_GENRES_FALLBACK : MOVIE_GENRES_FALLBACK;
            const certList = isTv ? SEERR_TV_CERTIFICATIONS : SEERR_MOVIE_CERTIFICATIONS;

            const currentGenre =
                this.state.filters.genre !== undefined
                    ? this.state.filters.genre
                    : this.params.genreId || this.params.genre;

            // Ensure current selected genre(s) from params or state are recognized
            if (this.state.filters.genre === undefined && currentGenre) {
                this.state.filters.genre = currentGenre.toString();
            }

            const currentLanguage =
                this.state.filters.language !== undefined ? this.state.filters.language : this.params.language;

            if (this.state.filters.language === undefined && currentLanguage) {
                this.state.filters.language = currentLanguage.toString();
            }

            const currentCertification =
                this.state.filters.certification !== undefined
                    ? this.state.filters.certification
                    : this.params.certification;

            if (this.state.filters.certification === undefined && currentCertification) {
                this.state.filters.certification = currentCertification.toString();
            }

            const filtersData = {
                Genres: genreList.map((g) => ({
                    label: g.name,
                    value: g.id.toString(),
                    type: 'multi'
                })),
                Languages: SEERR_LANGUAGES.map((l) => ({
                    label: l.name,
                    value: l.id,
                    type: 'multi'
                })),
                Certifications: certList.map((c) => ({
                    label: c.name,
                    value: c.id,
                    type: 'multi'
                }))
            };

            this._renderFilterModal(filtersData);
            return;
        }

        // 1. Fetch Dynamic Filters
        // We need ParentId and IncludeItemTypes from current params/state
        // Fix: Use libraryInfo or derive types.
        let includeItemTypes = 'Movie,Series,Episode'; // Default broad

        if (this.state.libraryInfo) {
            const type = this.state.libraryInfo.CollectionType;
            if (type === 'movies') includeItemTypes = 'Movie';
            else if (type === 'tvshows') includeItemTypes = 'Series';
            else if (type === 'music') includeItemTypes = 'MusicArtist,MusicAlbum,Audio';
        }

        const params = {
            ParentId: this.state.parentId ? this.state.parentId : this.state.libraryId,
            IncludeItemTypes: includeItemTypes,
            Recursive: true
        };

        // If we are in a specific view, we might need to adjust params
        // For now, let's just pass what we have.
        let filtersData = null;
        try {
            filtersData = await api.getItemFilters(params);
        } catch (e) {
            log.error('Failed to fetch filters', e);
            // We can still show static filters
            filtersData = {
                Genres: [],
                OfficialRatings: [],
                Tags: [],
                Years: [],
                AudioLanguages: [],
                SubtitleLanguages: []
            };
        }

        this._renderFilterModal(filtersData);
    },

    _buildFilterSections(data) {
        const isSeerr = this.state.libraryId === 'seerr' || this.state.libraryInfo?.CollectionType === 'seerr';
        const isMusic = this.state.libraryInfo?.CollectionType === 'music';

        // ------------------------------------------------------------------
        // Parse Genres: Supports both plain string arrays and modern Name/Id objects
        // In all cases, map value to the Genre Name string for library queries
        // ------------------------------------------------------------------
        const genreItems = Array.isArray(data?.Genres)
            ? data.Genres.map((g) => {
                  if (typeof g === 'object' && g !== null) {
                      // Extract name string, accommodating both PascalCase and camelCase keys
                      const name = g.Name || g.name || g.label || g.value || '';
                      return {
                          label: name,
                          value: name,
                          type: g.type || 'multi'
                      };
                  }
                  return { label: g, value: g, type: 'multi' };
              }).filter((item) => Boolean(item.label && item.value))
            : [];

        // ------------------------------------------------------------------
        // Parse Jellyfin 12+ Audio & Subtitle Languages
        // ------------------------------------------------------------------
        const audioLanguageItems = Array.isArray(data?.AudioLanguages)
            ? data.AudioLanguages.map((l) => ({
                  label: l.Name || l.label || l.Value || l,
                  value: l.Value || l.value || l,
                  type: 'multi'
              }))
            : [];

        const subtitleLanguageItems = Array.isArray(data?.SubtitleLanguages)
            ? data.SubtitleLanguages.map((l) => ({
                  label: l.Name || l.label || l.Value || l,
                  value: l.Value || l.value || l,
                  type: 'multi'
              }))
            : [];

        const languageItems = Array.isArray(data?.Languages)
            ? data.Languages.map((l) => (typeof l === 'object' ? l : { label: l, value: l, type: 'multi' }))
            : [];

        const certificationItems = Array.isArray(data?.Certifications)
            ? data.Certifications.map((c) => (typeof c === 'object' ? c : { label: c, value: c, type: 'multi' }))
            : [];

        // Sections Definition
        const sections = isSeerr
            ? [
                  {
                      title: 'Genres',
                      id: 'sec-genres',
                      itemKey: 'genre', // Key in state.filters for Seerr
                      separator: ',',
                      items: sortByLabel(genreItems)
                  },
                  {
                      title: 'OriginalLanguage',
                      id: 'sec-languages',
                      itemKey: 'language', // Key in state.filters for Seerr
                      separator: '|', // Pipe-separated ISO codes for Seerr/TMDB e.g. ar|zh
                      items: languageItems
                  },
                  {
                      title: 'ContentRating',
                      id: 'sec-certifications',
                      itemKey: 'certification', // Key in state.filters for Seerr
                      separator: '|', // Pipe-separated certification values e.g. NR|G|PG-13
                      items: certificationItems
                  }
              ]
            : [
                  {
                      title: 'Filters',
                      id: 'sec-filters',
                      items: [
                          { label: 'Played', key: 'IsPlayed', type: 'boolean' },
                          { label: 'Unplayed', key: 'IsUnplayed', type: 'boolean' },
                          { label: 'OptionResumable', key: 'IsResumable', type: 'boolean' },
                          { label: 'Favorites', key: 'IsFavorite', type: 'boolean' }
                      ]
                  },
                  {
                      title: 'Features',
                      id: 'sec-features',
                      hidden: isMusic, // Hide video features for music
                      items: [
                          { label: 'Subtitles', key: 'HasSubtitles', type: 'boolean' },
                          { label: 'Trailer', key: 'HasTrailer', type: 'boolean' },
                          { label: 'SpecialFeatures', key: 'HasSpecialFeature', type: 'boolean' },
                          { label: 'ThemeSong', key: 'HasThemeSong', type: 'boolean' },
                          { label: 'ThemeVideo', key: 'HasThemeVideo', type: 'boolean' }
                      ]
                  },
                  {
                      title: 'Genres',
                      id: 'sec-genres',
                      itemKey: 'Genres', // Key in state
                      separator: '|', // Pipe-delimited collection required by Jellyfin backend
                      items: sortByLabel(genreItems)
                  },
                  {
                      title: 'HeaderParentalRatings',
                      id: 'sec-ratings',
                      itemKey: 'OfficialRatings',
                      separator: '|', // Pipe-delimited collection required by Jellyfin backend
                      items: (data?.OfficialRatings || []).map((r) => ({ label: r, value: r, type: 'multi' }))
                  },
                  {
                      title: 'Tags',
                      id: 'sec-tags',
                      itemKey: 'Tags',
                      separator: '|', // Pipe-delimited collection required by Jellyfin backend
                      items: sortByLabel((data?.Tags || []).map((t) => ({ label: t, value: t, type: 'multi' })))
                  },
                  {
                      title: 'HeaderVideoTypes',
                      id: 'sec-videotypes',
                      hidden: isMusic, // Hide video types for music
                      itemKey: 'VideoTypes', // Comma list
                      items: [
                          { label: 'OptionBluray', value: 'Bluray', type: 'multi' },
                          { label: 'OptionDvd', value: 'Dvd', type: 'multi' },
                          { label: 'Option4K', key: 'Is4K', type: 'boolean' },
                          { label: 'OptionIsHD', key: 'IsHD', type: 'boolean' },
                          { label: 'OptionIsSD', key: 'IsSD', type: 'boolean' },
                          { label: 'Option3D', key: 'Is3D', type: 'boolean' }
                      ]
                  },
                  {
                      title: 'AudioTracks',
                      id: 'sec-audio-languages',
                      hidden: isMusic, // Hide audio track filter for music
                      itemKey: 'AudioLanguages',
                      items: audioLanguageItems
                  },
                  {
                      title: 'SubtitleTracks',
                      id: 'sec-subtitle-languages',
                      hidden: isMusic, // Hide subtitle track filter for music
                      itemKey: 'SubtitleLanguages',
                      items: subtitleLanguageItems
                  },
                  {
                      title: 'HeaderYears',
                      id: 'sec-years',
                      itemKey: 'Years',
                      items: (data?.Years || []).map((y) => ({
                          label: y.toString(),
                          value: y.toString(),
                          type: 'multi'
                      }))
                  }
              ];

        // Filter out empty and hidden sections
        const validSections = sections.filter((s) => s.items.length > 0 && !s.hidden);
        return validSections;
    }
};
