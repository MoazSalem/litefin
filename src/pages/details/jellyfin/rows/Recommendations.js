import { api } from '../../../../api/index.js';
import { parentSeries, seerrTarget } from '../../../../core/MediaActions.js';
import { router } from '../../../../core/Router.js';
import { state } from '../../../../core/StateManager.js';
import { seerr } from '../../../../api/seerrClient.js';
import { logger } from '../../../../utils/Logger.js';
import CardRenderer from '../../../../utils/CardRenderer.js';
import { storage } from '../../../../utils/StorageService.js';

const log = logger.create('DetailsPage');

export const Recommendations = {
    async _loadSimilar() {
        // -------------------------------------------------------------------------
        // Performance & Visibility Control Check
        // -------------------------------------------------------------------------
        // Check if the user has enabled the "Hide More Like This" appearance option.
        // By handling this check first, we can short-circuit the entire block,
        // preventing unnecessary network requests and API server load.
        const hideSimilar = storage.getItem('pref:hideSimilarSection') === 'true';

        if (hideSimilar) {
            // Find the container section in the DOM
            const similarSection = this.$('#similar-section');
            if (similarSection) {
                // Keep the section hidden to prevent empty layout gaps
                similarSection.classList.add('hidden');
            }
            // Exit early to completely avoid fetching metadata from the server
            return;
        }

        try {
            const cacheKey = `details:similar:${this._itemId}`;
            const cachedSimilar = state.get(cacheKey);

            if (cachedSimilar) {
                this._similar = cachedSimilar;
            } else {
                const response = await api.getSimilar(this._itemId);
                this._similar = response.Items || [];
                // Cache the randomized result for the duration of the session
                // so Back navigation restores the exact same row.
                if (this._similar.length > 0) {
                    state.set(cacheKey, this._similar);
                }
            }

            if (this._similar.length > 0) {
                this._renderSimilar();
            }
        } catch (error) {
            log.warn('Failed to load similar', error);
            if (this.$('#similar-section')) {
                this.$('#similar-section').classList.add('hidden');
            }
        }
    },

    _renderSimilar() {
        if (!this._similar || this._similar.length === 0) return;

        const useSquare =
            this._item.Type === 'MusicAlbum' || this._item.Type === 'Audio' || this._item.Type === 'TvChannel';

        this._renderVirtualRow({
            sectionId: 'similar-section',
            listId: 'similar-row',
            items: this._similar,
            isLandscape: false,
            renderCard: (item) => {
                return this._renderMediaCard(item, false, useSquare ? 'square' : 'poster');
            },
            focusSectionName: 'details-similar',
            cardType: useSquare ? 'square' : 'poster'
        });
    },

    /**
     * Resolves and caches the parent Series item for Season or Episode items.
     * Ensures we have access to the Series TMDb ID for Seerr recommendations.
     * Checks in-memory state cache first, then falls back to fetching from Jellyfin API.
     *
     * @returns {Promise<Object|null>} Resolved series item, or null if not applicable.
     */
    async _getParentSeriesItem() {
        this._parentSeries = await parentSeries(this._item, this._parentSeries);
        return this._parentSeries;
    },

    /**
     * Resolves the media type and TMDb ID required for querying Seerr recommendations.
     * Handles movies directly and resolves TV series parent metadata for seasons and episodes.
     *
     * @returns {Promise<{ mediaType: string, tmdbId: string|number }|null>}
     */
    async _resolveSeerrTarget() {
        return seerrTarget(this._item, this._parentSeries);
    },

    /**
     * Loads recommendations from Seerr companion service for movies, series, seasons, and episodes.
     * Evaluates user preferences and service availability before dispatching network requests.
     */
    async _loadSeerrRecommendations() {
        // -------------------------------------------------------------------------
        // 1. User Preference & Service Availability Check
        // -------------------------------------------------------------------------
        const isEnabled = storage.getItem('pref:SeerrRecommendations') !== 'false';
        const section = this.$('#seerr-recommendations-section');

        if (!isEnabled) {
            if (section) section.classList.add('hidden');
            return;
        }

        // Verify that Seerr companion service is configured and reachable
        let isAvailable = false;
        try {
            isAvailable = await seerr.isAvailable();
        } catch (e) {
            log.warn('Failed to verify Seerr availability:', e);
        }

        if (!isAvailable) {
            if (section) section.classList.add('hidden');
            return;
        }

        // -------------------------------------------------------------------------
        // 2. TMDb Identification & Media Type Resolution
        // -------------------------------------------------------------------------
        const target = await this._resolveSeerrTarget();
        if (!target || !target.tmdbId) {
            if (section) section.classList.add('hidden');
            return;
        }

        // -------------------------------------------------------------------------
        // 3. Data Retrieval with In-Memory Caching
        // -------------------------------------------------------------------------
        try {
            const cacheKey = `details:seerr-recommendations:${target.mediaType}:${target.tmdbId}`;
            const cached = state.get(cacheKey);

            if (cached && Array.isArray(cached) && cached.length > 0) {
                this._seerrRecommendations = cached;
            } else {
                const recs = await seerr.recommendations(target.mediaType, target.tmdbId);
                this._seerrRecommendations = Array.isArray(recs) ? recs : [];
                if (this._seerrRecommendations.length > 0) {
                    state.set(cacheKey, this._seerrRecommendations);
                }
            }

            // -------------------------------------------------------------------------
            // 4. Render Virtual Card Row
            // -------------------------------------------------------------------------
            if (this._seerrRecommendations && this._seerrRecommendations.length > 0) {
                this._renderSeerrRecommendations(target.mediaType);
            } else {
                if (section) section.classList.add('hidden');
            }
        } catch (error) {
            log.warn('Failed to load Seerr recommendations:', error);
            if (section) section.classList.add('hidden');
        }
    },

    /**
     * Renders the Seerr recommendations virtual row using poster cards and status badges.
     * Handles card click navigation to Seerr details with focus restoration state.
     *
     * @param {string} fallbackMediaType - Default media type ('movie'|'tv')
     */
    _renderSeerrRecommendations(fallbackMediaType = 'movie') {
        if (!this._seerrRecommendations || this._seerrRecommendations.length === 0) return;

        this._renderVirtualRow({
            sectionId: 'seerr-recommendations-section',
            listId: 'seerr-recommendations-row',
            items: this._seerrRecommendations,
            isLandscape: false,
            renderCard: (item) => {
                // CardRenderer natively formats Seerr items with status badges and poster artwork
                return CardRenderer.createCardHtml(item, { type: 'poster' });
            },
            focusSectionName: 'details-seerr-recommendations',
            cardType: 'poster',
            onClick: (card) => {
                // Resolve clicked item metadata
                const cardId = card.dataset.itemId || card.dataset.id;
                const target =
                    this._seerrRecommendations?.find(
                        (i) => String(i.Id) === String(cardId) || String(i._tmdbId) === String(cardId)
                    ) || null;

                const tmdbId = card.dataset.tmdbId || target?._tmdbId;
                const mediaType = card.dataset.mediaType || target?._mediaType || fallbackMediaType;

                if (tmdbId) {
                    // Record last focused item for back-navigation restoration
                    const stateKey = `details:lastFocusedItem:${this._itemId}`;
                    if (storage.getItem('pref:disableFocusRestore') !== 'true') {
                        state.set(stateKey, {
                            itemId: cardId || target?.Id || tmdbId,
                            sectionId: 'details-seerr-recommendations'
                        });
                    }

                    log.info(`Navigating to Seerr details page: /seerr/${mediaType}/${tmdbId}`);
                    router.navigate(`/seerr/${mediaType}/${tmdbId}`);
                }
            }
        });
    }
};
