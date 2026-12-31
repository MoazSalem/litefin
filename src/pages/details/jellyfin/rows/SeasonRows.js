import { api } from '../../../../api/index.js';
import { state } from '../../../../core/StateManager.js';
import { prewarmManager } from '../../../../player/core/PrewarmManager.js';
import { logger } from '../../../../utils/Logger.js';
import { storage } from '../../../../utils/StorageService.js';
import { animeMarkerService } from '../../../../utils/AnimeMarkerService.js';

const log = logger.create('DetailsPage');

function renderSeasonEpisodes(page) {
    if (page._isDestroyed || !page._episodes.length) return;
    page._renderEpisodes();
    if (!page._nextUp?.length) {
        const target = page._episodes.find((ep) => !ep.UserData?.Played) || page._episodes[0];
        if (target) prewarmManager.prewarm(target);
    }
}

export const SeasonRows = {
    async _loadSeasons() {
        try {
            const response = await api.getSeasons(this._itemId);
            if (this._isDestroyed) return;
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
        const showContent = storage.getItem('pref:detailsShowAnimeContentBadges') === 'true';
        const showAudio = storage.getItem('pref:detailsShowAudioBadges') === 'true';
        const shouldFetch = showContent || showAudio;
        if (cached) {
            this._episodes = cached;

            if (!this._seriesMarkers && seriesId && shouldFetch) {
                animeMarkerService
                    .fetchSeriesMarkers(seriesId)
                    .then((markers) => {
                        if (markers && !this._isDestroyed) {
                            this._applySeriesMarkers(markers);
                            this._renderEpisodes();
                        }
                    })
                    .catch(() => {});
            }
            renderSeasonEpisodes(this);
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

            const [response, markers] = await Promise.all([
                api.getEpisodes(seriesId, { SeasonId: seasonId }),
                seriesId && shouldFetch
                    ? animeMarkerService.fetchSeriesMarkers(seriesId).catch(() => null)
                    : Promise.resolve(null)
            ]);
            if (this._isDestroyed) return;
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

            renderSeasonEpisodes(this);
        } catch (error) {
            log.warn('Failed to load episodes', error);
            if (this.$('#episodes-section')) {
                this.$('#episodes-section').classList.add('hidden');
            }
        }
    }
};
