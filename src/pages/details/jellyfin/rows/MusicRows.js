import { api } from '../../../../api/index.js';
import { router } from '../../../../core/Router.js';
import { state } from '../../../../core/StateManager.js';
import MediaGrid from '../../../../components/MediaGrid.js';
import { logger } from '../../../../utils/Logger.js';
import { i18n } from '../../../../utils/i18n.js';
import { storage } from '../../../../utils/StorageService.js';

const log = logger.create('DetailsPage');

export const MusicRows = {
    async _loadArtists() {
        if (!['Audio', 'MusicAlbum', 'MusicArtist'].includes(this._item.Type)) return;

        // Combine ArtistItems and Featured Artists from People
        const artists = [];
        const seenIds = new Set();

        // 1. Add Main Artists from ArtistItems (these have IDs and Name)
        if (this._item.ArtistItems) {
            for (const artist of this._item.ArtistItems) {
                if (artist.Id && !seenIds.has(artist.Id)) {
                    artists.push({
                        ...artist,
                        Type: 'MusicArtist'
                    });
                    seenIds.add(artist.Id);
                }
            }
        }

        // 2. Add Featured Artists from People
        if (this._item.People) {
            const featured = this._item.People.filter((p) => p.Role === 'Featured Artist' || p.Type === 'GuestArtist');
            for (const p of featured) {
                if (p.Id && !seenIds.has(p.Id)) {
                    artists.push({
                        ...p,
                        Type: 'MusicArtist'
                    });
                    seenIds.add(p.Id);
                }
            }
        }

        if (artists.length > 0) {
            this._renderArtists(artists);
        }
    },

    async _loadAlbumSongs() {
        if (this._item.Type !== 'MusicAlbum') return;

        try {
            // In Jellyfin, music album tracks are indexed by their AlbumId.
            // We first query via AlbumIds which succeeds regardless of folder layout.
            let response = await api.getItems({
                AlbumIds: this._itemId,
                IncludeItemTypes: 'Audio',
                Recursive: true,
                Fields: 'UserData,RunTimeTicks',
                SortBy: 'ParentIndexNumber,IndexNumber,SortName'
            });

            // If virtual album query yields no results, fallback to folder hierarchy (ParentId)
            if (!response?.Items?.length) {
                response = await api.getItems({
                    ParentId: this._itemId,
                    IncludeItemTypes: 'Audio',
                    Recursive: true,
                    Fields: 'UserData,RunTimeTicks',
                    SortBy: 'ParentIndexNumber,IndexNumber,SortName'
                });
            }

            const songs = response?.Items || [];
            if (songs.length > 0) {
                this._renderAlbumSongs(songs);
            }
        } catch (error) {
            log.warn('Failed to load album songs', error);
        }
    },

    /**
     * Fetch all items inside a Jellyfin Playlist using the dedicated endpoint.
     * Unlike generic getItems(), /Playlists/{id}/Items respects the user's
     * defined ordering and returns PlaylistItemId per entry for SyncPlay.
     */
    async _loadPlaylistItems() {
        try {
            const response = await api.getPlaylistItems(this._itemId);
            this._playlistItems = response?.Items || [];

            if (this._playlistItems.length > 0) {
                this._renderPlaylistItems();
            }
        } catch (error) {
            log.warn('Failed to load playlist items', error);
        }
    },

    /**
     * Render playlist items using a landscape MediaGrid.
     *
     * Playlists can contain mixed media (movies, episodes, music videos,
     * audio) so we use 'thumb' landscape cards — they work uniformly
     * regardless of what content type each item is, mirroring how
     * jellyfin-web renders playlists as a vertical thumb list.
     *
     * The section title is updated with the item count so users know
     * how long the playlist is at a glance.
     */
    _renderPlaylistItems() {
        const container = this.$('#playlist-items-list');
        const section = this.$('#playlist-items-section');
        if (!section || !container || !this._playlistItems?.length) return;

        // Reveal the section
        section.classList.remove('hidden');

        // Update the section header with item count so the user can see
        // how many entries are in the playlist without scrolling
        const titleEl = this.$('#playlist-items-title');
        if (titleEl) {
            const count = this._playlistItems.length;
            titleEl.textContent =
                count === 1
                    ? i18n.t('ItemCountSingle') || '1 Item'
                    : i18n.t('ItemCountValue', [count]) || `${count} Items`;
        }

        // Build the landscape grid — each card navigates to its own details page
        this._playlistGrid = new MediaGrid({
            id: 'playlist-items-grid',
            items: this._playlistItems,
            type: 'thumb', // Landscape thumb aspect ratio
            contextType: 'library',
            limit: 1000,
            isLandscape: true, // Landscape layout for mixed content
            onClick: (card) => {
                // Save focus context so Back navigation returns to the same card
                const stateKey = `details:lastFocusedItem:${this._itemId}`;
                if (card.dataset.itemId) {
                    if (storage.getItem('pref:disableFocusRestore') !== 'true') {
                        state.set(stateKey, {
                            itemId: card.dataset.itemId,
                            sectionId: 'details-playlist-items'
                        });
                    }
                    router.navigate(`/details/${card.dataset.itemId}`);
                }
            }
        });

        container.innerHTML = this._playlistGrid.render();
        this._playlistGrid.onMounted();

        // Register focus section using the same grid pattern as the Season episode grid
        const upwardLink = this._getPreviousVisibleSection('details-playlist-items')?.targetName || 'details-actions';
        const nextSection = this._getNextVisibleSection('details-playlist-items');
        const leaveDownTarget = nextSection ? nextSection.targetName : null;

        this.registerFocusSection('details-playlist-items', container, {
            orientation: 'grid',
            leaveUp: upwardLink,
            leaveDown: leaveDownTarget,
            leaveLeft: 'sidebar',
            onEnter: () => {
                // First entry only: land on the very first card.
                // After that, FocusManager uses spatial memory.
                if (!this._hasEnteredPlaylistGrid) {
                    this._hasEnteredPlaylistGrid = true;
                    return container.querySelector('.media-card');
                }
                return null;
            }
        });

        this._updateLeaveDown(upwardLink, 'details-playlist-items');
    },

    _renderAlbumSongs(songs) {
        const container = this.$('#songs-list');
        const section = this.$('#songs-section');
        if (!section || !container) return;

        section.classList.remove('hidden');

        this._songsGrid = new MediaGrid({
            id: 'album-songs-grid',
            items: songs,
            type: 'square', // Square posters as requested
            contextType: 'library',
            limit: 60,
            moreUrl: `/library/all?parentId=${this._itemId}&includeItemTypes=Audio`,
            isLandscape: false, // Not landscape
            onClick: (card) => {
                const stateKey = `details:lastFocusedItem:${this._itemId}`;
                if (card.dataset.itemId) {
                    if (storage.getItem('pref:disableFocusRestore') !== 'true') {
                        state.set(stateKey, {
                            itemId: card.dataset.itemId,
                            sectionId: 'details-songs'
                        });
                    }
                    // Start playback directly for songs?
                    // Or navigate to song details?
                    // Jellyfin usually plays. Litefin usually navigates.
                    router.navigate(`/details/${card.dataset.itemId}`);
                }
            }
        });

        container.innerHTML = this._songsGrid.render();
        this._songsGrid.onMounted();

        // Register focus section
        const upwardLink = this._getPreviousVisibleSection('details-songs')?.targetName || 'details-actions';
        const nextSection = this._getNextVisibleSection('details-songs');
        const leaveDownTarget = nextSection ? nextSection.targetName : null;

        this.registerFocusSection('details-songs', container, {
            orientation: 'grid',
            leaveUp: upwardLink,
            leaveDown: leaveDownTarget,
            leaveLeft: 'sidebar'
        });

        this._updateLeaveDown(upwardLink, 'details-songs');
    },

    _renderArtists(artists) {
        if (!artists || artists.length === 0) return;

        const isMusic = this._item.Type === 'MusicAlbum' || this._item.Type === 'Audio';

        this._renderVirtualRow({
            sectionId: 'artists-section',
            listId: 'artists-row',
            items: artists,
            isLandscape: false,
            renderCard: (artist) => {
                return this._renderMediaCard(artist, false, isMusic ? 'square' : 'person');
            },
            focusSectionName: 'artists-section',
            cardType: isMusic ? 'square' : 'person',
            onClick: (card) => {
                if (card.dataset.itemId) router.navigate(`/person/${card.dataset.itemId}`);
            }
        });
    }
};
