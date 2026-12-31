import { seerr } from '../../../api/seerrClient.js';
import {
    SEERR_STATUS,
    seerrStatusKey,
    seerrDownloadPollDelay,
    describeSeerrDownloadBadge
} from '../../../api/seerrNormalize.js';
import SeerrDownloadPoller from '../../../utils/SeerrDownloadPoller.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { i18n } from '../../../utils/i18n.js';
import { router } from '../../../core/Router.js';
import { logger } from '../../../utils/Logger.js';

import { escapeHtml } from './EscapeHtml.js';

const log = logger.create('SeerrDetailsPage');

export const DownloadStatus = {
    // ========================================================================
    // Status Badge & Download Progress
    // ========================================================================

    /**
     * Builds the status badge. While Seerr reports a running download the badge
     * mirrors Seerr's own (progress fill, S1E3 / S1 tag, spinner) and appends
     * the ETA of that download: "Downloading S17 · in 2 h 55 min".
     * @returns {string}
     * @private
     */
    _statusBadgeMarkup() {
        const download = describeSeerrDownloadBadge(this._item);
        if (!download) {
            const statusKey = seerrStatusKey(this._item._seerrStatus);
            return statusKey
                ? `<span class="meta-item meta-badge seerr-details-status">${escapeHtml(i18n.t(statusKey))}</span>`
                : '';
        }

        const eta = this._etaText(download.eta);
        const label = [i18n.t('SeerrStatusDownloading'), download.episodeTag].filter(Boolean).join(' ');

        return `<span class="meta-item meta-badge seerr-details-status is-downloading">
                <span class="seerr-status-fill" style="width: ${download.percent}%;"></span>
                <span class="seerr-status-label">${escapeHtml(label)}${eta ? ` · ${escapeHtml(eta)}` : ''}</span>
                <span class="seerr-status-spinner"></span>
            </span>`;
    },

    /**
     * Brings the status badge in line with the current item. A refresh with the
     * same kind of badge only patches the changed text and fill width, so the
     * spinner keeps turning and nothing reflows or flickers every poll.
     * @private
     */
    _renderStatus() {
        const row = this.$('.secondary-meta-row') || this.$('.details-meta-row');
        const markup = this._statusBadgeMarkup();
        const holder = document.createElement('div');
        holder.innerHTML = markup;
        const next = holder.firstElementChild;
        const existing = this.$$('.seerr-details-status');

        if (next && existing.length === 1 && existing[0].className === next.className) {
            this._patchStatusBadge(existing[0], next);
            return;
        }

        // Kind of badge changed (or a stray duplicate exists): replace all of them
        Array.prototype.forEach.call(existing, (el) => el.remove());
        if (row && next) row.insertBefore(next, row.firstChild);
    },

    /**
     * Copies text and fill width from a freshly built badge onto the mounted one,
     * touching the DOM only where a value actually differs.
     * @param {HTMLElement} current
     * @param {HTMLElement} next
     * @private
     */
    _patchStatusBadge(current, next) {
        const nextLabel = next.querySelector('.seerr-status-label');
        if (!nextLabel) {
            if (current.textContent !== next.textContent) current.textContent = next.textContent;
            return;
        }

        const label = current.querySelector('.seerr-status-label');
        if (label && label.textContent !== nextLabel.textContent) label.textContent = nextLabel.textContent;

        const fill = current.querySelector('.seerr-status-fill');
        const nextFill = next.querySelector('.seerr-status-fill');
        if (fill && nextFill && fill.style.width !== nextFill.style.width) fill.style.width = nextFill.style.width;
    },

    /**
     * @param {{hours: number, minutes: number}|null} eta - From describeSeerrDownloadBadge
     * @returns {string} "in 2 h 55 min", or '' when Seerr has no estimate
     * @private
     */
    _etaText(eta) {
        if (!eta) return '';
        return eta.hours > 0
            ? i18n.t('SeerrDownloadInHoursMinutes', [eta.hours, eta.minutes])
            : i18n.t('SeerrDownloadInMinutes', [eta.minutes]);
    },

    // ------------------------------------------------------------------------
    // Polling
    //
    // Hard rule: a poll refresh must never change focus. It only rewrites text
    // and widths on non-focusable nodes, never clears caches that drive focus
    // restoration, and defers hiding a button for as long as it holds focus.
    // ------------------------------------------------------------------------

    /**
     * Starts the download poller and the deferred button update it relies on.
     * @private
     */
    _setupDownloadPolling() {
        this._pendingActionUpdate = false;

        // Apply a deferred button update once focus has left the affected button
        this.on('focus:changed', (focusedEl) => {
            if (this._pendingActionUpdate) this._applyPolledActionState(focusedEl);
        });

        this._downloadPoller = new SeerrDownloadPoller({
            fetch: () => seerr.details(this._mediaType, this._item._tmdbId, { fresh: true }),
            getDelay: () => seerrDownloadPollDelay(this._item),
            isPaused: () => this._isDownloadPollPaused(),
            onUpdate: (fresh, isStale) => this._applyPolledState(fresh, isStale),
            onError: (err) => log.warn('Seerr download progress refresh failed', err)
        });
        this._downloadPoller.schedule();
    },

    /**
     * True while a refresh must not touch the page: hidden app, another page
     * on top, or a modal holding a focus trap.
     * @returns {boolean}
     * @private
     */
    _isDownloadPollPaused() {
        if (typeof document !== 'undefined' && document.hidden) return true;
        // The router may hand out a lazy-loading proxy that wraps this instance
        // (App.js `_realInstance`), so compare against both.
        const current = router.getCurrentPage();
        if (!current || (current !== this && current._realInstance !== this)) return true;
        if (!this.el || !document.body.contains(this.el)) return true;
        return focusManager.isTrapped();
    },

    /**
     * Merges a fresh details response into the page without re-rendering it.
     *
     * Hard rule: a refresh must never change focus. It only patches text and
     * widths on non-focusable nodes and defers hiding a button that holds focus.
     * @param {Object} fresh - Item returned by seerr.details
     * @param {Function} isStale - True once the poller was rescheduled or stopped
     * @private
     */
    async _applyPolledState(fresh, isStale) {
        const previousStatus = this._item._seerrStatus;

        this._item._seerrStatus = fresh._seerrStatus;
        this._item._downloads = fresh._downloads || [];
        this._item._requestId = fresh._requestId || null;
        if (fresh._jellyfinMediaId) this._item._jellyfinMediaId = fresh._jellyfinMediaId;

        this._guardFocus(() => this._renderStatus());

        const statusChanged = previousStatus !== this._item._seerrStatus;
        if (statusChanged && this._item._mediaType === 'tv') {
            // Served from the response cache the fresh details call just filled
            const unrequested = await this._loadUnrequestedSeasons();
            if (isStale()) return;
            if (unrequested !== null) this._hasUnrequestedSeasons = unrequested;
        }

        this._guardFocus(() => this._applyPolledActionState());

        const isPlayable =
            this._item._seerrStatus === SEERR_STATUS.AVAILABLE ||
            this._item._seerrStatus === SEERR_STATUS.PARTIALLY_AVAILABLE;
        if (isPlayable && !this._jellyfinMediaId) {
            // Only ever reveals the play buttons; it does not move focus
            void this._checkJellyfinMediaAvailability(this._mediaType, this._item._tmdbId);
        }
    },

    /**
     * Safety net around a synchronous refresh step: nothing in it may move
     * focus. Kept synchronous on purpose, so focus the user moves themselves
     * (between awaits) is never mistaken for a regression and reverted.
     * @param {Function} update
     * @private
     */
    _guardFocus(update) {
        const focusedBefore = document.activeElement;
        update();
        if (focusedBefore && document.activeElement !== focusedBefore && document.body.contains(focusedBefore)) {
            log.warn('Download refresh changed focus unexpectedly, restoring');
            try {
                focusedBefore.focus({ preventScroll: true });
            } catch (_) {}
        }
    },

    /**
     * Applies request/cancel button visibility after a poll. Hiding a button
     * that currently holds focus would drop focus, so that update waits until
     * the user has moved away (see the focus:changed handler).
     * @param {HTMLElement} [focusedEl] - Newly focused element, when called from focus:changed
     * @private
     */
    _applyPolledActionState(focusedEl) {
        if (!this._item) return;
        const active = focusedEl || document.activeElement;
        const requestBtn = this.$('.seerr-request-btn');
        const cancelBtn = this.$('.seerr-cancel-request-btn');
        const next = this._getRequestActions();

        const wouldHideFocused =
            (active && active === requestBtn && !next.requestable) ||
            (active && active === cancelBtn && !next.canCancel);
        if (wouldHideFocused) {
            this._pendingActionUpdate = true;
            return;
        }

        const wasRequestable = !!requestBtn && !requestBtn.classList.contains('hidden');
        const couldCancel = !!cancelBtn && !cancelBtn.classList.contains('hidden');

        this._pendingActionUpdate = false;
        this._updateRequestButton();
        // Section wiring only needs a refresh when the set of visible buttons changed
        if (wasRequestable !== next.requestable || couldCancel !== next.canCancel) {
            this._registerFocus();
        }
    }
};
