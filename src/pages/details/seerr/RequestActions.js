import { seerr } from '../../../api/seerrClient.js';
import { hasUnrequestedSeerrSeasons, getSeerrRequestActions } from '../../../api/seerrNormalize.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { i18n } from '../../../utils/i18n.js';
import { logger } from '../../../utils/Logger.js';

const log = logger.create('SeerrDetailsPage');

export const RequestActions = {
    async _refreshTvSeasonState() {
        if (this._item._mediaType === 'tv') {
            // Keep the previous answer when the refresh fails
            const unrequested = await this._loadUnrequestedSeasons();
            if (unrequested !== null) this._hasUnrequestedSeasons = unrequested;
        }
        this._updateRequestButton();
        this._renderStatus();
        this._registerFocus();
        focusManager.invalidateCache('seerr-details-actions');
        // A request was created or cancelled: restart polling from the new state
        this._pendingActionUpdate = false;
        if (this._downloadPoller) this._downloadPoller.schedule();
    },

    /**
     * Asks Seerr whether any season of this series can still be requested.
     * @returns {Promise<boolean|null>} null when the season lookup failed
     * @private
     */
    async _loadUnrequestedSeasons() {
        try {
            return hasUnrequestedSeerrSeasons(await seerr.tvSeasons(this._item._tmdbId));
        } catch (err) {
            log.warn('Failed to load TV season statuses', err);
            return null;
        }
    },

    /**
     * @returns {{requestable: boolean, canCancel: boolean, labelKey: string}}
     * @private
     */
    _getRequestActions() {
        return getSeerrRequestActions(this._item, {
            hasUnrequestedSeasons: this._hasUnrequestedSeasons,
            isAdmin: this._isSeerrAdmin
        });
    },

    _updateRequestButton() {
        const button = this.$('.seerr-request-btn');
        const cancelBtn = this.$('.seerr-cancel-request-btn');
        if (!button) return;

        const { requestable, canCancel, labelKey } = this._getRequestActions();

        // Toggle request button visibility and focus accessibility. Writes are
        // skipped when nothing changed, so a background poll leaves the DOM alone.
        const setTabIndex = (el, value) => {
            if (el.tabIndex !== value) el.tabIndex = value;
        };
        button.classList.toggle('hidden', !requestable);
        setTabIndex(button, requestable ? 0 : -1);

        if (cancelBtn) {
            cancelBtn.classList.toggle('hidden', !canCancel);
            setTabIndex(cancelBtn, canCancel ? 0 : -1);
        }

        // "Request" / "Request More" / "View Request" (see getSeerrRequestActions)
        const span = button.querySelector('span');
        const labelText = i18n.t(labelKey);
        if (span && span.textContent !== labelText) {
            span.textContent = labelText;
        }
        if (button.getAttribute('data-tooltip') !== labelText) {
            button.setAttribute('data-tooltip', labelText);
        }

        // Re-evaluate focus layout for action buttons
        focusManager.invalidateCache('seerr-details-actions');
    },

    _updateWatchlistButton() {
        const btn = this.$('.seerr-watchlist-btn');
        const label = this.$('.seerr-watchlist-btn span');
        const text = i18n.t(this._isWatchlisted ? 'SeerrRemoveFromWatchlist' : 'SeerrAddToWatchlist');
        if (label) label.textContent = text;
        if (btn) btn.setAttribute('data-tooltip', text);
        focusManager.invalidateCache('seerr-details-actions');
    }
};
