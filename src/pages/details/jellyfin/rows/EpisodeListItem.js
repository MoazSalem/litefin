import { api } from '../../../../api/index.js';
import { imageService } from '../../../../utils/ImageService.js';
import { i18n } from '../../../../utils/i18n.js';
import { timeManager } from '../../../../utils/TimeManager.js';
import CardRenderer from '../../../../utils/CardRenderer.js';
import { shouldShowScore } from '../../../../utils/visibility.js';
import { storage } from '../../../../utils/StorageService.js';
import { detailsIcons } from '../../../../utils/Icons.js';
import { animeMarkerService } from '../../../../utils/AnimeMarkerService.js';

export function renderEpisodeListItem(page, ep, isNextUp) {
    const progress =
        ep.UserData?.PlaybackPositionTicks && ep.RunTimeTicks
            ? (ep.UserData.PlaybackPositionTicks / ep.RunTimeTicks) * 100
            : 0;
    const progressHtml =
        progress > 0
            ? `<div class="episode-progress" style="position: absolute; bottom: 0; left: 0; width: 100%; height: 6px; background-color: rgba(0,0,0,0.7); z-index: 100;"><div style="width: ${progress}%; height: 100%; background-color: var(--jf-accent);"></div></div>`
            : '';

    const playedBadgeHtml = CardRenderer.getPlayedBadgeHtml(ep);
    const qualityBadgeHtml = CardRenderer.getQualityBadgeHtml(ep);

    const imgUrl = api.getImageUrl(ep.Id, 'Primary', {
        maxWidth: imageService.getParams('thumb').maxWidth,
        quality: imageService.getParams('thumb').quality
    });
    const episodeTitle = i18n.ensureBiDi(ep.Name);
    const episodePrefix = !isNextUp
        ? `${ep.IndexNumber || 0}. `
        : ep.ParentIndexNumber && ep.IndexNumber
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

    const showContent = storage.getItem('pref:detailsShowAnimeContentBadges') === 'true';
    const showAudio = storage.getItem('pref:detailsShowAudioBadges') === 'true';
    const pills =
        showContent || showAudio
            ? animeMarkerService.getEpisodePills(ep, page._seriesMarkers, {
                  series: page._item,
                  showContentBadges: showContent,
                  showAudioBadges: showAudio
              })
            : [];
    const animePillsHtml =
        pills.length > 0 ? animeMarkerService.renderPillsHtml(pills, isNextUp ? { compact: true } : undefined) : '';

    const targetSeriesId = ep.SeriesId || page._item?.SeriesId || page._item?.Id;
    const seriesIdAttr = targetSeriesId ? animeMarkerService.normalizeId(targetSeriesId) : '';

    const overviewTag = isNextUp ? 'div' : 'p';
    return `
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
                    <${overviewTag} class="episode-row-overview">${ep.Overview || ''}</${overviewTag}>
                </div>
            </button>
        </div>
    `;
}
