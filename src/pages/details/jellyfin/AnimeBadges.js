import { storage } from '../../../utils/StorageService.js';
import { animeMarkerService } from '../../../utils/AnimeMarkerService.js';

function patchPills(container, existing, pills, options) {
    if (!pills.length) {
        if (typeof existing?.remove === 'function') existing.remove();
        else if (existing?.parentNode) existing.parentNode.removeChild(existing);
        return;
    }
    const html = animeMarkerService.renderPillsHtml(pills, options);
    if (existing) existing.outerHTML = html;
    else container.insertAdjacentHTML('beforeend', html);
}

export const AnimeBadges = {
    _applySeriesMarkers(markers) {
        // A fresh fetch both notifies subscribers and resolves with the same object.
        if (this._isDestroyed || !markers || markers === this._lastAppliedMarkers) return;
        this._lastAppliedMarkers = markers;
        this._seriesMarkers = markers;
        this._updateHeroAnimeBadges();
        this._updateEpisodeBadges();
    },

    /**
     * Renders anime content and audio classification badges for the details hero header.
     * Evaluates user preferences 'pref:detailsShowAnimeContentBadges' and 'pref:detailsShowAudioBadges'.
     *
     * @returns {string} HTML markup for the hero anime badges container
     */
    _renderHeroAnimeBadges() {
        // Read user toggles for details page badges
        const showContent = storage.getItem('pref:detailsShowAnimeContentBadges') === 'true';
        const showAudio = storage.getItem('pref:detailsShowAudioBadges') === 'true';

        // Return hidden container if both toggles are inactive
        if (!showContent && !showAudio) {
            return '<span id="details-hero-anime-pills" class="meta-item anime-pills-row details-hero-anime-pills" style="display: none;"></span>';
        }

        // Query applicable pills for current details item (Episode, Series, Season, or Movie)
        const pills = animeMarkerService.getItemPills(this._item, this._seriesMarkers, {
            showContentBadges: showContent,
            showAudioBadges: showAudio,
            includeCanon: true
        });

        // Generate capsule HTML markup
        const pillsHtml = pills.length > 0 ? animeMarkerService.renderPillsHtml(pills, { compact: false }) : '';

        // Maintain mounted container element for dynamic background updates
        const displayStyle = pills.length > 0 ? '' : 'style="display: none;"';
        return `<span id="details-hero-anime-pills" class="meta-item anime-pills-row details-hero-anime-pills" ${displayStyle}>${pillsHtml}</span>`;
    },

    /**
     * Updates the hero header anime badges container in the active DOM once markers finish resolving.
     */
    _updateHeroAnimeBadges() {
        const container = this.$('#details-hero-anime-pills');
        const showContent = storage.getItem('pref:detailsShowAnimeContentBadges') === 'true';
        const showAudio = storage.getItem('pref:detailsShowAudioBadges') === 'true';

        // Suppress display if user has disabled both settings
        if (!showContent && !showAudio) {
            if (container) container.style.display = 'none';
            return;
        }

        // Resolve pills with updated marker cache
        const pills = animeMarkerService.getItemPills(this._item, this._seriesMarkers, {
            showContentBadges: showContent,
            showAudioBadges: showAudio,
            includeCanon: true
        });

        // Patch live DOM element
        if (container) {
            if (pills.length > 0) {
                container.innerHTML = animeMarkerService.renderPillsHtml(pills, { compact: false });
                container.style.display = '';
            } else {
                container.textContent = '';
                container.style.display = 'none';
            }
        } else if (pills.length > 0) {
            // Fallback insertion into metadata row if container was not previously rendered
            const metaRow = this.$('.details-meta-row');
            if (metaRow) {
                const pillsHtml = animeMarkerService.renderPillsHtml(pills, { compact: false });
                metaRow.insertAdjacentHTML(
                    'beforeend',
                    `<span id="details-hero-anime-pills" class="meta-item anime-pills-row details-hero-anime-pills">${pillsHtml}</span>`
                );
            }
        }
    },

    /**
     * Updates anime marker badges (Filler, Mixed, Recap, Audio) on rendered episode rows
     * and Next Up cards in the active DOM once companion markers finish loading.
     */
    _updateEpisodeBadges() {
        if (!this._seriesMarkers) return;

        // Skip badge mounting if user settings are disabled
        const showContent = storage.getItem('pref:detailsShowAnimeContentBadges') === 'true';
        const showAudio = storage.getItem('pref:detailsShowAudioBadges') === 'true';
        if (!showContent && !showAudio) return;

        // Resolve parent series object (supporting Series, Season, and nested view modes)
        const seriesObj = this._parentSeries || (this._item?.Type === 'Series' ? this._item : null);

        const update = (ep, isNextUp) => {
            const pills = animeMarkerService.getEpisodePills(ep, this._seriesMarkers, {
                series: seriesObj || this._item,
                season: this._item?.Type === 'Season' ? this._item : null,
                showContentBadges: showContent,
                showAudioBadges: showAudio
            });
            const row = this.$(`.episode-row-card[data-episode-id="${ep.Id}"]`);
            const meta = row?.querySelector('.episode-row-meta');
            if (meta)
                patchPills(
                    meta,
                    meta.querySelector('.anime-pills-row'),
                    pills,
                    isNextUp ? { compact: true } : undefined
                );

            const card = this.$(`.media-card[data-item-id="${ep.Id}"], .media-card[data-episode-id="${ep.Id}"]`);
            if (card && (isNextUp || card !== row)) {
                patchPills(card.querySelector('.card-image') || card, card.querySelector('.card-anime-pills'), pills, {
                    compact: true,
                    className: 'card-anime-pills'
                });
            }
        };
        if (Array.isArray(this._nextUp)) this._nextUp.forEach((ep) => update(ep, true));
        if (Array.isArray(this._episodes)) this._episodes.forEach((ep) => update(ep, false));
    }
};
