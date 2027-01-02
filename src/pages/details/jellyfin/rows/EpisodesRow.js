import { renderEpisodeListItem } from './EpisodeListItem.js';
import { rememberCard } from '../../shared/CardFocus.js';
import { api } from '../../../../api/index.js';
import { router } from '../../../../core/Router.js';
import { imageService } from '../../../../utils/ImageService.js';
import MediaGrid from '../../../../components/MediaGrid.js';
import { lazyLoader } from '../../../../utils/LazyLoader.js';
import { i18n } from '../../../../utils/i18n.js';
import { storage } from '../../../../utils/StorageService.js';

export const EpisodesRow = {
    _renderEpisodes() {
        const container = this.$('#episodes-list');
        const section = this.$('#episodes-section');

        section.classList.remove('hidden');

        if (this._item.Type === 'Season') {
            // Remove 'media-row' to prevent ScrollController from aggressively top-snapping this entire deep layout
            section.classList.remove('media-row');

            const episodeLayout = storage.getItem('pref:episodeLayout') || 'list';

            if (episodeLayout === 'list') {
                container.classList.add('vertical-list');

                // ====================================================================
                // Premium List with Details Layout
                // ====================================================================
                // Render episode cards in a clean, vertical scrollable column:
                // - Thumbnail on the left with a subtle rounded cover design and progress indicators.
                // - High-contrast text stack on the right: SxxExx index code, clear title,
                //   ratings & duration metadata row, and overview line clamping.
                // ====================================================================
                const limit = 30;
                const episodesToShow = this._episodes.slice(0, limit);
                const hasMore = this._episodes.length > limit;

                let html = '<div class="episode-list-container">';
                episodesToShow.forEach((ep) => {
                    html += renderEpisodeListItem(this, ep, false);
                });

                if (hasMore) {
                    const moreUrl = `/library/all?parentId=${this._itemId}&includeItemTypes=Episode&viewModeIndex=2`;
                    html += `
                        <div class="episode-row">
                            <button class="episode-row-card media-card see-more-card" data-more-url="${moreUrl}" tabindex="0" style="justify-content: center; align-items: center; background: rgba(0, 0, 0, 0.5); border: 2px dashed rgba(255, 255, 255, 0.15);">
                                <span style="font-size: 1.4rem; font-weight: 600; color: var(--jf-text-secondary);">${i18n.t('ShowMore') || 'See More'}</span>
                            </button>
                        </div>
                    `;
                }

                html += '</div>';
                container.innerHTML = html;

                // Wire up click event delegation for navigating to details
                container.onclick = (e) => {
                    const card = e.target.closest('.media-card');
                    if (card) {
                        if (card.classList.contains('see-more-card')) {
                            router.navigate(card.dataset.moreUrl);
                            return;
                        }
                        if (card.dataset.itemId) {
                            rememberCard(this, card.dataset.itemId, 'details-episodes');
                            router.navigate(`/details/${card.dataset.itemId}`);
                        }
                    }
                };

                lazyLoader.observe(container);
            } else {
                container.classList.remove('vertical-list');
                // Use MediaGrid for a clean, generic 2D landscape episode layout
                this._episodeGrid = new MediaGrid({
                    id: 'season-episodes-grid',
                    items: this._episodes,
                    type: 'episode',
                    // Pass 'season-grid' context so CardRenderer renders episode titles as primary
                    contextType: 'season-grid',
                    limit: 60,
                    moreUrl: `/library/all?parentId=${this._itemId}&includeItemTypes=Episode&viewModeIndex=2`,
                    isLandscape: true,
                    seriesMarkers: this._seriesMarkers,
                    onClick: (card) => {
                        if (card.dataset.itemId) {
                            rememberCard(this, card.dataset.itemId, 'details-episodes');
                            router.navigate(`/details/${card.dataset.itemId}`);
                        }
                    }
                });

                container.innerHTML = this._episodeGrid.render();
                this._episodeGrid.onMounted(); // Wire up generic grid router links
            }

            const upwardLink = this._getPreviousVisibleSection('details-episodes')?.targetName || 'details-actions';
            const nextSection = this._getNextVisibleSection('details-episodes');
            const leaveDownTarget = nextSection ? nextSection.targetName : null;

            this.registerFocusSection('details-episodes', container, {
                orientation: episodeLayout === 'list' ? 'vertical' : 'grid',
                leaveUp: upwardLink,
                leaveDown: leaveDownTarget,
                leaveLeft: 'sidebar',
                onEnter: (fromElement, options) => {
                    if (!this._hasEnteredEpisodesGrid) {
                        this._hasEnteredEpisodesGrid = true;
                        return container.querySelector('.media-card');
                    }
                    return null;
                }
            });

            this._updateLeaveDown(upwardLink, 'details-episodes');
        } else {
            // Horizontal episode cards (for Series NextUp, etc.) require 'media-row' for correct horizontal snap scrolling
            section.classList.add('media-row');
            this._renderVirtualRow({
                sectionId: 'episodes-section',
                listId: 'episodes-list',
                items: this._episodes,
                isLandscape: true,
                focusSectionName: 'details-episodes',
                renderCard: (ep) => {
                    const progress =
                        ep.UserData?.PlaybackPositionTicks && ep.RunTimeTicks
                            ? (ep.UserData.PlaybackPositionTicks / ep.RunTimeTicks) * 100
                            : 0;
                    return `
                        <button class="episode-card media-card" data-episode-id="${ep.Id}" data-item-id="${ep.Id}" tabindex="0">
                            <div class="episode-thumb">
                                <img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" data-src="${api.getImageUrl(ep.Id, 'Primary', { maxWidth: imageService.getParams('thumb').maxWidth, quality: imageService.getParams('thumb').quality })}" alt="" class="lazy">
                                ${progress > 0 ? `<div class="episode-progress" style="position: absolute; bottom: 0; left: 0; width: 100%; height: 6px; background-color: rgba(0,0,0,0.7); z-index: 100;"><div style="width: ${progress}%; height: 100%; background-color: var(--jf-accent);"></div></div>` : ''}
                            </div>
                            <div class="episode-info">
                                <span class="episode-number">${i18n.ensureBiDi(`S${(ep.ParentIndexNumber || 0).toString().padStart(2, '0')}E${(ep.IndexNumber || 0).toString().padStart(2, '0')}`)}</span>
                                <span class="episode-title">${i18n.ensureBiDi(ep.Name)}</span>
                                <p class="episode-overview">${ep.Overview?.substring(0, 100) || ''}...</p>
                            </div>
                        </button>
                    `;
                }
            });
        }
    }
};
