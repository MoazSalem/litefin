import { api } from '../../../api/index.js';
import { i18n } from '../../../utils/i18n.js';
import { state } from '../../../core/StateManager.js';
import { log } from '../LibraryConfig.js';

export const LibraryInfo = {
    async _fetchLibraryInfo() {
        if (this.state.libraryId === 'all') {
            return;
        }

        try {
            let item = null;

            // Check if library metadata is already available from in-memory user views
            const cachedLibraries = state.get('home:libraries');
            if (Array.isArray(cachedLibraries)) {
                const found = cachedLibraries.find((lib) => lib && lib.Id === this.state.libraryId);
                if (found) {
                    item = { ...found };
                }
            }

            // Fallback to server query if library was not found in local memory cache
            if (!item) {
                item = await api.getItem(this.state.libraryId);
            }

            // If the libraryId is a deep link to an Album/Artist/Series, it won't have a CollectionType.
            // Fake it so the LibraryPage behaves like it's inside that specific library type.
            if (!item.CollectionType) {
                // Inherit parent collectionType from route parameter if available
                if (this.params.collectionType) {
                    item.CollectionType = this.params.collectionType;
                } else if (['MusicAlbum', 'MusicArtist', 'Audio', 'MusicGenre', 'Artist'].includes(item.Type)) {
                    item.CollectionType = 'music';
                } else if (['Series', 'Season', 'Episode', 'TvChannel', 'TvProgram'].includes(item.Type)) {
                    item.CollectionType = 'tvshows';
                } else if (item.Type === 'MusicVideo') {
                    item.CollectionType = 'musicvideos';
                } else if (['Movie', 'BoxSet', 'Video'].includes(item.Type)) {
                    item.CollectionType = 'movies';
                } else if (['Photo', 'PhotoAlbum'].includes(item.Type)) {
                    item.CollectionType = 'photos';
                } else if (item.Type === 'Book') {
                    item.CollectionType = 'books';
                }
            }

            // Identify media collections that must NEVER be misidentified as game libraries
            const isMediaCol =
                item.CollectionType === 'homevideos' ||
                item.CollectionType === 'photos' ||
                item.CollectionType === 'movies' ||
                item.CollectionType === 'tvshows' ||
                item.CollectionType === 'music' ||
                item.CollectionType === 'musicvideos' ||
                item.CollectionType === 'playlists' ||
                item.CollectionType === 'boxsets';

            // Detect Game libraries (JellyEmu collections or libraries specifically named after games/roms using word boundaries)
            const libNameLower = (item.Name || '').toLowerCase();
            const isGameKeyword = /\b(games?|roms?|emulators?|emulation|jellyemu|retroarch|retrogames?)\b/i.test(
                libNameLower
            );

            if (
                !isMediaCol &&
                (item.CollectionType === 'games' ||
                    (isGameKeyword && item.CollectionType !== 'books') ||
                    this.params.isGame === 'true')
            ) {
                this.state.isGameLibrary = true;
            } else {
                this.state.isGameLibrary = false;
            }

            // If the item fetched is a Folder, we are in a sub-folder view.
            this.state.isSubFolder =
                item.Type === 'Folder' || (item.Type === 'CollectionFolder' && !item.CollectionType && item.ParentId);

            // Inherit isGameLibrary if we are inside a verified games library
            // or if the console folder explicitly matches a gaming console name under an existing game context.
            if (!isMediaCol && !this.state.isGameLibrary && this.state.isSubFolder && this.params.isGame === 'true') {
                const isConsoleName =
                    /\b(nintendo|sega|sony|atari|game boy|gameboy|gba|gbc|snes|nes|n64|playstation|psx|ps1|ps2|genesis|megadrive|game gear|dreamcast|mame|arcade|neogeo)\b/i.test(
                        libNameLower
                    );
                if (isConsoleName) {
                    this.state.isGameLibrary = true;
                }
            }

            // Flag this as a folder-based library if it matches 'folders' type,
            // or is a generic collection without a specific media type.
            // For game libraries: ONLY the root library is treated as folders (to list console folders).
            // Once inside a console folder, isFolderLibrary is false so all games are loaded directly/recursively.
            this.state.isFolderLibrary =
                (this.state.isGameLibrary && !this.state.isSubFolder) ||
                (!this.state.isGameLibrary &&
                    (item.CollectionType === 'folders' ||
                        item.CollectionType === 'homevideos' ||
                        item.CollectionType === 'photos' ||
                        (!item.CollectionType &&
                            (item.Type === 'CollectionFolder' || item.Type === 'UserView' || item.Type === 'Folder'))));

            this.state.libraryInfo = item;
            let title = item.Name;

            // =========================================================================
            // FAVORITES TITLE DECORATION (FETCH)
            // =========================================================================
            // If the route contains an explicit 'IsFavorite=true' query parameter,
            // we prepend the localized 'Favorites' string to the library page title.
            // =========================================================================
            if (this.params.IsFavorite === 'true') {
                title = `${i18n.t('Favorites') || 'Favorites'} - ${title}`;
            }

            this.$('#library-title').textContent = title;
            this.title = title; // Update Page title
        } catch (e) {
            log.error('Failed to fetch info', e);
            // Ensure libraryInfo is never null or undefined on failure
            if (!this.state.libraryInfo) {
                this.state.libraryInfo = {
                    Id: this.state.libraryId,
                    Name: this.params.name || this.params.title || i18n.t('Library') || 'Library',
                    CollectionType: this.params.collectionType || null
                };
            }
        }
    },

    async _resolveLibraryTitle() {
        // Seerr virtual libraries resolve titles locally and must not call api.getItem()
        if (this.state.libraryId === 'seerr' || this.state.libraryInfo?.CollectionType === 'seerr') {
            return;
        }

        if (this.params.genreId) {
            try {
                // Fetch basic item and fail gracefully (MusicGenres often 404 on raw getItem)
                const genre = await api.getItem(this.params.genreId);
                if (genre && genre.Name) {
                    this.$('#library-title').textContent = genre.Name;
                    this.title = genre.Name;
                }
            } catch (e) {
                log.warn('Failed to fetch genre info, checking if name is set in URL or using default', e);
                this.$('#library-title').textContent = i18n.t('Genres'); // Fallback
            }
        } else if (this.params.studioId) {
            try {
                const studio = await api.getItem(this.params.studioId);
                if (studio) {
                    this.$('#library-title').textContent = studio.Name;
                    this.title = studio.Name;
                }
            } catch (e) {
                log.error('Failed to fetch studio info', e);
            }
        } else if (this.params.year) {
            const year = decodeURIComponent(this.params.year);
            this.$('#library-title').textContent = i18n.t('YearLabel', [year]);
            this.title = year;
        } else if (this.params.personId) {
            try {
                const person = await api.getItem(this.params.personId);
                if (person) {
                    this.$('#library-title').textContent = person.Name;
                    this.title = person.Name;
                }
            } catch (e) {
                log.error('Failed to fetch person info', e);
            }
        } else if (this.params.tagName) {
            const tagName = decodeURIComponent(this.params.tagName);
            this.$('#library-title').textContent = i18n.t('TagLabel', [tagName]);
            this.title = tagName;
        } else if (this.params.searchTerm) {
            const query = decodeURIComponent(this.params.searchTerm);
            const title = i18n.t('SearchResultsFor', [query]);
            this.$('#library-title').textContent = title;
            this.title = title;
        } else if (this.params.parentId && this.state.libraryId === 'all') {
            try {
                // Resolve parent item title (e.g. Season 1 or Album) for deep-linked virtual library views
                const parentItem = await api.getItem(this.params.parentId);
                if (parentItem && parentItem.Name) {
                    const fullTitle = parentItem.SeriesName
                        ? `${parentItem.SeriesName} - ${parentItem.Name}`
                        : parentItem.Name;
                    this.$('#library-title').textContent = fullTitle;
                    this.title = fullTitle;
                    if (this.state.libraryInfo) {
                        this.state.libraryInfo.Name = fullTitle;
                    }
                }
            } catch (e) {
                log.warn('Failed to fetch parent info for virtual library title', e);
            }
        }
    }
};
