import DescriptionModal from '../../../components/DescriptionModal.js';
import SeerrRequestModal from '../../../components/SeerrRequestModal.js';
import { seerr } from '../../../api/seerrClient.js';
import { SEERR_STATUS } from '../../../api/seerrNormalize.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { toast } from '../../../ui/Toast.js';
import { i18n } from '../../../utils/i18n.js';
import { router } from '../../../core/Router.js';
import { logger } from '../../../utils/Logger.js';

import { escapeHtml } from './EscapeHtml.js';

const log = logger.create('SeerrDetailsPage');

export const DetailsActions = {
    _bindActions() {
        this.$('.seerr-request-btn')?.addEventListener('click', () => {
            SeerrRequestModal.show(this._item, async (newStatus, requestId) => {
                this._item._seerrStatus = newStatus;
                if (requestId) this._item._requestId = requestId;
                await this._refreshTvSeasonState();

                const reqBtn = this.$('.seerr-request-btn:not(.hidden)');
                const cancelBtn = this.$('.seerr-cancel-request-btn:not(.hidden)');
                const watchlistBtn = this.$('.seerr-watchlist-btn:not(.hidden)');
                const targetBtn = reqBtn || cancelBtn || watchlistBtn;
                if (targetBtn) {
                    this.setActiveSection('seerr-details-actions');
                    focusManager.focusElement(targetBtn);
                } else {
                    const overviewButton = this.$('.see-more-btn:not(.hidden)');
                    if (overviewButton) {
                        this.setActiveSection('seerr-details-overview');
                        focusManager.focusElement(overviewButton);
                    }
                }
            });
        });

        this.$('.seerr-cancel-request-btn')?.addEventListener('click', async () => {
            const button = this.$('.seerr-cancel-request-btn');
            if (!this._item._requestId) return;
            button.disabled = true;
            try {
                await seerr.cancelRequest(this._item._requestId);
                this._item._seerrStatus = SEERR_STATUS.NOT_REQUESTED;
                this._item._requestId = null;
                this._item._downloads = [];
                await this._refreshTvSeasonState();
                const reqBtn = this.$('.seerr-request-btn:not(.hidden)');
                if (reqBtn) focusManager.focusElement(reqBtn);
                toast.show(i18n.t('SeerrRequestCancelled'));
            } catch (err) {
                log.warn('Unable to cancel Seerr request', err);
                toast.show(i18n.t('SeerrCancelRequestFailed'));
            } finally {
                button.disabled = false;
            }
        });

        this.$('.seerr-watchlist-btn')?.addEventListener('click', async () => {
            const button = this.$('.seerr-watchlist-btn');
            button.disabled = true;
            try {
                await seerr.setWatchlisted(this._item, !this._isWatchlisted);
                this._isWatchlisted = !this._isWatchlisted;
                this._updateWatchlistButton();
                toast.show(i18n.t(this._isWatchlisted ? 'SeerrAddedToWatchlist' : 'SeerrRemovedFromWatchlist'));
            } catch (err) {
                log.warn('Unable to update Seerr watchlist', err);
                toast.show(i18n.t('SeerrWatchlistFailed'));
            } finally {
                button.disabled = false;
            }
        });

        this.$('.seerr-play-btn')?.addEventListener('click', () => {
            if (!this._jellyfinMediaId) return;
            const isTv = this.params.mediaType === 'tv' || this._item?._mediaType === 'tv';
            if (isTv) {
                router.navigate(`/details/${this._jellyfinMediaId}`);
            } else {
                router.navigate(`/player/${this._jellyfinMediaId}/false`);
            }
        });

        // Navigate to the Jellyfin details page — for TV shows this lets the
        // user browse seasons and episodes directly within Jellyfin rather than
        // going straight to the player.
        this.$('.seerr-jellyfin-btn')?.addEventListener('click', () => {
            if (!this._jellyfinMediaId) return;
            router.navigate(`/details/${this._jellyfinMediaId}`);
        });

        this.$('.seerr-trailer-btn')?.addEventListener('click', () => {
            this._showRemoteTrailerPlayer();
        });

        this.$('.see-more-btn')?.addEventListener('click', () => {
            DescriptionModal.show(
                { title: escapeHtml(this._item.Name), overview: escapeHtml(this._item.Overview) },
                this
            );
        });
    }
};
