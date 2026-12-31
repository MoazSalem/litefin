import { storage } from '../../../utils/StorageService.js';
import { animeMarkerService } from '../../../utils/AnimeMarkerService.js';

export const AnimeBadges = {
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
        // First synchronize hero header badges
        this._updateHeroAnimeBadges();

        if (!this._seriesMarkers) return;

        // Skip badge mounting if user settings are disabled
        const showContent = storage.getItem('pref:detailsShowAnimeContentBadges') === 'true';
        const showAudio = storage.getItem('pref:detailsShowAudioBadges') === 'true';
        if (!showContent && !showAudio) return;

        // Resolve parent series object (supporting Series, Season, and nested view modes)
        const seriesObj = this._parentSeries || (this._item?.Type === 'Series' ? this._item : null);

        // 1. Update Next Up row badges if present (supporting list view and horizontal card row)
        if (this._nextUp && Array.isArray(this._nextUp)) {
            this._nextUp.forEach((ep) => {
                const pills = animeMarkerService.getEpisodePills(ep, this._seriesMarkers, {
                    series: seriesObj || this._item,
                    season: this._item?.Type === 'Season' ? this._item : null,
                    showContentBadges: showContent,
                    showAudioBadges: showAudio
                });

                // A. Handle list layout (.episode-row-card)
                const row = this.$(`.episode-row-card[data-episode-id="${ep.Id}"]`);
                if (row) {
                    const meta = row.querySelector('.episode-row-meta');
                    if (meta) {
                        const existingPills = meta.querySelector('.anime-pills-row');
                        if (pills.length > 0) {
                            const newHtml = animeMarkerService.renderPillsHtml(pills, { compact: true });
                            if (existingPills) {
                                existingPills.outerHTML = newHtml;
                            } else {
                                meta.insertAdjacentHTML('beforeend', newHtml);
                            }
                        } else if (existingPills) {
                            if (typeof existingPills.remove === 'function') {
                                existingPills.remove();
                            } else if (existingPills.parentNode) {
                                existingPills.parentNode.removeChild(existingPills);
                            }
                        }
                    }
                }

                // B. Handle card layout (.media-card thumbnail)
                const card = this.$(`.media-card[data-item-id="${ep.Id}"], .media-card[data-episode-id="${ep.Id}"]`);
                if (card) {
                    const cardImage = card.querySelector('.card-image') || card;
                    const existingPills = card.querySelector('.card-anime-pills');
                    if (pills.length > 0) {
                        const newHtml = animeMarkerService.renderPillsHtml(pills, {
                            compact: true,
                            className: 'card-anime-pills'
                        });
                        if (existingPills) {
                            existingPills.outerHTML = newHtml;
                        } else {
                            cardImage.insertAdjacentHTML('beforeend', newHtml);
                        }
                    } else if (existingPills) {
                        if (typeof existingPills.remove === 'function') {
                            existingPills.remove();
                        } else if (existingPills.parentNode) {
                            existingPills.parentNode.removeChild(existingPills);
                        }
                    }
                }
            });
        }

        // 2. Update Season episode rows in vertical list if present
        if (this._episodes && Array.isArray(this._episodes)) {
            this._episodes.forEach((ep) => {
                const pills = animeMarkerService.getEpisodePills(ep, this._seriesMarkers, {
                    series: seriesObj || this._item,
                    season: this._item?.Type === 'Season' ? this._item : null,
                    showContentBadges: showContent,
                    showAudioBadges: showAudio
                });

                // A. Handle vertical list layout
                const row = this.$(`.episode-row-card[data-episode-id="${ep.Id}"]`);
                if (row) {
                    const meta = row.querySelector('.episode-row-meta');
                    if (meta) {
                        const existingPills = meta.querySelector('.anime-pills-row');
                        if (pills.length > 0) {
                            const newHtml = animeMarkerService.renderPillsHtml(pills);
                            if (existingPills) {
                                existingPills.outerHTML = newHtml;
                            } else {
                                meta.insertAdjacentHTML('beforeend', newHtml);
                            }
                        } else if (existingPills) {
                            if (typeof existingPills.remove === 'function') {
                                existingPills.remove();
                            } else if (existingPills.parentNode) {
                                existingPills.parentNode.removeChild(existingPills);
                            }
                        }
                    }
                }

                // B. Handle card layout if season renders horizontal cards
                const card = this.$(`.media-card[data-item-id="${ep.Id}"], .media-card[data-episode-id="${ep.Id}"]`);
                if (card && card !== row) {
                    const cardImage = card.querySelector('.card-image') || card;
                    const existingPills = card.querySelector('.card-anime-pills');
                    if (pills.length > 0) {
                        const newHtml = animeMarkerService.renderPillsHtml(pills, {
                            compact: true,
                            className: 'card-anime-pills'
                        });
                        if (existingPills) {
                            existingPills.outerHTML = newHtml;
                        } else {
                            cardImage.insertAdjacentHTML('beforeend', newHtml);
                        }
                    } else if (existingPills) {
                        if (typeof existingPills.remove === 'function') {
                            existingPills.remove();
                        } else if (existingPills.parentNode) {
                            existingPills.parentNode.removeChild(existingPills);
                        }
                    }
                }
            });
        }
    }
};
