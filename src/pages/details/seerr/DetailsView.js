import { renderMediaShell } from '../media/MediaHero.js';
import { storage } from '../../../utils/StorageService.js';
import { detailsIcons } from '../../../utils/Icons.js';
import { i18n } from '../../../utils/i18n.js';

export const DetailsView = {
    render() {
        return renderMediaShell({
            layout: storage.getItem('pref:detailsLayout') || 'posterLeft',
            tooltipMode: this._getActionTooltipsMode(),
            discovery: true,
            actions: `<button class="btn btn-action btn-primary seerr-play-btn hidden" tabindex="0" data-tooltip="${i18n.t('Play')}">
                ${detailsIcons.play}
                <span>${i18n.t('Play')}</span>
            </button>
            <button class="btn btn-action seerr-jellyfin-btn hidden" tabindex="0" data-tooltip="${i18n.t('SeerrViewInJellyfin') || 'View in Jellyfin'}">
                ${detailsIcons.jellyfinDetails}
                <span>${i18n.t('SeerrViewInJellyfin')}</span>
            </button>
            <button class="btn btn-action seerr-request-btn" tabindex="0" data-tooltip="${i18n.t('SeerrRequest') || 'Request'}">
                ${detailsIcons.add}
                <span>${i18n.t('SeerrRequest')}</span>
            </button>
            <button class="btn btn-action seerr-cancel-request-btn hidden" tabindex="0" data-tooltip="${i18n.t('SeerrCancelRequest') || 'Cancel Request'}">
                ${detailsIcons.cancel}
                <span>${i18n.t('SeerrCancelRequest')}</span>
            </button>
            <button class="btn btn-action seerr-trailer-btn hidden" tabindex="0" data-tooltip="${i18n.t('WatchTrailer') || 'Watch Trailer'}">
                ${detailsIcons.trailer}
                <span>${i18n.t('WatchTrailer')}</span>
            </button>
            <button class="btn btn-action seerr-watchlist-btn" tabindex="0" data-tooltip="${i18n.t('SeerrAddToWatchlist') || 'Add to Watchlist'}">
                ${detailsIcons.watchlist}
                <span>${i18n.t('SeerrAddToWatchlist')}</span>
            </button>`,
            rows: `<!-- Cast & Crew -->
            <section class="details-people media-row hidden" id="seerr-people-section">
                <h2 class="row-title" data-i18n="HeaderCastAndCrew">${i18n.t('HeaderCastAndCrew')}</h2>
                <div class="people-row" id="seerr-people-row"></div>
            </section>

            <!-- Collection -->
            <section class="details-collection media-row hidden" id="seerr-collection-section">
                <h2 class="row-title" id="seerr-collection-title"></h2>
                <div class="collection-row" id="seerr-collection-row"></div>
            </section>

            <!-- Recommendations -->
            <section class="details-recommendations media-row hidden" id="seerr-recommendations-section">
                <h2 class="row-title" data-i18n="HeaderRecommendations">${i18n.t('HeaderRecommendations')}</h2>
                <div class="recommendations-row" id="seerr-recommendations-row"></div>
            </section>

            <!-- Similar items -->
            <section class="details-similar media-row hidden" id="seerr-similar-section">
                <h2 class="row-title" data-i18n="HeaderMoreLikeThis">${i18n.t('HeaderMoreLikeThis')}</h2>
                <div class="similar-row" id="seerr-similar-row"></div>
            </section>

            <div class="discover-message hidden" id="seerr-details-message"></div>`
        });
    }
};
