import '../../../styles/discover.css';
import '../../../styles/details.css';
import { requestAdminStatus, fetchDetails } from './DetailsData.js';
import { updateOverviewButton } from '../shared/DetailsOverview.js';
import { getActionTooltipsMode, bindActionTooltips, disposeActionTooltips } from '../shared/DetailsTooltips.js';
import Page from '../../Page.js';
import { bindMediaActions } from '../../../ui/MediaCardActions.js';
import { seerr } from '../../../api/seerrClient.js';
import { SEERR_STATUS } from '../../../api/seerrNormalize.js';
import BackdropManager from '../../../utils/BackdropManager.js';
import { i18n } from '../../../utils/i18n.js';
import { state } from '../../../core/StateManager.js';
import { logger } from '../../../utils/Logger.js';
import { composePage } from '../../shared/ComposePage.js';
import { DetailsView } from './DetailsView.js';
import { DetailsHero } from './DetailsHero.js';
import { Availability } from './Availability.js';
import { RequestActions } from './RequestActions.js';
import { DetailsActions } from './DetailsActions.js';
import { DetailsRows } from './DetailsRows.js';
import { DetailsNavigation } from './DetailsNavigation.js';
import { DownloadStatus } from './DownloadStatus.js';

const log = logger.create('SeerrDetailsPage');

class SeerrDetailsPage extends Page {
    constructor() {
        super();
        this._isAsyncPage = true;
        this._item = null;
        this._isWatchlisted = false;
    }

    /**
     * Determine the user's preferred tooltip presentation mode for action buttons.
     * Evaluates storage preference with fallback support for legacy boolean states.
     *
     * @returns {'hidden' | 'floating' | 'cards'} Resolved tooltip presentation style
     * @private
     */
    _getActionTooltipsMode() {
        return getActionTooltipsMode();
    }

    get _focusStateKey() {
        return `seerr:lastFocusedItem:${this._item._tmdbId}`;
    }

    async onInit() {
        bindMediaActions(this, {
            groups: () => Object.values(this._virtualRows || {}).map((row) => row.items),
            remember: (card, sectionId) => state.set(this._focusStateKey, { itemId: card.dataset.itemId, sectionId })
        });

        const mediaType = this.params.mediaType === 'tv' || this.params.mediaType === 'series' ? 'tv' : 'movie';
        this._mediaType = mediaType;
        const tmdbId = parseInt(this.params.tmdbId, 10);

        if (!tmdbId) {
            this._showError();
            return;
        }

        // --------------------------------------------------------------------
        // Resolve Seerr admin status up-front so _updateRequestButton can
        // correctly gate the cancel button based on request status.
        //
        // Seerr rules:
        //   - PENDING  → any user can cancel (queued, not yet approved)
        //   - PROCESSING / beyond → only Seerr admins can cancel (approved)
        //
        // We match the current Jellyfin user ID against the Seerr users list
        // and check their permissions bitmask: ADMIN=2, MANAGE_REQUESTS=8192.
        // Defaults to false so non-admins are safe if the fetch fails.
        // --------------------------------------------------------------------
        this._isSeerrAdmin = false;
        seerr
            .getUsers()
            .then((users) => {
                if (this._isDestroyed) return;
                const admin = requestAdminStatus(users);
                if (admin === undefined) return;
                this._isSeerrAdmin = admin;
                // Re-evaluate cancel button visibility now that admin status is known
                this._updateRequestButton();
            })
            .catch(() => {
                /* silently default to non-admin */
            });

        this.setLoading(true);
        try {
            // Always fresh: the response cache (5 min, also filled by Discover card
            // enrichment) can hold an outdated download list, which rendered stale
            // blocks until the first poll replaced them 15 s later.
            this._item = await fetchDetails(mediaType, tmdbId);
            if (this._isDestroyed) return;
            if (this._item) {
                this._item._mediaType = mediaType;
            }
            if (mediaType === 'tv') {
                // Fall back to allowing a request if the season check fails
                const unrequested = await this._loadUnrequestedSeasons();
                if (this._isDestroyed) return;
                this._hasUnrequestedSeasons = unrequested === null ? true : unrequested;
            }
            try {
                this._isWatchlisted = await seerr.isWatchlisted(mediaType, tmdbId);
            } catch (err) {
                log.warn('Unable to load Seerr watchlist state', err);
            }
            if (this._isDestroyed) return;
            this._renderDetails();
            this._bindActions();
            this._setupTooltipListener();
            this._setupDownloadPolling();
            this._registerFocus();
            if (
                this._item._seerrStatus === SEERR_STATUS.AVAILABLE ||
                this._item._seerrStatus === SEERR_STATUS.PARTIALLY_AVAILABLE
            ) {
                void this._checkJellyfinMediaAvailability(mediaType, tmdbId);
            }
            seerr
                .getRatingsCombined(mediaType, tmdbId)
                .then((ratings) => this._renderRatings(ratings))
                .catch((err) => log.warn('Ratings fetch failed', err));

            const focusStateKey = `seerr:lastFocusedItem:${tmdbId}`;
            const hasFocusTarget = this._pendingNavState || state.get(focusStateKey);
            if (hasFocusTarget) {
                this._deferredLoading = true;
            } else {
                this.setLoading(false);
                this.markReady();
                this.restoreScrollFocusWhenReady();
            }

            if (this._deferredLoading) {
                await this._loadSecondaryContent(mediaType, tmdbId);
                if (this._isDestroyed) return;
                this.setLoading(false);
                this._deferredLoading = false;
                this.markReady();
                this.restoreScrollFocusWhenReady();
            } else {
                this._secondaryTimer = setTimeout(() => this._loadSecondaryContent(mediaType, tmdbId), 50);
            }
        } catch (err) {
            if (this._isDestroyed) return;
            log.warn('Unable to load Seerr details', err);
            this._showError();
            this.setLoading(false);
            this.markReady();
        }
    }

    _checkOverviewTruncation() {
        const overviewEl = this.$('#overview-text');
        const seeMoreBtn = this.$('.see-more-btn');
        if (!overviewEl || !seeMoreBtn) return;

        const shouldShow = updateOverviewButton(overviewEl, seeMoreBtn);
        seeMoreBtn.classList.toggle('hidden', !shouldShow);
        seeMoreBtn.tabIndex = shouldShow ? 0 : -1;
        this._registerFocus();
    }

    onBackKey() {
        if (this._richMetaTable && this._richMetaTable.isActive()) {
            this._richMetaTable.deactivate();
            return true;
        }
        return super.onBackKey();
    }

    _setupTooltipListener() {
        bindActionTooltips(this, {
            initialTarget: () => {
                const actions = this.$('#actions');
                return document.activeElement && actions && actions.contains(document.activeElement)
                    ? document.activeElement
                    : this.$('#actions .btn-action:not(.hidden)');
            }
        });
    }

    _showError() {
        const message = this.$('#seerr-details-message');
        if (message) {
            message.textContent = i18n.t('SeerrLoadFailed');
            message.classList.remove('hidden');
        }
        this.markReady();
        this.restoreScrollFocusWhenReady();
    }

    destroy() {
        this._isDestroyed = true;
        if (this._secondaryTimer != null) clearTimeout(this._secondaryTimer);
        this._secondaryTimer = null;
        if (this._heroFrame != null) cancelAnimationFrame(this._heroFrame);
        this._heroFrame = null;
        if (this._downloadPoller) {
            this._downloadPoller.stop();
            this._downloadPoller = null;
        }

        this._virtualRows = null;
        disposeActionTooltips(this);
        BackdropManager.clearBackdrop(this.$('#backdrop'));
        super.destroy();
    }
}

composePage(
    SeerrDetailsPage,
    DetailsView,
    DetailsHero,
    Availability,
    RequestActions,
    DetailsActions,
    DetailsRows,
    DetailsNavigation,
    DownloadStatus
);

export default SeerrDetailsPage;
