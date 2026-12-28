/**
 * ============================================================================
 * Litefin Tizen - ServerPluginClient
 * ============================================================================
 * Detects and communicates with Jellyfin server-side plugins.
 *
 * Detection Strategy (hybrid):
 *   1. Admin users: GET /Plugins returns a full list of installed server plugins.
 *      We cache this for the entire session so we never hit the endpoint again.
 *   2. Non-admin users (403): We fall back to endpoint probing — each known
 *      server plugin registers a "probe" function that calls a characteristic
 *      endpoint for that plugin. A 200/non-404 response = plugin is present.
 *      Probe results are cached per-session once resolved.
 *
 * Usage:
 *   import { serverPluginClient } from './ServerPluginClient.js';
 *   const available = await serverPluginClient.isPluginAvailable('intro-skipper');
 *   const data = await serverPluginClient.call('/Episode/{id}/IntroSkipperSegments');
 * ============================================================================
 */

import { logger } from '../utils/Logger.js';
import { state } from '../core/StateManager.js';

const log = logger.create('ServerPluginClient');

// How many transient probe failures (network error / 5xx) in a row a plugin may
// collect before we stop re-probing it for the rest of the session. A plugin that
// answers with a server error every single time should not be asked again on every
// playback start, while a server that was merely unreachable for a moment still
// recovers on its own well within these attempts.
const MAX_TRANSIENT_PROBE_FAILURES = 3;

// ============================================================================
// Known Probe Registry
// ============================================================================
// Each entry maps a logical plugin ID to a probe function.
// The probe function receives the api client and an optional context object
// (e.g., the current media item for episode-specific probes).
// It should return a truthy value if the plugin is available.
//
// To add support for a new server plugin, just add an entry here.
const KNOWN_PROBES = {
    // Intro Skipper: https://github.com/intro-skipper/intro-skipper
    // In modern Jellyfin (10.10+ / 12.0+) and Intro-Skipper v2, segments mirror
    // directly into Jellyfin's native /MediaSegments API.
    // On legacy servers (<= 10.9), fallback endpoints (/Episode/{id}/Timestamps or
    // /Episode/{id}/IntroTimestamps) are probed if /MediaSegments returns 404.
    'intro-skipper': {
        probeEndpoint: (item) => {
            // Support both episodes and movies
            if (!item || (item.Type !== 'Episode' && item.Type !== 'Movie')) return null;
            return `/MediaSegments/${item.Id}`;
        },
        fallbackProbeEndpoints: (item) => {
            if (!item || item.Type !== 'Episode') return [];
            return [`/Episode/${item.Id}/Timestamps`, `/Episode/${item.Id}/IntroTimestamps`];
        },
        dataEndpoint: (itemId) => `/MediaSegments/${itemId}`
    },

    // Open Subtitles server plugin (subtitle download support)
    'open-subtitles': {
        probeEndpoint: () => `/Plugins`,
        // We detect by checking the full plugin list even for non-admin
        // (this is a fallback — we search for the name in the error body)
        dataEndpoint: (itemId) => `/Items/${itemId}/ExternalIdInfos`
    },

    // Local Intros (Pre-rolls): https://github.com/jellyfin/jellyfin-plugin-intros
    'local-intros': {
        // Core endpoint — exists if intros are supported (virtually always)
        probeEndpoint: (item) => {
            if (!item || !item.Id) return null;
            return `/Users/${serverPluginClient._api?._userId}/Items/${item.Id}/Intros`;
        },
        dataEndpoint: (itemId) => `/Users/${serverPluginClient._api?._userId}/Items/${itemId}/Intros`
    },

    // MDBList Ratings Plugin: https://github.com/jellyfin/jellyfin-plugin-mdblist-ratings
    'mdblist-ratings': {
        probeEndpoint: (item) => {
            if (!item || !item.Id) return null;
            return `/Plugins/MdbListRatings/CachedByItemId?itemId=${item.Id}`;
        },
        dataEndpoint: (itemId) => `/Plugins/MdbListRatings/CachedByItemId?itemId=${itemId}`
    },

    // Home Screen Sections: https://github.com/IAmParadox27/jellyfin-plugin-home-sections
    // /HomeScreen/Meta only needs an authenticated user, so non-admins can probe
    // it at startup without a media item.
    'home-screen-sections': {
        probeEndpoint: () => `/HomeScreen/Meta`,
        noItemRequired: true,
        dataEndpoint: () => `/HomeScreen/Sections`
    },

    // Litefin Companion Server Plugin
    litefin: {
        probeEndpoint: () => `/Litefin/Hero?limit=1`,
        dataEndpoint: () => `/Litefin/Hero`
    },

    // Jellyfin Helper Server Plugin: https://github.com/JellyPlugins/jellyfin-helper
    // /JellyfinHelper/Discovery/My requires only a standard authenticated user token,
    // allowing non-admin clients to probe availability at startup.
    'jellyfin-helper': {
        probeEndpoint: () => `/JellyfinHelper/Discovery/My`,
        noItemRequired: true,
        dataEndpoint: () => `/JellyfinHelper/Discovery/My`
    },

    // X-Ray: https://github.com/jobinlawrance/jellyfin-xray
    // /XRay/Info (since 0.1.10) only needs an authenticated user.
    xray: {
        probeEndpoint: () => `/XRay/Info`,
        noItemRequired: true,
        dataEndpoint: (itemId) => `/XRay/Items/${itemId}`
    }
};

// ============================================================================
// ServerPluginClient Class
// ============================================================================
class ServerPluginClient {
    constructor() {
        // Reference to the litefin ApiClient — set via init()
        this._api = null;

        // ---- Session caches ----

        // Full installed plugin list from GET /Plugins (admin-only).
        // null = not yet fetched or not available (non-admin).
        this._installedPlugins = null;

        // Whether we have already attempted the admin-level GET /Plugins call.
        // Avoids redundant requests once we know the user is not an admin.
        this._adminFetchAttempted = false;

        // Whether GET /Plugins succeeded (user is admin).
        this._isAdmin = false;

        // Per-plugin availability cache:
        // Map<pluginId, { available: boolean, data?: any }>
        this._availabilityCache = new Map();

        // Per-plugin probe promises (prevent duplicate concurrent probes):
        // Map<pluginId, Promise>
        this._pendingProbes = new Map();

        // Consecutive transient probe failures per plugin (network error / 5xx):
        // Map<pluginId, number>. Reset by any definitive answer and by reset().
        this._transientProbeFailures = new Map();
    }

    // ========================================================================
    // Initialization
    // ========================================================================

    /**
     * Initialize the client with a reference to the app's ApiClient.
     * Must be called before any other method.
     * @param {Object} api - The litefin ApiClient singleton
     */
    init(api) {
        this._api = api;
        log.info('ServerPluginClient initialized');
    }

    /**
     * Check if the client has been initialized with an active ApiClient instance.
     * @returns {boolean} True if initialized
     */
    isInitialized() {
        return !!this._api;
    }

    // ========================================================================
    // Public API
    // ========================================================================

    /**
     * Get the full list of installed Jellyfin server plugins.
     * Only works for admin users — returns null for non-admins.
     * Result is cached for the session.
     *
     * @returns {Promise<Array|null>} Array of plugin objects or null if non-admin
     */
    async getInstalledPlugins() {
        // Return cached result if we have already fetched
        if (this._adminFetchAttempted) {
            return this._installedPlugins;
        }

        // If API client is not yet configured, return null gracefully without throwing
        if (!this._api) {
            log.debug('ServerPluginClient: API not yet configured, skipping /Plugins admin check');
            return null;
        }

        // Fast-path: Check if active user is known not to be an administrator
        const userData = state.get('user:data');
        if (userData && userData.Policy && userData.Policy.IsAdministrator === false) {
            log.info('User is not admin (Policy.IsAdministrator=false). Skipping /Plugins check.');
            this._installedPlugins = null;
            this._isAdmin = false;
            return null;
        }

        this._adminFetchAttempted = true;

        try {
            log.debug('Attempting GET /Plugins (admin check)...');
            const plugins = await this._api.get('/Plugins');

            // Success — user is admin, cache the full list
            this._installedPlugins = Array.isArray(plugins) ? plugins : [];
            this._isAdmin = true;

            log.info(`Admin plugin list fetched: ${this._installedPlugins.length} plugins installed`);
            return this._installedPlugins;
        } catch (err) {
            if (err.status === 403 || err.status === 401) {
                // Expected — user is not an admin, fall back to probing
                log.info('User is not admin (403/401). Will use endpoint probing for plugin detection.');
            } else {
                // Unexpected network/server error
                log.warn('GET /Plugins failed with unexpected error:', err.message);
            }

            this._installedPlugins = null;
            this._isAdmin = false;
            return null;
        }
    }

    /**
     * Check whether a specific server plugin is available.
     *
     * Strategy:
     *  1. If we have the admin plugin list, search it by name (case-insensitive).
     *  2. Otherwise, run the per-plugin probe and cache the result.
     *
     * @param {string} pluginId - Logical plugin ID (matches KNOWN_PROBES keys)
     * @param {Object} [item] - Optional media item for context-specific probes
     * @returns {Promise<{ available: boolean, data?: any }>}
     */
    async isPluginAvailable(pluginId, item = null) {
        // Return cached result if already resolved
        if (this._availabilityCache.has(pluginId)) {
            return this._availabilityCache.get(pluginId);
        }

        // Prevent duplicate concurrent probes for the same plugin
        if (this._pendingProbes.has(pluginId)) {
            return this._pendingProbes.get(pluginId);
        }

        const probePromise = this._resolvePluginAvailability(pluginId, item);
        this._pendingProbes.set(pluginId, probePromise);

        try {
            const result = await probePromise;

            // Any definitive answer (available, not installed, forbidden) ends the
            // streak of transient failures for this plugin.
            if (!result?.deferred) {
                this._transientProbeFailures.delete(pluginId);
            }

            this._availabilityCache.set(pluginId, result);
            return result;
        } finally {
            this._pendingProbes.delete(pluginId);
        }
    }

    /**
     * Make a direct call to a server plugin's API endpoint.
     * Thin wrapper around the standard ApiClient for convenience.
     *
     * @param {string} endpoint - Full endpoint path (e.g., '/Episode/{id}/IntroTimestamps/v1')
     * @param {'GET'|'POST'|'PUT'|'DELETE'} [method='GET'] - HTTP method
     * @param {Object} [body] - Request body for POST/PUT
     * @returns {Promise<any>} Response data
     */
    async call(endpoint, method = 'GET', body = null) {
        if (!this._api) {
            throw new Error('ServerPluginClient not initialized. Call init(api) first.');
        }

        switch (method.toUpperCase()) {
            case 'POST':
                return this._api.post(endpoint, body);
            case 'DELETE':
                return this._api.delete(endpoint);
            default:
                return this._api.get(endpoint);
        }
    }

    /**
     * Clear all cached results, forcing fresh probes on next check.
     * Useful when the user logs out or switches servers.
     */
    reset() {
        this._installedPlugins = null;
        this._adminFetchAttempted = false;
        this._isAdmin = false;
        this._availabilityCache.clear();
        this._pendingProbes.clear();
        this._transientProbeFailures.clear();
        log.debug('ServerPluginClient cache cleared');
    }

    // ========================================================================
    // Internal Helpers
    // ========================================================================

    /**
     * Count a consecutive transient probe failure for a plugin.
     * @param {string} pluginId - Logical plugin ID
     * @returns {number} The number of failures in a row, including this one
     * @private
     */
    _countTransientFailure(pluginId) {
        const failures = (this._transientProbeFailures.get(pluginId) || 0) + 1;
        this._transientProbeFailures.set(pluginId, failures);
        return failures;
    }

    /**
     * Resolve plugin availability using whichever strategy is appropriate.
     * @private
     */
    async _resolvePluginAvailability(pluginId, item) {
        // First, try the admin route (fetches once, caches for session)
        const adminList = await this.getInstalledPlugins();

        if (adminList !== null) {
            // We have the full list — do a name search
            return this._checkInAdminList(pluginId, adminList);
        }

        // Non-admin fallback: use endpoint probing
        return this._probeEndpoint(pluginId, item);
    }

    /**
     * Search the admin plugin list for a known plugin by ID mapping.
     * Maps logical plugin IDs (e.g., 'intro-skipper') to known plugin name fragments.
     * @private
     */
    _checkInAdminList(pluginId, adminList) {
        // Map from our logical IDs to the name strings Jellyfin uses for these plugins
        const NAME_MAP = {
            'intro-skipper': ['intro skipper', 'introskipper'],
            'open-subtitles': ['open subtitles', 'opensubtitles'],
            'local-intros': ['local intros', 'localintros'],
            'mdblist-ratings': ['mdblist', 'mdb list', 'mdblist ratings'],
            'home-screen-sections': ['home screen sections', 'homescreensections'],
            'jellyfin-helper': ['jellyfin helper', 'jellyfinhelper'],
            litefin: ['litefin'],
            xray: ['x-ray']
        };

        const namesToCheck = NAME_MAP[pluginId] || [pluginId.toLowerCase()];

        const match = adminList.find((plugin) => {
            const name = (plugin.Name || plugin.name || '').toLowerCase();
            const id = (plugin.Id || plugin.id || '').toLowerCase();
            const matches =
                namesToCheck.some((n) => name.includes(n)) || (pluginId && id.includes(pluginId.toLowerCase()));
            if (!matches) return false;

            // Verify plugin is active and enabled on the Jellyfin server
            const status = (plugin.Status || plugin.status || '').toString().toLowerCase();
            const isExplicitlyDisabled =
                status === 'disabled' ||
                status === 'deleted' ||
                status === 'malfunctioned' ||
                status === 'notsupported' ||
                status === 'superseded';
            return !isExplicitlyDisabled && (!status || status === 'active' || status === 'restart');
        });

        const result = { available: !!match, data: match || null };
        log.debug(
            `Plugin '${pluginId}' ${result.available ? 'FOUND & ACTIVE' : 'NOT FOUND OR DISABLED'} in admin list`
        );
        return result;
    }

    /**
     * Probe a plugin-specific endpoint to check if it exists.
     * A 200 = installed, 404 = not installed, 403 = installed but no access.
     * @private
     */
    async _probeEndpoint(pluginId, item) {
        const probe = KNOWN_PROBES[pluginId];

        if (!probe) {
            // No probe registered for this plugin — we can't detect it without admin access
            log.warn(`No probe registered for plugin '${pluginId}' and user is not admin. Cannot detect.`);
            return { available: false, data: null };
        }

        // Some probes need an item — if not provided, we can't probe yet.
        // Return deferred:true so PluginManager enables the plugin tentatively
        // and re-checks at playback time (when we have a real item).
        if (!item && !probe.noItemRequired) {
            log.debug(`Plugin '${pluginId}' probe requires an item — deferring until playback`);
            return { available: false, deferred: true, data: null };
        }

        const endpoint = probe.probeEndpoint(item);
        if (!endpoint) {
            // Cannot probe with this item, defer
            return { available: false, deferred: true, data: null };
        }

        try {
            log.debug(`Probing endpoint for '${pluginId}': ${endpoint}`);
            const data = await this._api.get(endpoint);

            // 200 response — plugin or media segment provider is installed and accessible
            log.info(`Plugin '${pluginId}' is AVAILABLE (probe succeeded)`);
            return { available: true, data };
        } catch (err) {
            // Check if fallback probe endpoints exist for this plugin (e.g. legacy intro-skipper)
            if (err.status === 404 && typeof probe.fallbackProbeEndpoints === 'function') {
                const fallbacks = probe.fallbackProbeEndpoints(item) || [];
                for (const fallbackEndpoint of fallbacks) {
                    try {
                        log.debug(`Probing fallback endpoint for '${pluginId}': ${fallbackEndpoint}`);
                        const fbData = await this._api.get(fallbackEndpoint);
                        log.info(`Plugin '${pluginId}' is AVAILABLE via fallback probe (${fallbackEndpoint})`);
                        return { available: true, data: fbData };
                    } catch (fbErr) {
                        // 403/401 means route exists on server, just requires auth/permission
                        if (fbErr.status === 403 || fbErr.status === 401) {
                            log.info(`Plugin '${pluginId}' is AVAILABLE but access is restricted (${fbErr.status})`);
                            return { available: true, data: null };
                        }
                    }
                }
            }

            if (err.status === 404) {
                // Endpoint doesn't exist — plugin not installed
                log.info(`Plugin '${pluginId}' is NOT AVAILABLE (404 — not installed)`);
                return { available: false, data: null };
            } else if (err.status === 403 || err.status === 401) {
                // Endpoint exists but we don't have permission — plugin IS installed
                log.info(`Plugin '${pluginId}' is AVAILABLE but access is restricted (${err.status})`);
                return { available: true, data: null };
            } else if (!err.status || err.status >= 500) {
                // Network error or server-side failure (5xx). This may be transient — for example,
                // the server still starting up when the app opened — so mark the probe as deferred
                // and let PluginManager retry at playback instead of disabling the plugin for the session.
                const failures = this._countTransientFailure(pluginId);
                if (failures >= MAX_TRANSIENT_PROBE_FAILURES) {
                    // It failed every time we asked — stop re-probing until the client restarts.
                    // The non-deferred result is cached and PluginManager will not clear it.
                    log.warn(
                        `Plugin '${pluginId}' probe failed ${failures} times in a row — giving up until restart:`,
                        err.message
                    );
                    return { available: false, data: null };
                }
                log.warn(`Plugin '${pluginId}' probe failed with transient error (attempt ${failures}):`, err.message);
                return { available: false, deferred: true, data: null };
            } else {
                // Other unexpected 4xx client error — treat as unavailable for this session
                // rather than re-probing on every playback start.
                log.warn(`Plugin '${pluginId}' probe failed with unexpected status ${err.status}:`, err.message);
                return { available: false, data: null };
            }
        }
    }
}

// Export singleton instance
export const serverPluginClient = new ServerPluginClient();
export default ServerPluginClient;
