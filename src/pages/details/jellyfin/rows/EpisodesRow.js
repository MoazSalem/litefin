import { api } from '../../../../api/index.js';
import { router } from '../../../../core/Router.js';
import { state } from '../../../../core/StateManager.js';
import { imageService } from '../../../../utils/ImageService.js';
import MediaGrid from '../../../../components/MediaGrid.js';
import { lazyLoader } from '../../../../utils/LazyLoader.js';
import { i18n } from '../../../../utils/i18n.js';
import { timeManager } from '../../../../utils/TimeManager.js';
import CardRenderer from '../../../../utils/CardRenderer.js';
import { shouldShowScore } from '../../../../utils/visibility.js';
import { storage } from '../../../../utils/StorageService.js';
import { detailsIcons } from '../../../../utils/Icons.js';
import { animeMarkerService } from '../../../../utils/AnimeMarkerService.js';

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
                    const progress =
                        ep.UserData?.PlaybackPositionTicks && ep.RunTimeTicks
                            ? (ep.UserData.PlaybackPositionTicks / ep.RunTimeTicks) * 100
                            : 0;
                    const progressHtml =
                        progress > 0
                            ? `<div style="position: absolute; bottom: 0; left: 0; width: 100%; height: 6px; background-color: rgba(0,0,0,0.7); z-index: 100;"><div style="width: ${progress}%; height: 100%; background-color: var(--jf-accent);"></div></div>`
                            : '';

                    const playedBadgeHtml = CardRenderer.getPlayedBadgeHtml(ep);
                    const qualityBadgeHtml = CardRenderer.getQualityBadgeHtml(ep);

                    const imgUrl = api.getImageUrl(ep.Id, 'Primary', {
                        maxWidth: imageService.getParams('thumb').maxWidth,
                        quality: imageService.getParams('thumb').quality
                    });
                    const episodeTitle = i18n.ensureBiDi(ep.Name);

                    const showRating = Boolean(ep.CommunityRating && shouldShowScore(ep));
                    let runtimeText = '';
                    if (ep.RunTimeTicks) {
                        const mins = Math.round(ep.RunTimeTicks / 600000000);
                        runtimeText = `${mins}m`;
                    }
                    let endsAtText = '';
                    if (ep.RunTimeTicks) {
                        const endTime = new Date(timeManager.now().getTime() + ep.RunTimeTicks / 10000);
                        const timeString = i18n.formatLocalTime(endTime);
                        endsAtText = i18n.t('EndsAtValue', [timeString]);
                    }

                    // ---------------------------------------------------------
                    // Extract Content Markers (Filler, Mixed, Recap) & Audio Track Pills
                    // ---------------------------------------------------------
                    // Evaluated according to details page content and audio settings
                    // ---------------------------------------------------------
                    const showContent = storage.getItem('pref:detailsShowAnimeContentBadges') === 'true';
                    const showAudio = storage.getItem('pref:detailsShowAudioBadges') === 'true';
                    const animePills =
                        showContent || showAudio
                            ? animeMarkerService.getEpisodePills(ep, this._seriesMarkers, {
                                  series: this._item,
                                  showContentBadges: showContent,
                                  showAudioBadges: showAudio
                              })
                            : [];
                    const animePillsHtml = animePills.length > 0 ? animeMarkerService.renderPillsHtml(animePills) : '';

                    const targetSeriesId =
                        ep.SeriesId ||
                        this._item?.SeriesId ||
                        (this._item?.Type === 'Series' ? this._item.Id : this._item?.Id);
                    const seriesIdAttr = targetSeriesId ? animeMarkerService.normalizeId(targetSeriesId) : '';

                    html += `
                        <div class="episode-row">
                            <button class="episode-row-card media-card" data-episode-id="${ep.Id}" data-item-id="${ep.Id}" data-series-id="${seriesIdAttr}" tabindex="0">
                                <div class="episode-row-thumb">
                                    <img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" data-src="${imgUrl}" alt="" class="lazy">
                                    ${playedBadgeHtml}
                                    ${qualityBadgeHtml}
                                    ${progressHtml}
                                </div>
                                <div class="episode-row-info">
                                    <div class="episode-row-title">${ep.IndexNumber || 0}. ${episodeTitle}</div>
                                    <div class="episode-row-meta">
                                        ${showRating ? `<span class="episode-row-rating">${detailsIcons.ratingStar}${ep.CommunityRating.toFixed(1)}</span>` : ''}
                                        ${runtimeText ? `<span>${runtimeText}</span>` : ''}
                                        ${endsAtText ? `<span>${endsAtText}</span>` : ''}
                                        ${animePillsHtml}
                                    </div>
                                    <p class="episode-row-overview">${ep.Overview || ''}</p>
                                </div>
                            </button>
                        </div>
                    `;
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
                        const stateKey = `details:lastFocusedItem:${this._itemId}`;
                        if (card.dataset.itemId) {
                            if (storage.getItem('pref:disableFocusRestore') !== 'true') {
                                state.set(stateKey, {
                                    itemId: card.dataset.itemId,
                                    sectionId: 'details-episodes'
                                });
                            }
                            router.navigate(`/details/${card.dataset.itemId}`);
                        }
                    }
                };

                lazyLoader.observe(container);

                // Register vertical list navigation constraints
                const upwardLink = this._getPreviousVisibleSection('details-episodes')?.targetName || 'details-actions';
                const nextSection = this._getNextVisibleSection('details-episodes');
                const leaveDownTarget = nextSection ? nextSection.targetName : null;

                this.registerFocusSection('details-episodes', container, {
                    orientation: 'vertical',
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
                        const stateKey = `details:lastFocusedItem:${this._itemId}`;
                        if (card.dataset.itemId) {
                            if (storage.getItem('pref:disableFocusRestore') !== 'true') {
                                state.set(stateKey, {
                                    itemId: card.dataset.itemId,
                                    sectionId: 'details-episodes'
                                });
                            }
                            router.navigate(`/details/${card.dataset.itemId}`);
                        }
                    }
                });

                container.innerHTML = this._episodeGrid.render();
                this._episodeGrid.onMounted(); // Wire up generic grid router links

                // Register focus section for grid
                const upwardLink = this._getPreviousVisibleSection('details-episodes')?.targetName || 'details-actions';
                const nextSection = this._getNextVisibleSection('details-episodes');
                const leaveDownTarget = nextSection ? nextSection.targetName : null;

                this.registerFocusSection('details-episodes', container, {
                    orientation: 'grid',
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
            }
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
                                ${progress > 0 ? `<div style="position: absolute; bottom: 0; left: 0; width: 100%; height: 6px; background-color: rgba(0,0,0,0.7); z-index: 100;"><div style="width: ${progress}%; height: 100%; background-color: var(--jf-accent);"></div></div>` : ''}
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
