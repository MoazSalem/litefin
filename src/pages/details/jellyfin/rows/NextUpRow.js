import { api } from '../../../../api/index.js';
import { router } from '../../../../core/Router.js';
import { state } from '../../../../core/StateManager.js';
import { imageService } from '../../../../utils/ImageService.js';
import { lazyLoader } from '../../../../utils/LazyLoader.js';
import { prewarmManager } from '../../../../player/core/PrewarmManager.js';
import { logger } from '../../../../utils/Logger.js';
import { i18n } from '../../../../utils/i18n.js';
import { timeManager } from '../../../../utils/TimeManager.js';
import CardRenderer from '../../../../utils/CardRenderer.js';
import { shouldShowScore } from '../../../../utils/visibility.js';
import { storage } from '../../../../utils/StorageService.js';
import { detailsIcons } from '../../../../utils/Icons.js';
import { animeMarkerService } from '../../../../utils/AnimeMarkerService.js';

const log = logger.create('DetailsPage');

export const NextUpRow = {
    async _loadNextUp() {
        // =====================================================================
        // Performance & Visibility Control Check
        // =====================================================================
        // Check if the user has enabled the "Hide Next Up" setting.
        // By handling this check first, we short-circuit fetching Next Up items,
        // avoiding unnecessary network calls and conserving VRAM on TV hardware.
        // =====================================================================
        const hideNextUp = storage.getItem('pref:hideNextUpSection') === 'true';
        if (hideNextUp) {
            const nextUpSection = this.$('#next-up-section');
            if (nextUpSection) {
                nextUpSection.classList.add('hidden');
            }
            return;
        }

        try {
            // =====================================================================
            // Series Context Resolution
            // =====================================================================
            // Determine series identifier based on whether the active details page
            // represents a top-level Series or an individual Season.
            let seriesId = this._itemId;
            if (this._item?.Type === 'Season') {
                seriesId = this._item.SeriesId || this._item.ParentId;
                if (!seriesId) {
                    const parentSeries = await this._getParentSeriesItem();
                    seriesId = parentSeries?.Id;
                }
            }

            // Abort gracefully if series context could not be resolved
            if (!seriesId) {
                const nextUpSection = this.$('#next-up-section');
                if (nextUpSection) {
                    nextUpSection.classList.add('hidden');
                }
                return;
            }

            let response;

            // Check if the current server is Emby. Emby ignores the SeriesId parameter
            // on the /Shows/NextUp endpoint, so we fall back to querying the first
            // unplayed episode of the series via /Items, which matches NextUp logic.
            if (api.isEmby()) {
                // Fetch the oldest unplayed episode of this series.
                const embyParams = {
                    ParentId: seriesId,
                    Recursive: true,
                    IncludeItemTypes: 'Episode',
                    Limit: 1,
                    SortBy: 'ParentIndexNumber,IndexNumber',
                    Filters: 'IsUnplayed',
                    // Request all necessary fields for rendering the next up card.
                    // Include SeriesPrimaryImageTag for reliable fallback to the series poster if thumbnails are missing.
                    // CriticRating is appended when card rating badges are enabled.
                    Fields: `Overview,RunTimeTicks,CommunityRating,PremiereDate,IndexNumber,ParentIndexNumber,SeriesPrimaryImageTag,SeriesThumbImageTag,ParentThumbImageTag,BackdropImageTags,ParentBackdropImageTags${storage.getItem('pref:cardRatingsEnabled') === 'true' ? ',CriticRating' : ''}`
                };
                response = await api.getItems(embyParams);
            } else {
                // For Jellyfin, use the standard NextUp endpoint which filters by SeriesId correctly.
                response = await api.getNextUp({ SeriesId: seriesId, Limit: 1 });
            }

            this._nextUp = response.Items || [];

            // =====================================================================
            // Season Scope Verification
            // =====================================================================
            // When viewing a Season details page, only display the Next Up card
            // if the upcoming episode actually belongs to this specific season.
            // If the next unplayed episode is in another season (or none exists),
            // suppress the Next Up section so the episode list takes primary focus.
            if (this._item?.Type === 'Season' && this._nextUp.length > 0) {
                const nextEp = this._nextUp[0];
                const isWithinThisSeason = Boolean(
                    (nextEp.SeasonId && nextEp.SeasonId === this._itemId) ||
                    (nextEp.ParentId && nextEp.ParentId === this._itemId) ||
                    (nextEp.ParentIndexNumber != null &&
                        this._item.IndexNumber != null &&
                        nextEp.ParentIndexNumber === this._item.IndexNumber)
                );

                if (!isWithinThisSeason) {
                    this._nextUp = [];
                }
            }

            // If the episode returned by the server as Next Up was just marked complete,
            // suppress it from the Next Up display so the finished item does not linger.
            const nextUpTargetId = this._nextUp[0]?.Id;
            const lastStopped =
                (nextUpTargetId && state.get(`playback:lastStopped:${nextUpTargetId}`)) ||
                (nextUpTargetId && state.get('playback:lastStoppedMap')?.[nextUpTargetId]) ||
                state.get('playback:lastStopped');
            if (
                this._nextUp &&
                this._nextUp.length > 0 &&
                lastStopped &&
                lastStopped.isNearComplete &&
                this._nextUp[0].Id === lastStopped.itemId &&
                Date.now() - lastStopped.timestamp < 900000
            ) {
                log.info('Server NextUp returned recently completed episode — suppressing stale item');
                this._nextUp = [];
            }

            // Render next up if available and eligible for this view
            if (this._nextUp.length > 0) {
                this._renderNextUp();
                prewarmManager.prewarm(this._nextUp[0]);
            } else {
                const nextUpSection = this.$('#next-up-section');
                if (nextUpSection) {
                    nextUpSection.classList.add('hidden');
                }
            }
        } catch (error) {
            log.warn('Failed to load next up', error);
            if (this.$('#next-up-section')) {
                this.$('#next-up-section').classList.add('hidden');
            }
        }
    },

    _renderNextUp() {
        const episodeLayout = storage.getItem('pref:episodeLayout') || 'list';
        if (episodeLayout === 'list') {
            const container = this.$('#next-up-row');
            const section = this.$('#next-up-section');
            if (!section || !container || !this._nextUp || this._nextUp.length === 0) return;

            section.classList.remove('hidden');
            section.classList.remove('media-row');
            container.classList.add('vertical-list');

            let html = '<div class="episode-list-container" style="padding-bottom: 0;">';
            this._nextUp.forEach((ep) => {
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
                const episodePrefix =
                    ep.ParentIndexNumber && ep.IndexNumber
                        ? `S${ep.ParentIndexNumber}E${ep.IndexNumber}. `
                        : ep.IndexNumber
                          ? `${ep.IndexNumber}. `
                          : '';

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

                // -------------------------------------------------------------
                // Resolve Anime Content & Audio Badges for Next Up Row
                // -------------------------------------------------------------
                // Evaluates user settings for details page content & audio badges
                // -------------------------------------------------------------
                const showContent = storage.getItem('pref:detailsShowAnimeContentBadges') === 'true';
                const showAudio = storage.getItem('pref:detailsShowAudioBadges') === 'true';
                const pills =
                    showContent || showAudio
                        ? animeMarkerService.getEpisodePills(ep, this._seriesMarkers, {
                              series: this._item,
                              showContentBadges: showContent,
                              showAudioBadges: showAudio
                          })
                        : [];
                const animePillsHtml =
                    pills.length > 0 ? animeMarkerService.renderPillsHtml(pills, { compact: true }) : '';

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
                                <div class="episode-row-title">${episodePrefix}${episodeTitle}</div>
                                <div class="episode-row-meta">
                                    ${showRating ? `<span class="episode-row-rating">${detailsIcons.ratingStar}${ep.CommunityRating.toFixed(1)}</span>` : ''}
                                    ${runtimeText ? `<span>${runtimeText}</span>` : ''}
                                    ${endsAtText ? `<span>${endsAtText}</span>` : ''}
                                    ${animePillsHtml}
                                </div>
                                <div class="episode-row-overview">${ep.Overview || ''}</div>
                            </div>
                        </button>
                    </div>
                `;
            });
            html += '</div>';
            container.innerHTML = html;

            container.onclick = (e) => {
                const card = e.target.closest('.media-card');
                if (card && card.dataset.itemId) {
                    const stateKey = `details:lastFocusedItem:${this._itemId}`;
                    if (storage.getItem('pref:disableFocusRestore') !== 'true') {
                        state.set(stateKey, {
                            itemId: card.dataset.itemId,
                            sectionId: 'details-next-up'
                        });
                    }
                    router.navigate(`/details/${card.dataset.itemId}`);
                }
            };

            lazyLoader.observe(container);

            const upwardLink = this._getPreviousVisibleSection('details-next-up')?.targetName || 'details-actions';
            const nextSection = this._getNextVisibleSection('details-next-up');
            const leaveDownTarget = nextSection ? nextSection.targetName : null;

            this.registerFocusSection('details-next-up', container, {
                orientation: 'vertical',
                leaveUp: upwardLink,
                leaveDown: leaveDownTarget,
                leaveLeft: 'sidebar',
                onEnter: (fromElement, options) => {
                    if (!this._hasEnteredNextUpGrid) {
                        this._hasEnteredNextUpGrid = true;
                        return container.querySelector('.media-card');
                    }
                    return null;
                }
            });

            this._updateLeaveDown(upwardLink, 'details-next-up');
            return;
        }

        this._renderVirtualRow({
            sectionId: 'next-up-section',
            listId: 'next-up-row',
            items: this._nextUp,
            isLandscape: true,
            renderCard: (item) => this._renderMediaCard(item, true, 'episode'),
            focusSectionName: 'details-next-up'
        });
    }
};
