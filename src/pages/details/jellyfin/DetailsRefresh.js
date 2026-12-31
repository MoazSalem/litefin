import { detailsFields, fetchDetails } from './DetailsData.js';
import { state } from '../../../core/StateManager.js';
import { logger } from '../../../utils/Logger.js';

const log = logger.create('DetailsPage');

export const DetailsRefresh = {
    /**
     * Re-fetch the current item metadata from the server and refresh
     * all on-screen media images (poster, backdrop, logo) and hero details
     * after an admin metadata or image update.
     * @returns {Promise<void>}
     */
    async _refreshItem() {
        if (this._isDestroyed || !this._itemId) return;

        try {
            log.info(`Re-fetching item metadata and visual assets for ${this._itemId}`);

            // 1. Build metadata fields query
            // Default to 'genres-studios-writers' to prevent loading excessive tags that bloat DOM
            const fields = detailsFields(false);

            // 2. Query fresh item details directly from server
            const item = await fetchDetails(this._itemId, fields);

            if (this._isDestroyed || !item) return;

            // 3. Update active item reference in memory
            this._item = item;

            // Reconcile with authoritative client state if server database commit is still in flight
            this._reconcileItemWithLastStopped(this._item);

            // 4. Update series cache if applicable
            if (item.Type === 'Series') {
                state.set(`details:series:${item.Id}`, item);
            }

            // 5. Update layout classes and text info
            this._updateLayoutClasses();
            this._renderHeroText();
            this._setupFavoriteButton();
            this._renderRichMetadata();
            void this._loadWatchProviders();
            this._updateTrailerButton();

            // 6. Immediately re-fetch and render visual artwork (poster & backdrop)
            this._loadImages();

            // 7. Re-fetch or clear logo
            const logoContainer = this.$('#details-logo');
            const hasLogo = !!(item.ImageTags?.Logo || item.ParentLogoImageTag);
            if (hasLogo) {
                await this._loadLogoAsync();
            } else if (logoContainer) {
                logoContainer.innerHTML = '';
            }
        } catch (err) {
            log.error('Failed to refresh item data:', err.message || err);
        }
    },

    /**
     * Reconciles a media item's UserData against authoritative playback stop state.
     * Prevents UI desynchronization on DetailsPage when the server database transaction
     * is still processing or committing asynchronously right after the player exits.
     *
     * @param {Object} item - Media item with UserData
     * @private
     */
    _reconcileItemWithLastStopped(item) {
        if (!item || !item.Id) return;

        // Retrieve last stopped snapshot from item-scoped key, bounded map, or singular fallback
        const lastStopped =
            state.get(`playback:lastStopped:${item.Id}`) ||
            state.get('playback:lastStoppedMap')?.[item.Id] ||
            (state.get('playback:lastStopped')?.itemId === item.Id ? state.get('playback:lastStopped') : null);

        if (!lastStopped) return;

        // Determine if local snapshot is still authoritative
        // 1. Time-based validity: within 15 minutes of stopping
        // 2. Or if server LastPlayedDate is older than our local stop snapshot timestamp
        const lastPlayedMs = item.UserData?.LastPlayedDate ? new Date(item.UserData.LastPlayedDate).getTime() : 0;
        const isNewerThanServer = lastPlayedMs > 0 && lastStopped.timestamp > lastPlayedMs;
        const isRecent = Date.now() - lastStopped.timestamp < 900000; // 15 minutes

        if (!isRecent && !isNewerThanServer) return;

        item.UserData = item.UserData || {};
        if (lastStopped.isNearComplete) {
            // Playback completed or crossed watched threshold
            item.UserData.Played = true;
            item.UserData.PlaybackPositionTicks = 0;
            item.UserData.UnplayedItemCount = 0;
        } else if (lastStopped.positionTicks > 0) {
            // Partially watched: preserve exact resume position
            item.UserData.PlaybackPositionTicks = lastStopped.positionTicks;
        }
    }
};
