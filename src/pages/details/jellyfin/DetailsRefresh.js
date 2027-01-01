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
    }
};
