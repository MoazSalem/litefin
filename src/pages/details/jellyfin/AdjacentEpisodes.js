import { api } from '../../../api/index.js';
import { router } from '../../../core/Router.js';
import { state } from '../../../core/StateManager.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { logger } from '../../../utils/Logger.js';
import { i18n } from '../../../utils/i18n.js';

const log = logger.create('DetailsPage');

export const AdjacentEpisodes = {
    /**
     * Fetches or retrieves cached season episodes to identify adjacent previous and next episodes.
     * Updates action bar buttons to allow instant remote navigation between episodes.
     */
    async _loadAdjacentEpisodes() {
        // Only valid for Episode items with associated Series and Season IDs
        if (!this._item || this._item.Type !== 'Episode' || !this._item.SeriesId || !this._item.SeasonId) {
            this._prevEpisode = null;
            this._nextEpisode = null;
            this._updateAdjacentEpisodeButtons();
            return;
        }

        const cacheKey = `details:episodes:${this._item.SeriesId}:${this._item.SeasonId}`;
        let allEpisodes = state.get(cacheKey);

        if (!allEpisodes) {
            try {
                // Fetch all episodes belonging to this season
                const response = await api.getEpisodes(this._item.SeriesId, {
                    SeasonId: this._item.SeasonId
                });
                allEpisodes = response?.Items || [];
                // Cache for fast subsequent lookups
                state.set(cacheKey, allEpisodes);
            } catch (err) {
                log.warn('Failed to load season episodes for navigation:', err);
                allEpisodes = [];
            }
        }

        // Find current episode index in the season list
        const currentIndex = allEpisodes.findIndex((ep) => ep.Id === this._itemId);
        if (currentIndex !== -1) {
            this._prevEpisode = currentIndex > 0 ? allEpisodes[currentIndex - 1] : null;
            this._nextEpisode = currentIndex < allEpisodes.length - 1 ? allEpisodes[currentIndex + 1] : null;
        } else {
            this._prevEpisode = null;
            this._nextEpisode = null;
        }

        // Update button DOM states and tooltips
        this._updateAdjacentEpisodeButtons();
    },

    /**
     * Synchronizes the visibility, focusability, and tooltip descriptions
     * of previous and next episode buttons in the details action bar.
     */
    _updateAdjacentEpisodeButtons() {
        const prevBtn = this.$('.prev-episode-btn');
        const nextBtn = this.$('.next-episode-btn');

        if (prevBtn) {
            if (this._prevEpisode) {
                // Reveal previous episode button
                prevBtn.classList.remove('hidden');
                prevBtn.setAttribute('tabindex', '0');

                // Build rich tooltip label
                const seasonNum = (this._prevEpisode.ParentIndexNumber || 0).toString().padStart(2, '0');
                const epNum = (this._prevEpisode.IndexNumber || 0).toString().padStart(2, '0');
                const epLabel =
                    this._prevEpisode.IndexNumber !== undefined ? `S${seasonNum}E${epNum}` : this._prevEpisode.Name;
                const tooltipText = `${i18n.t('PreviousEpisode') || 'Previous Episode'}: ${epLabel}`;
                prevBtn.setAttribute('data-tooltip', tooltipText);
                prevBtn.setAttribute('aria-label', tooltipText);
            } else {
                // Hide and disable focus
                prevBtn.classList.add('hidden');
                prevBtn.setAttribute('tabindex', '-1');
            }
        }

        if (nextBtn) {
            if (this._nextEpisode) {
                // Reveal next episode button
                nextBtn.classList.remove('hidden');
                nextBtn.setAttribute('tabindex', '0');

                // Build rich tooltip label
                const seasonNum = (this._nextEpisode.ParentIndexNumber || 0).toString().padStart(2, '0');
                const epNum = (this._nextEpisode.IndexNumber || 0).toString().padStart(2, '0');
                const epLabel =
                    this._nextEpisode.IndexNumber !== undefined ? `S${seasonNum}E${epNum}` : this._nextEpisode.Name;
                const tooltipText = `${i18n.t('NextEpisode') || 'Next Episode'}: ${epLabel}`;
                nextBtn.setAttribute('data-tooltip', tooltipText);
                nextBtn.setAttribute('aria-label', tooltipText);
            } else {
                // Hide and disable focus
                nextBtn.classList.add('hidden');
                nextBtn.setAttribute('tabindex', '-1');
            }
        }

        // Invalidate spatial navigation cache so focus immediately recognizes available buttons
        focusManager.invalidateCache('details-actions');
        // Re-evaluate mobile portrait 2-row balancing with adjacent episode navigation
        this._balanceMobileActionRows();
    },

    /**
     * Navigates directly to an adjacent episode details page.
     *
     * @param {Object|null} targetEpisode - The destination episode object
     */
    _navigateToAdjacentEpisode(targetEpisode) {
        if (!targetEpisode?.Id) return;
        log.info(`Navigating to adjacent episode: ${targetEpisode.Id} (${targetEpisode.Name})`);
        router.navigate(`/details/${targetEpisode.Id}`);
    }
};
