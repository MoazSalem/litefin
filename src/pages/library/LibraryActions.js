import { api } from '../../api/index.js';
import { router } from '../../core/Router.js';
import { focusManager } from '../../ui/FocusManager.js';
import { state } from '../../core/StateManager.js';
import { storage } from '../../utils/StorageService.js';
import { log } from './LibraryConfig.js';

export const LibraryActions = {
    _handleGridClick(e, cardElement) {
        const card = cardElement || e.target.closest('.media-card');
        if (!card) return;

        const itemId = card.dataset.itemId;
        if (!itemId) return;

        // Special handling for Seerr items: navigate to SeerrDetailsPage
        if (card.dataset.mediaType && card.dataset.tmdbId) {
            log.info('Navigating to Seerr details:', card.dataset.mediaType, card.dataset.tmdbId);
            router.navigate(`/seerr/${card.dataset.mediaType}/${card.dataset.tmdbId}`);
            return;
        }

        // Special handling for Networks view: navigate to studio-filtered library
        if (this.state.viewType === 'Networks') {
            log.debug('Navigating to Studio:', itemId);
            // Navigate to library filtered by this studio
            router.navigate(`/library/${this.state.libraryId}/studio/${itemId}`);
            return;
        }

        // Special handling for Photos: open Slideshow
        if (card.dataset.type === 'Photo') {
            log.info('Navigating to Slideshow:', itemId);
            const parentArg = this.params.id || this.state.libraryId;
            router.navigate(
                `/slideshow/${itemId}?parentId=${parentArg}&sortBy=${this.state.sortBy}&sortOrder=${this.state.sortOrder}`
            );
            return;
        }

        // Special handling for PhotoAlbums: navigate to standard LibraryPage
        if (card.dataset.type === 'PhotoAlbum') {
            log.info('Navigating into PhotoAlbum:', itemId);
            router.navigate(`/library/${itemId}?collectionType=photos`);
            return;
        }

        // Special handling for Folders: navigate to sub-library
        if (card.dataset.type === 'Folder' || card.dataset.type === 'CollectionFolder') {
            log.info('Navigating into folder:', itemId);
            const parentColType = this.state.libraryInfo?.CollectionType || this.params.collectionType || '';
            const isGame = this.state.isGameLibrary;
            const q = new URLSearchParams();
            if (parentColType) q.set('collectionType', parentColType);
            if (isGame) q.set('isGame', 'true');
            const qStr = q.toString();
            router.navigate(`/library/${itemId}${qStr ? `?${qStr}` : ''}`);
            return;
        }

        // Special handling for Persons and Artists: navigate to the unified PersonPage
        const itemType = card.dataset.type;
        if (
            itemType === 'Person' ||
            itemType === 'MusicArtist' ||
            itemType === 'Artist' ||
            itemType === 'AlbumArtist'
        ) {
            log.debug('Navigating to PersonPage:', itemId);
            router.navigate(`/person/${itemId}`);
            return;
        }

        // Default: navigate to details page
        router.navigate(`/details/${itemId}`);
    },

    async _handleShuffle() {
        // "Open a random movie/show"
        try {
            // Determine item types based on library type
            const collectionType = this.state.libraryInfo?.CollectionType;
            let includeItemTypes = 'Movie,Episode'; // Default fallback

            if (collectionType === 'tvshows') {
                includeItemTypes = 'Series'; // "Only Shows" -> Random Series
            } else if (collectionType === 'movies') {
                includeItemTypes = 'Movie';
            } else if (collectionType === 'music') {
                const viewType = this.state.viewType;
                if (viewType === 'Artists' || viewType === 'AlbumArtists') {
                    includeItemTypes = 'MusicArtist';
                } else if (viewType === 'Albums') {
                    includeItemTypes = 'MusicAlbum';
                } else if (viewType === 'Songs') {
                    includeItemTypes = 'Audio';
                } else {
                    includeItemTypes = 'Audio,MusicAlbum';
                }
            } else if (collectionType === 'musicvideos') {
                includeItemTypes = 'MusicVideo';
            }

            const params = {
                ParentId: this.state.libraryId,
                Limit: 1,
                SortBy: 'Random',
                Recursive: true,
                IncludeItemTypes: includeItemTypes,
                ExcludeLocationTypes: 'Virtual'
            };

            // Apply active filters to shuffle (fixes shuffle "ignoring" current view/alpha filter)
            if (this.state.nameStartsWith) {
                params.NameStartsWith = this.state.nameStartsWith;
            }

            const result = await api.getItems(params);

            if (result.Items && result.Items.length > 0) {
                const item = result.Items[0];
                this._saveState('library-controls', 'btn-shuffle');
                router.navigate(`/details/${item.Id}`);
            } else {
                log.warn('No items found for shuffle');
            }
        } catch (e) {
            log.error('Failed to fetch random item', e);
        }
    },

    _updateControlsVisibility() {
        // Shuffle button is available except for Episodes view or when in a sub-view
        const btnShuffle = this.$('#btn-shuffle');
        if (btnShuffle) {
            const isEpisodes = this.state.viewType === 'Episodes';
            btnShuffle.style.display = isEpisodes || this._isSubView() ? 'none' : '';
        }

        // Quick Reset button visibility based on filters
        const btnReset = this.$('#btn-quick-reset');
        if (btnReset) {
            const hasFilters = this.state.filters && Object.keys(this.state.filters).length > 0;
            btnReset.style.display = hasFilters ? '' : 'none';
        }

        // Invalidate FocusManager cache so it re-queries the visible elements in the section
        focusManager.invalidateCache('library-controls');
    },

    _handleResetFilters() {
        log.info('Resetting all filters...');
        this.state.filters = {};
        this.state.nameStartsWith = null;
        this.state.startIndex = 0;

        // Clear active route parameters associated with filters and pagination
        delete this.params.filters;
        delete this.params.page;
        delete this.params.char;

        // Evict cached pages for this library so stale filtered snapshots are not reused
        state.clearByPrefix(`library:state:${this.state.libraryId}`);

        // ------------------------------------------------------------------
        // Persist the clean state to local storage.
        // Clearing persisted filters prevents old selections from lingering.
        // ------------------------------------------------------------------
        if (!this._isSubView()) {
            const filtersKey = `pref:library:filters:${this.state.libraryId}`;
            storage.removeItem(filtersKey);
        }

        // Update UI components that reflect these states
        this._renderAlphaPicker();
        this._updateControlsVisibility();

        // Reload items
        this._loadItems();
    }
};
