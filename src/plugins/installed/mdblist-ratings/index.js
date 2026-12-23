/**
 * ============================================================================
 * Litefin Tizen - MDBList Ratings Plugin
 * ============================================================================
 * Fetches ratings from the MDBList server plugin and injects them into
 * the Details page.
 * ============================================================================
 */

import './mdblist-ratings.css';
import { shouldShowScore } from '../../../utils/visibility.js';
import { storage } from '../../../utils/StorageService.js';
import { openExternalUrl } from '../../../pages/settings/modals/AboutDeviceSpecs.js';
import {
    getMdbProviderInfo,
    normalizeWebClientSettings,
    filterAndOrderRatings,
    buildProviderHref,
    buildLinkContext
} from './ratingsFormatter.js';

export default {
    id: 'mdblist-ratings',
    name: 'MDBList Ratings',
    description: 'Displays comprehensive ratings (IMDB, RT, etc.) from MDBList.',
    version: '1.5.0',
    serverDependency: 'mdblist-ratings',
    defaultEnabled: false,

    // Runtime flag tracking whether the server plugin endpoints are responsive and compatible
    _isServerAvailable: true,

    async init(api) {
        this.api = api;
        this.log = api.log;
        this._settings = null;
        this._settingsPromise = null;
        this._awardsEnabledOnServer = true; // Default to true until checked
        this._isServerAvailable = true;
        this.log.info('MDBList Ratings plugin initialization started');

        // Fetch and cache server-side WebClientSettings (safe for non-admins)
        // This resolves user provider selection (custom vs all), award toggles, and feature badges
        await this.getSettings();
        this.log.info('MDBList Ratings plugin initialization complete');
    },

    /**
     * Fetches and normalizes WebClientSettings from the server plugin.
     * Caches the result to avoid redundant network requests.
     * Accessible by both regular users and administrators.
     *
     * @returns {Promise<Object>} Normalized WebClientSettings
     */
    async getSettings() {
        if (this._settings) return this._settings;
        if (this._settingsPromise) return this._settingsPromise;

        this._settingsPromise = (async () => {
            try {
                // Fetch safe, non-admin web client settings
                const cfg = await this.api.serverPlugins.call('/Plugins/MdbListRatings/WebClientSettings');
                this._settings = normalizeWebClientSettings(cfg);
                this._awardsEnabledOnServer = this._settings.awards.enabled;
                this._isServerAvailable = true;
                this.log.info(
                    `MDBList server settings loaded: mode=${this._settings.mode}, order=[${this._settings.order.join(',')}], awards=${this._settings.awards.enabled}, clickable=${this._settings.clickable}`
                );
            } catch (err) {
                const status = err?.status;
                // Fallback for legacy 10.xx plugins where WebClientSettings endpoint does not exist
                this.log.info(
                    `MDBList WebClientSettings endpoint not available (HTTP ${status || 'err'}); probing legacy awards capability...`
                );
                const legacyAvailable = await this._checkAwardsCapabilityLegacy(this.api);

                // If both modern WebClientSettings and legacy fallback endpoints failed with incompatible
                // status codes (404 Not Found, 405 Method Not Allowed, or 403 Forbidden), mark capability
                // unavailable for the entire session so subsequent calls become fast no-ops.
                if (!legacyAvailable) {
                    this._isServerAvailable = false;
                    this._awardsEnabledOnServer = false;
                    this.log.warn(
                        `MDBList server plugin endpoints are incompatible or unavailable (HTTP ${status}). Disabling MDBList queries for this session.`
                    );
                    try {
                        storage.setItem('serverPlugin:available:mdblist-ratings', 'false');
                    } catch (_) {}
                }

                this._settings = normalizeWebClientSettings({
                    enableWebAwardBadges: this._awardsEnabledOnServer
                });
            } finally {
                this._settingsPromise = null;
            }
            return this._settings;
        })();

        return this._settingsPromise;
    },

    /**
     * Legacy probe for older Jellyfin 10.xx plugin versions without WebClientSettings.
     * @param {Object} api - Plugin API client
     * @returns {Promise<boolean>} True if any legacy endpoint succeeded
     */
    async _checkAwardsCapabilityLegacy(api) {
        let legacyAvailable = false;
        try {
            const pluginId = 'ab96f8b5-45ef-44be-81d6-99bc01e26b9d';
            const config = await api.serverPlugins.call(`/Plugins/${pluginId}/Configuration`);

            if (config && config.EnableWebAwardBadges === false) {
                this._awardsEnabledOnServer = false;
                this.log.info('Awards are disabled in server plugin configuration. Skipping awards integration.');
            } else {
                this._awardsEnabledOnServer = true;
            }
            legacyAvailable = true;
        } catch (e) {
            // Configuration endpoint might be 403 (non-admin) or 404/405.
            // Try AwardsDefinitions endpoint.
            try {
                await api.serverPlugins.call('/Plugins/MdbListRatings/AwardsDefinitions');
                this._awardsEnabledOnServer = true;
                legacyAvailable = true;
            } catch (err) {
                this._awardsEnabledOnServer = false;
                this.log.info(
                    `Server-side Awards API not found or unsupported (HTTP ${err?.status || 'err'}). Awards will not be loaded.`
                );
                legacyAvailable = false;
            }
        }
        return legacyAvailable;
    },

    /**
     * Public method to fetch ratings and awards for a specific item.
     * Used by external components like the Hero Carousel.
     *
     * @param {string} itemId - Jellyfin item ID
     * @param {string} [imdbId] - Optional IMDb ID if already known
     * @param {boolean} [includeAwards=true] - Whether to fetch awards metadata
     * @param {Object} [item] - The Jellyfin item, if the caller has it (saves fetching it for rating links)
     * @returns {Promise<{ ratings: Array, badges: Array, features: Object|null, settings: Object, imdbId: string, context: Object }|null>}
     */
    async getItemMetadata(itemId, imdbId = null, includeAwards = true, item = null) {
        // Fast no-op if the server plugin endpoints were marked unavailable
        if (this._isServerAvailable === false) {
            return null;
        }

        try {
            // Ensure server settings are loaded first so filtering can be applied
            const settings = await this.getSettings();

            // Re-check availability in case initial probe resolved while waiting
            if (this._isServerAvailable === false) {
                return null;
            }

            // 1. Try to get IDs, ratings, and features from MDBList cache
            let data = null;
            try {
                data = await this.api.serverPlugins.call(`/Plugins/MdbListRatings/CachedByItemId?itemId=${itemId}`);
            } catch (cacheErr) {
                const status = cacheErr?.status;
                // If endpoint returns 404, 405, or 403, server plugin route is missing or incompatible
                if (status === 404 || status === 405 || status === 403) {
                    this._isServerAvailable = false;
                    this.log.warn(
                        `MDBList CachedByItemId failed (HTTP ${status}). Marking server capability unavailable for this session.`
                    );
                    try {
                        storage.setItem('serverPlugin:available:mdblist-ratings', 'false');
                    } catch (_) {}
                }
                return null;
            }

            // 2. Filter and order ratings strictly according to user settings & deduplicate
            const rawRatings = data && data.hasCache ? data.ratings || [] : [];
            const filteredRatings = filterAndOrderRatings(rawRatings, settings);

            // 3. Resolve IMDb and TMDb identifiers for awards and deep-link navigation
            const cachedIds = {
                imdb: data?.ids?.imdb || data?.ids?.Imdb || null,
                tmdb: data?.ids?.tmdb || data?.ids?.Tmdb || null
            };
            let finalImdbId = imdbId || cachedIds.imdb;
            let itemInfo = item && item.Id === itemId ? item : null;

            // Determine if full item info from Jellyfin is required. Rating links always need it:
            // the item type decides between movie and TV pages (see buildLinkContext).
            const awardsAllowed = includeAwards && settings.awards.enabled && this._awardsEnabledOnServer !== false;
            const needsItemInfo = !itemInfo && ((!finalImdbId && awardsAllowed) || settings.clickable);

            if (needsItemInfo) {
                try {
                    itemInfo = await this.api.getItem(itemId);
                } catch (e) {
                    this.log.warn('Could not fetch item info from Jellyfin for metadata request:', e);
                }
            }
            if (!finalImdbId && itemInfo) {
                finalImdbId = itemInfo.ProviderIds?.Imdb || itemInfo.ProviderIds?.imdb || null;
            }

            // 4. Fetch awards if allowed and user wants awards
            let awards = null;
            const userWantsAwards = storage.getItem('pref:showMdbAwards') !== 'false';
            if (awardsAllowed && finalImdbId && userWantsAwards) {
                try {
                    const awardsData = await this.api.serverPlugins.call(
                        `/Plugins/MdbListRatings/AwardsByImdb?imdbId=${finalImdbId}`
                    );
                    if (awardsData && awardsData.hasAwards && Array.isArray(awardsData.badges)) {
                        let badges = awardsData.badges;
                        // Filter by configured award keys if restricted in settings
                        if (settings.awards.keys.length > 0) {
                            badges = badges.filter((b) => {
                                const key = String(b.key || b.Key || '').toLowerCase();
                                return settings.awards.keys.includes(key);
                            });
                        }
                        awards = badges;
                    }
                } catch (e) {
                    this.log.debug(`Awards fetch skipped or failed for ${finalImdbId}`);
                }
            }

            // Assemble structured metadata context for external provider page resolution
            const context = buildLinkContext(itemInfo, cachedIds);

            return {
                ratings: filteredRatings,
                badges: awards || [],
                features: data?.whatsonFeatures || data?.whatson_features || null,
                settings,
                imdbId: finalImdbId,
                context
            };
        } catch (err) {
            this.log.warn(`MDBList Plugin metadata fetch failed for ${itemId}:`, err);
            return { ratings: [], badges: [], features: null, settings: this._settings, imdbId, context: null };
        }
    },

    async onPageLoad(pageId, pageEl, api) {
        if (pageId !== 'details') return;

        // Extract itemId from the route hash (#/details/12345)
        const match = window.location.hash.match(/#\/details\/([a-zA-Z0-9-]+)/);
        if (!match) return;

        const itemId = match[1];

        try {
            // Use the public method to get metadata
            const userWantsAwards = storage.getItem('pref:showMdbAwards') !== 'false';
            const metadata = await this.getItemMetadata(itemId, null, userWantsAwards);
            if (!metadata) {
                // Server plugin unavailable/incompatible — nothing to render
                return;
            }

            const tryRender = () => {
                const metaRow = pageEl.querySelector('.details-meta-row');
                if (!metaRow) return false;

                // Render Ratings Row (Respect Score Visibility / Mystery Mode)
                try {
                    const item = api.getCurrentItem();
                    if (metadata.ratings && metadata.ratings.length > 0 && shouldShowScore(item)) {
                        this._renderRatingsRow(
                            pageEl,
                            metadata.ratings,
                            metadata.features,
                            metadata.settings,
                            metadata.context
                        );
                    }

                    // Render Awards Row
                    if (metadata.badges && metadata.badges.length > 0) {
                        this._renderAwardsRow(pageEl, metadata.badges);
                    }
                } catch (renderErr) {
                    this.log.warn('MDBList metadata render failed:', renderErr);
                }
                return true;
            };

            if (!tryRender()) {
                this._observer = new MutationObserver((mutations, obs) => {
                    if (tryRender()) {
                        obs.disconnect();
                        this._observer = null;
                    }
                });
                this._observer.observe(pageEl, { childList: true, subtree: true });
            }
        } catch (err) {
            this.log.warn('MDBList PageLoad interaction failed:', err);
        }
    },

    onPageUnload(pageId, api) {
        if (pageId === 'details') {
            if (this._observer) {
                this._observer.disconnect();
                this._observer = null;
            }
            // Rows are in the page lifecycle, so they'll be destroyed with the page
        }
    },

    async _fetchAndRenderAwards(pageEl, imdbId, retryCount = 0) {
        // Skip if awards or the server plugin are explicitly disabled or unsupported on the server, or locally
        const userWantsAwards = storage.getItem('pref:showMdbAwards') !== 'false';
        if (this._isServerAvailable === false || this._awardsEnabledOnServer === false || !userWantsAwards) {
            return;
        }

        try {
            // Wait for DOM and server stability
            const delay = retryCount === 0 ? 800 : 3000;
            await new Promise((r) => setTimeout(r, delay));

            this.log.info(`Fetch Awards attempt ${retryCount + 1}/2 for ${imdbId}`);
            const data = await this.api.serverPlugins.call(`/Plugins/MdbListRatings/AwardsByImdb?imdbId=${imdbId}`);

            if (data && data.hasAwards && data.badges && data.badges.length > 0) {
                this._renderAwardsRow(pageEl, data.badges);
            } else if (retryCount < 1) {
                // Total 2 attempts
                this._fetchAndRenderAwards(pageEl, imdbId, retryCount + 1);
            }
        } catch (err) {
            const status = err?.status;
            if (status === 404 || status === 405 || status === 403) {
                this._awardsEnabledOnServer = false;
            }
            this.log.warn('Awards fetch failed:', err);
        }
    },

    /**
     * Renders all resolved ratings on the Details page.
     *
     * @param {HTMLElement} pageEl - Container page element
     * @param {Array} ratings - Array of rating objects
     * @param {Object} [features] - Extra metadata features (e.g. IMDb Top 250)
     * @param {Object} [settings] - Server WebClientSettings configuration
     * @param {Object} [context] - Media context for deep link resolution
     */
    _renderRatingsRow(pageEl, ratings, features = null, settings = null, context = null) {
        const metaRow = pageEl.querySelector('.details-meta-row');
        if (!metaRow) return;

        // Hide default standard ratings (star and tomato)
        const defaultStar = metaRow.querySelector('.meta-star');
        if (defaultStar) defaultStar.style.display = 'none';
        const defaultTomato = metaRow.querySelector('.meta-tomato');
        if (defaultTomato) defaultTomato.style.display = 'none';

        // Check if our row already exists to prevent duplicates
        if (pageEl.querySelector('.mdblist-ratings-row')) return;

        // Base URL for plugin assets
        const assetBase = `${this.api.serverUrl}/Plugins/MdbListRatings/Assets/`;
        const activeSettings = settings || this._settings;
        const isClickable = Boolean(activeSettings && activeSettings.clickable === true);

        // Build items
        let html = '<div class="mdblist-ratings-row" tabindex="-1">';

        for (const rating of ratings) {
            // Resolve formatted provider info using centralized formatter with settings
            const provider = getMdbProviderInfo(
                rating.source || rating.Source,
                rating.value !== undefined ? rating.value : rating.Value,
                rating.score !== undefined ? rating.score : rating.Score,
                features,
                activeSettings
            );

            // Skip if formatting failed
            if (!provider || !provider.formattedText) continue;

            // Determine if we use an <img> or an emoji fallback
            let iconHtml = '';
            if (provider.assetName) {
                const iconUrl = `${assetBase}${provider.assetName}`;
                // Include onerror handler to fall back to a clean star emoji if the server lacks the asset (e.g. older 10.xx plugin)
                iconHtml = `<img src="${iconUrl}" class="mdblist-rating-icon" alt="${provider.displayName}" onerror="this.onerror=null;this.parentElement.innerHTML='<span class=\\'mdblist-rating-icon star-emoji\\'>⭐</span>';" />`;
            } else {
                iconHtml = `<span class="mdblist-rating-icon star-emoji">⭐</span>`;
            }

            // Construct visual presentation elements (provider badge icon and tabular score value)
            const itemInnerHtml = `
                <span class="provider-icon ${provider.className}">
                    ${iconHtml}
                </span>
                <span class="mdblist-value">${provider.formattedText}</span>
            `;

            // If server clickable option is active, resolve destination hyperlink
            // Both icon and score value are unified into 1 clickable entry for mouse users
            const href = isClickable ? buildProviderHref(rating.source || rating.Source, rating, context) : null;

            if (href) {
                html += `
                    <div class="mdblist-item" title="${provider.displayName}: ${provider.formattedText}">
                        <a href="${href}" class="mdblist-rating-link" target="_blank" rel="noopener noreferrer" tabindex="-1" aria-label="${provider.displayName}: ${provider.formattedText}">
                            ${itemInnerHtml}
                        </a>
                    </div>
                `;
            } else {
                html += `
                    <div class="mdblist-item" title="${provider.displayName}: ${provider.formattedText}">
                        ${itemInnerHtml}
                    </div>
                `;
            }
        }

        html += '</div>';

        // Inject below techRow if present, otherwise below metaRow
        const techRow = pageEl.querySelector('.details-tech-row');
        const targetRow = techRow || metaRow;
        targetRow.insertAdjacentHTML('afterend', html);

        const row = pageEl.querySelector('.mdblist-ratings-row');
        if (row) {
            // Wire mouse-click event delegation for external rating provider links
            if (isClickable) {
                row.addEventListener('click', (e) => {
                    const link = e.target.closest('.mdblist-rating-link');
                    if (!link) return;

                    // Strictly intercept mouse click to prevent D-pad remote focus or card bubble
                    e.preventDefault();
                    e.stopPropagation();

                    const targetUrl = link.getAttribute('href');
                    if (targetUrl) {
                        openExternalUrl(targetUrl);
                    }
                });
            }

            // Add subtle entrance animation with spring curve
            requestAnimationFrame(() => {
                row.classList.add('visible');
            });
        }
    },

    /**
     * Backward-compatible helper method pointing to shared formatter.
     */
    _getProviderInfo(source, value, score = null) {
        return getMdbProviderInfo(source, value, score);
    },

    _renderAwardsRow(pageEl, badges) {
        if (pageEl.querySelector('.mdblist-awards-row')) return;

        const metaRow = pageEl.querySelector('.details-meta-row');
        if (!metaRow) return;

        const ratingsRow = pageEl.querySelector('.mdblist-ratings-row');
        const assetBase = `${this.api.serverUrl}/Plugins/MdbListRatings/Assets/`;
        let html = '<div class="mdblist-awards-row" tabindex="-1">';

        for (const badge of badges) {
            const iconUrl = `${assetBase}${badge.iconFile || badge.IconFile}`;
            const name = badge.name || badge.Name;
            const tooltip = badge.tooltip || badge.Tooltip || name;

            html += `
                <div class="award-item" title="${tooltip}">
                    <div class="award-icon icon-${badge.key || badge.Key}">
                        <img src="${iconUrl}" class="mdblist-award-icon" alt="${name}" />
                    </div>
                </div>
            `;
        }

        html += '</div>';

        // Inject below ratings row if present, otherwise techRow if present, otherwise metaRow
        const techRow = pageEl.querySelector('.details-tech-row');
        const targetRow = ratingsRow || techRow || metaRow;
        targetRow.insertAdjacentHTML('afterend', html);

        // Entrance animation
        requestAnimationFrame(() => {
            const row = pageEl.querySelector('.mdblist-awards-row');
            if (row) row.classList.add('visible');
        });
    }
};
