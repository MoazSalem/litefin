import { api } from '../../../../api/index.js';
import { state } from '../../../../core/StateManager.js';
import { logger } from '../../../../utils/Logger.js';
import { i18n } from '../../../../utils/i18n.js';
import { storage } from '../../../../utils/StorageService.js';

const log = logger.create('DetailsPage');

export const MoreFromSeason = {
    async _loadMoreFromSeason() {
        if (!this._item.SeasonId || !this._item.SeriesId) return;

        const cacheKey = `details:episodes:${this._item.SeriesId}:${this._item.SeasonId}`;
        let allItems = state.get(cacheKey);

        if (!allItems) {
            try {
                const response = await api.getEpisodes(this._item.SeriesId, {
                    SeasonId: this._item.SeasonId
                });
                allItems = response.Items || [];
                state.set(cacheKey, allItems);
            } catch (error) {
                log.warn('Failed to load more from season', error);
                return;
            }
        }

        // Reconcile season episodes with authoritative client state
        if (allItems && allItems.length > 0) {
            for (const ep of allItems) {
                this._reconcileItemWithLastStopped(ep);
            }
        }

        // -------------------------------------------------------------
        // Retrieve preference to determine if we include current episode.
        // Defaults to false.
        // -------------------------------------------------------------
        const includeCurrent = storage.getItem('pref:includeCurrentEpisodeInMoreFromSeason') === 'true';

        // Filter out current episode if preference is disabled, and slice limits to 100 for the row.
        const siblings = allItems.filter((ep) => includeCurrent || ep.Id !== this._itemId).slice(0, 100);

        if (siblings.length > 0) {
            // Find index of the current active episode in the siblings list
            const currentEpisodeIndex = siblings.findIndex((ep) => ep.Id === this._itemId);

            // Pass siblings and focused index down to renderer
            this._renderMoreFromSeason(siblings, currentEpisodeIndex !== -1 ? currentEpisodeIndex : 0);
        }
    },

    _renderMoreFromSeason(episodes, currentEpisodeIndex = 0) {
        this._renderVirtualRow({
            sectionId: 'more-from-season-section',
            listId: 'more-from-season-row',
            items: episodes,
            isLandscape: true,
            titleElText: this._item.SeasonName
                ? i18n.t('MoreFromValue', [
                      this._item.SeasonName.toLowerCase().startsWith('season ')
                          ? this._item.SeasonName.replace(/season\s+/i, i18n.t('Season') + ' ')
                          : /^\d+$/.test(this._item.SeasonName)
                            ? i18n.t('Season') + ' ' + this._item.SeasonName
                            : this._item.SeasonName
                  ])
                : null,
            // -------------------------------------------------------------
            // Pass option down to CardRenderer indicating if this is the active episode details page
            // and supplying preloaded series markers for badge generation
            // -------------------------------------------------------------
            renderCard: (ep) =>
                this._renderMediaCard(ep, true, 'episode', {
                    isCurrentEpisode: ep.Id === this._itemId,
                    seriesMarkers: this._seriesMarkers
                }),
            focusSectionName: 'more-from-season-section',
            currentIndex: currentEpisodeIndex
        });
    }
};
