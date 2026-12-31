import { api } from '../../../../api/index.js';
import { state } from '../../../../core/StateManager.js';
import { prewarmManager } from '../../../../player/core/PrewarmManager.js';
import { logger } from '../../../../utils/Logger.js';
import { storage } from '../../../../utils/StorageService.js';
import { animeMarkerService } from '../../../../utils/AnimeMarkerService.js';

const log = logger.create('DetailsPage');

export const SeasonRows = {
    async _loadSeasons() {
        try {
            const response = await api.getSeasons(this._itemId);
            this._seasons = response.Items || [];

            if (this._seasons.length > 0) {
                this._renderSeasons();
            }
        } catch (error) {
            log.warn('Failed to load seasons', error);
            if (this.$('#seasons-section')) {
                this.$('#seasons-section').classList.add('hidden');
            }
        }
    },

    _renderSeasons() {
        this._renderVirtualRow({
            sectionId: 'seasons-section',
            listId: 'seasons-row',
            items: this._seasons,
            isLandscape: false,
            renderCard: (season) => this._renderMediaCard(season, false, 'season'),
            focusSectionName: 'details-seasons'
        });
    },

    async _loadEpisodes(seriesId, seasonId) {
        const cacheKey = `details:episodes:${seriesId}:${seasonId}`;
        const cached = state.get(cacheKey);
        if (cached) {
            this._episodes = cached;
            // Query anime markers if user has enabled details content or audio badges
            const showContent = storage.getItem('pref:detailsShowAnimeContentBadges') === 'true';
            const showAudio = storage.getItem('pref:detailsShowAudioBadges') === 'true';
            const shouldFetch = showContent || showAudio;

            if (!this._seriesMarkers && seriesId && shouldFetch) {
                animeMarkerService
                    .fetchSeriesMarkers(seriesId)
                    .then((markers) => {
                        if (markers) {
                            this._seriesMarkers = markers;
                            this._updateHeroAnimeBadges();
                            this._renderEpisodes();
                        }
                    })
                    .catch(() => {});
            }
            if (this._episodes.length > 0) {
                this._renderEpisodes();
                if (!this._nextUp || this._nextUp.length === 0) {
                    const targetEp = this._episodes.find((ep) => !ep.UserData?.Played) || this._episodes[0];
                    if (targetEp) prewarmManager.prewarm(targetEp);
                }
            }
            return;
        }

        try {
            // Check memory cache synchronously prior to async network invocation
            if (!this._seriesMarkers && seriesId) {
                this._seriesMarkers = animeMarkerService.getCachedSeriesMarkers(seriesId);
            }

            // -----------------------------------------------------------------
            // Fetch Episodes & Optional Anime Marker Metadata Concurrently
            // -----------------------------------------------------------------
            // Queries companion anime classifications only if user opted in
            // -----------------------------------------------------------------
            const showContent = storage.getItem('pref:detailsShowAnimeContentBadges') === 'true';
            const showAudio = storage.getItem('pref:detailsShowAudioBadges') === 'true';
            const shouldFetch = showContent || showAudio;

            const [response, markers] = await Promise.all([
                api.getEpisodes(seriesId, { SeasonId: seasonId }),
                seriesId && shouldFetch
                    ? animeMarkerService.fetchSeriesMarkers(seriesId).catch(() => null)
                    : Promise.resolve(null)
            ]);
            this._episodes = response.Items || [];

            // Reconcile episodes list with authoritative client state
            if (this._episodes.length > 0) {
                for (const ep of this._episodes) {
                    this._reconcileItemWithLastStopped(ep);
                }
            }

            // Store resolved markers in page instance state
            if (markers) {
                this._seriesMarkers = markers;
            } else if (!this._seriesMarkers && seriesId) {
                this._seriesMarkers = animeMarkerService.getCachedSeriesMarkers(seriesId);
            }

            state.set(cacheKey, this._episodes);

            if (this._episodes.length > 0) {
                this._renderEpisodes();
                if (!this._nextUp || this._nextUp.length === 0) {
                    const targetEp = this._episodes.find((ep) => !ep.UserData?.Played) || this._episodes[0];
                    if (targetEp) prewarmManager.prewarm(targetEp);
                }
            }
        } catch (error) {
            log.warn('Failed to load episodes', error);
            if (this.$('#episodes-section')) {
                this.$('#episodes-section').classList.add('hidden');
            }
        }
    }
};
