import { api } from '../../../api/index.js';
import { state } from '../../../core/StateManager.js';
import { seerr } from '../../../api/seerrClient.js';
import { renderWatchProviders, watchProviderRegion, watchProviderTarget } from '../../../utils/WatchProviders.js';
import { logger } from '../../../utils/Logger.js';
import { i18n } from '../../../utils/i18n.js';
import { storage } from '../../../utils/StorageService.js';
import { themeSongPlayer } from '../../../utils/ThemeSongPlayer.js';
import { animeMarkerService } from '../../../utils/AnimeMarkerService.js';

const log = logger.create('DetailsPage');

export const SecondaryContent = {
    async _loadSecondaryContent() {
        // Resolve target series identifier for anime content markers and audio classifications
        const seriesId = this._item.Type === 'Series' ? this._itemId : this._item.SeriesId || this._item.ParentId;

        // ---------------------------------------------------------------------
        // Anime Markers & Content Badges Query (Opt-In Feature)
        // ---------------------------------------------------------------------
        // Check details page user settings prior to fetching companion metadata
        // ---------------------------------------------------------------------
        const showDetailsContent = storage.getItem('pref:detailsShowAnimeContentBadges') === 'true';
        const showDetailsAudio = storage.getItem('pref:detailsShowAudioBadges') === 'true';

        if (seriesId && (showDetailsContent || showDetailsAudio)) {
            // First check memory cache synchronously so initial renders have markers immediately
            this._seriesMarkers = animeMarkerService.getCachedSeriesMarkers(seriesId);

            // Fetch series markers in background and update DOM when resolved
            animeMarkerService
                .fetchSeriesMarkers(seriesId)
                .then((markers) => this._applySeriesMarkers(markers))
                .catch(() => {});
        }

        // Load additional data based on type
        if (this._item.Type === 'Series') {
            /*
             * Visual hierarchy for TV series: Next Up episode is prioritized
             * and positioned directly above the Seasons row.
             */
            await this._loadNextUp();
            if (this._isDestroyed) return;
            await this._loadSeasons();
        } else if (this._item.Type === 'Season') {
            /*
             * Resolve parent series identifier for metadata queries.
             * Jellyfin seasons provide SeriesId directly, or ParentId as fallback.
             */
            const seriesId = this._item.SeriesId || this._item.ParentId;
            this._parentSeries = state.get(`details:series:${seriesId}`);

            /*
             * Present Next Up on Season view if the upcoming episode falls within this season.
             * Visually positioned right above the episode list to streamline resumption.
             */
            await this._loadNextUp();
            if (this._isDestroyed) return;
            await this._loadEpisodes(seriesId, this._itemId);
        } else if (this._item.Type === 'Episode') {
            this._parentSeries = state.get(`details:series:${this._item.SeriesId}`);
            // More from Season is above Guest Stars visually
            await this._loadMoreFromSeason();
            if (this._isDestroyed) return;
            const hideCast = storage.getItem('pref:hideCastSection') === 'true';
            if (!hideCast) {
                await this._loadGuestStars();
            } else {
                const guestStarsSection = this.$('#guest-stars-section');
                if (guestStarsSection) guestStarsSection.classList.add('hidden');
            }
        } else if (this._item.Type === 'BoxSet') {
            await this._loadCollectionItems();
        } else if (this._item.Type === 'MusicAlbum') {
            await this._loadAlbumSongs();
        } else if (this._item.Type === 'Playlist') {
            // Playlist: load the server-ordered item list using the dedicated endpoint
            await this._loadPlaylistItems();
        }

        if (this._isDestroyed) return;
        // Render people if available
        this._people = this._item.People || [];
        const hideCast = storage.getItem('pref:hideCastSection') === 'true';
        if (this._people.length > 0 && !hideCast) {
            this._renderPeople();
        } else if (hideCast) {
            const peopleSection = this.$('#people-section');
            if (peopleSection) peopleSection.classList.add('hidden');
        }

        // Additional Parts for multi-part video items (e.g. multi-part movies)
        if (['Movie', 'Video'].includes(this._item?.Type) || this._item?.PartCount > 1) {
            await this._loadAdditionalParts();
            if (this._isDestroyed) return;
        }

        // Special Features
        if (['Movie', 'Series', 'Season', 'Episode', 'Trailer', 'MusicVideo'].includes(this._item.Type)) {
            await this._loadSpecialFeatures();
            if (this._isDestroyed) return;
        }

        // Load Artists (Music/Albums)
        await this._loadArtists();
    },

    async _loadWatchProviders() {
        const container = this.$('#watch-providers-container');
        if (!container) return;

        const requestId = (this._watchProvidersRequestId || 0) + 1;
        this._watchProvidersRequestId = requestId;
        container.classList.add('hidden');
        container.innerHTML = '';
        if (storage.getItem('pref:showWatchProviders') !== 'true') return;
        const target = watchProviderTarget(this._item);
        if (!target) return;
        const isCurrent = () =>
            !this._isDestroyed &&
            this._watchProvidersRequestId === requestId &&
            storage.getItem('pref:showWatchProviders') === 'true';
        try {
            if (!(await seerr.isAvailable()) || !isCurrent()) return;
            const details = await seerr.details(target.mediaType, target.tmdbId);
            if (!isCurrent()) return;
            container.innerHTML = renderWatchProviders(
                details.WatchProviders,
                watchProviderRegion(storage.getItem('pref:watchProviderRegion')),
                (key) => i18n.t(key),
                i18n.currentLang
            );
            container.classList.remove('hidden');
        } catch (err) {
            // Availability is optional; playback and Jellyfin metadata remain usable.
            log.warn('Unable to load streaming availability', err);
        }
    },

    /**
     * ========================================================================
     * Background Theme Song Loader and Player
     * ========================================================================
     * Dynamically queries the theme media associated with the active item on the server.
     * Works for any media type (Movies, Series, Seasons, Episodes, Collections, etc.).
     * If a theme song is available, compiles the authenticated stream source URL and initiates
     * background score playback via ThemeSongPlayer.
     */
    async _playThemeSong() {
        // Assert that the item details are fully loaded into memory before querying API
        if (!this._item) {
            return;
        }

        try {
            log.info('Fetching theme media details for item ID', this._itemId);
            // Fetch list of theme media options from Jellyfin
            const themeMedia = await api.getThemeMedia(this._itemId);

            // ----------------------------------------------------------------
            // Safety Guard: Avoid async race conditions.
            // If the user navigated away from the details page before the
            // network fetch returned, playing the audio now would create a
            // "ghost" track playing forever. Abort immediately.
            // ----------------------------------------------------------------
            if (this._isDestroyed) {
                log.warn('Theme media API request resolved after page destroy; aborting playback');
                return;
            }

            // Check if any theme songs were successfully retrieved
            if (themeMedia && themeMedia.ThemeSongsResult?.Items?.length > 0) {
                const song = themeMedia.ThemeSongsResult.Items[0];

                // Compile authenticated direct stream URL
                const streamUrl = api.getAudioStreamUrl(song.Id);

                // Leverage the show owner ID to sustain music across dynamic parent navigations
                const ownerId = themeMedia.ThemeSongsResult.OwnerId;

                log.debug('Initiating background theme playback:', song.Name);
                // Dispatch play command to the global background manager
                themeSongPlayer.play(streamUrl, ownerId);
            }
        } catch (error) {
            log.error('Failed to query or play theme media score:', error);
        }
    }
};
