/**
 * ============================================================================
 * Litefin - JellyfinHelper Discovery Client
 * ============================================================================
 * Communicates with the JellyfinHelper server plugin's user-facing Discovery
 * endpoints under /JellyfinHelper/Discovery/My.
 *
 * All endpoints use standard Jellyfin user authentication ([Authorize]) and
 * work for both admin and non-admin accounts when user access is enabled on
 * the server.
 * ============================================================================
 */

import { api } from './ApiClient.js';
import { auth } from './AuthManager.js';
import { tmdbImage, tmdbUrl } from './seerrNormalize.js';
import { eventBus } from '../core/EventBus.js';
import { logger } from '../utils/Logger.js';

const log = logger.create('JellyfinHelperClient');

const DISCOVERY_BASE = '/JellyfinHelper/Discovery/My';
// A cold Helper feed may score candidates and wait for upstream Trakt data.
const TRAKT_FEED_TIMEOUT = 120000;

// Reason keys whose localized text embeds a {0} anchor (person, genre, studio, franchise)
const REASON_TEMPLATES = {
    reasonPersonNamed: 'Featuring {0}',
    reasonGenre: 'Because you enjoy {0}',
    reasonFranchiseNamed: 'More from the {0} collection',
    reasonStudioNamed: 'From {0}'
};

// Reason keys that render as a plain localized phrase with no anchor
const REASON_PHRASES = {
    reasonTrending: 'Trending - new and highly rated',
    reasonPopular: 'Popular and highly rated',
    reasonHighlyRated: 'Highly rated',
    reasonPopularAmongViewers: 'Popular with other viewers',
    reasonFranchise: 'From a franchise you follow',
    reasonCollectionContinuation: 'Because you like this collection',
    reasonDefault: 'Recommended for you'
};

/**
 * Normalize a single DiscoveryRecommendation payload from PascalCase or camelCase
 * into a consistent camelCase shape for Litefin components.
 * @param {Object} raw
 * @returns {Object}
 */
function normalizeRecommendation(raw) {
    if (!raw || typeof raw !== 'object') return null;

    const tmdbId = Number(raw.TmdbId ?? raw.tmdbId ?? 0);
    const mediaTypeRaw = raw.MediaType ?? raw.mediaType ?? 'movie';
    const mediaType = String(mediaTypeRaw).trim().toLowerCase() === 'tv' ? 'tv' : 'movie';

    return {
        tmdbId,
        mediaType,
        title: raw.Title ?? raw.title ?? '',
        year: raw.Year ?? raw.year ?? null,
        reason: raw.Reason ?? raw.reason ?? '',
        reasonKey: raw.ReasonKey ?? raw.reasonKey ?? '',
        relatedInfo: raw.RelatedInfo ?? raw.relatedInfo ?? null,
        genres: Array.isArray(raw.Genres ?? raw.genres) ? (raw.Genres ?? raw.genres) : [],
        posterPath: raw.PosterPath ?? raw.posterPath ?? null,
        overview: raw.Overview ?? raw.overview ?? '',
        alreadyRequested: Boolean(raw.AlreadyRequested ?? raw.alreadyRequested),
        availabilityVerified: Boolean(raw.AvailabilityVerified ?? raw.availabilityVerified),
        isPersonalized: raw.IsPersonalized ?? raw.isPersonalized ?? true,
        traktSlug: raw.TraktSlug ?? raw.traktSlug ?? null
    };
}

/**
 * Normalize a DiscoveryResult envelope returned by For You, Trakt, or Trakt Trending.
 * @param {Object|null} raw
 * @returns {Object|null}
 */
function normalizeDiscoveryResult(raw) {
    if (!raw || typeof raw !== 'object') return null;

    const rawItems = raw.Recommendations ?? raw.recommendations ?? [];
    const recommendations = Array.isArray(rawItems)
        ? rawItems.map(normalizeRecommendation).filter(Boolean)
        : [];

    return {
        userId: raw.UserId ?? raw.userId ?? null,
        recommendations,
        generatedAt: raw.GeneratedAt ?? raw.generatedAt ?? null,
        deliveryId: raw.DeliveryId ?? raw.deliveryId ?? null,
        deliveryExpiresAtUtc: raw.DeliveryExpiresAtUtc ?? raw.deliveryExpiresAtUtc ?? null,
        ownPoolItemKeys: raw.OwnPoolItemKeys ?? raw.ownPoolItemKeys ?? null
    };
}

class JellyfinHelperClient {
    constructor() {
        // Session-scoped availability cache tied to serverUrl + userId
        this._status = null;
        this._statusPromise = null;

        // Cached JellyfinHelper server translations for reason keys (e.g. reasonHighlyRated)
        this._translations = null;
        this._translationsPromise = null;

        // Track deliveries whose impressions were already reported to avoid duplicate POSTs
        this._reportedDeliveries = new Set();

        // Short-lived feed cache & in-flight promise deduplication for For You / Trakt tabs
        this._feedCache = new Map();
        this._feedInFlight = new Map();
        this._feedCacheTtlMs = 5 * 60 * 1000;

        // Clear cached state whenever authentication session changes
        eventBus.on('auth:logout', () => this.reset());
        eventBus.on('auth:login', () => this.reset());
    }

    /**
     * Reset all cached availability and impression tracking state.
     */
    reset() {
        this._status = null;
        this._statusPromise = null;
        this._translations = null;
        this._translationsPromise = null;
        this._reportedDeliveries.clear();
        this.invalidateFeedCache();
    }

    /**
     * Invalidate cached discovery feeds (e.g. after Request or Dismiss mutates the pool).
     */
    invalidateFeedCache() {
        this._feedCache.clear();
        this._feedInFlight.clear();
    }

    /**
     * Check whether the cached status matches the active server and user session.
     * @returns {Object|null}
     * @private
     */
    _currentStatus() {
        if (!this._status) return null;
        const currentUserId = api._userId || null;
        if (this._status.serverUrl !== api.serverUrl || this._status.userId !== currentUserId) {
            return null;
        }
        return this._status;
    }

    /**
     * Probe /JellyfinHelper/Discovery/My to determine whether JellyfinHelper is
     * installed and user Discovery access is enabled for the current user.
     *
     * Distinguishes:
     *   - 200: available = true, userAccessEnabled = true
     *   - 403: plugin installed, but user access is disabled by admin (available = false)
     *   - 404: plugin not installed (available = false)
     *
     * @returns {Promise<{ available: boolean, userAccessEnabled: boolean, initialData?: Object|null }>}
     */
    async checkAvailability() {
        if (!auth.isAuthenticated() || !api.serverUrl) {
            return { available: false, userAccessEnabled: false };
        }

        const cached = this._currentStatus();
        if (cached) return cached;

        if (this._statusPromise) return this._statusPromise;

        const serverUrl = api.serverUrl;
        const userId = api._userId || null;

        this._statusPromise = (async () => {
            try {
                const raw = await api.get(DISCOVERY_BASE);
                const status = {
                    available: true,
                    userAccessEnabled: true,
                    serverUrl,
                    userId,
                    initialData: normalizeDiscoveryResult(raw)
                };
                this._status = status;
                eventBus.emit('jellyfinHelper:statusResolved', status);
                return status;
            } catch (err) {
                const httpStatus = err?.status;
                if (httpStatus === 403) {
                    // Plugin is installed, but Discovery user access is disabled by admin
                    log.info('JellyfinHelper Discovery user access is disabled (403)');
                    const status = { available: false, userAccessEnabled: false, serverUrl, userId };
                    this._status = status;
                    eventBus.emit('jellyfinHelper:statusResolved', status);
                    return status;
                }

                if (httpStatus === 404) {
                    log.debug('JellyfinHelper plugin not detected on server (404)');
                } else {
                    log.warn('JellyfinHelper availability probe failed', err?.message || err);
                }

                const status = { available: false, userAccessEnabled: false, serverUrl, userId };
                this._status = status;
                eventBus.emit('jellyfinHelper:statusResolved', status);
                return status;
            } finally {
                this._statusPromise = null;
            }
        })();

        return this._statusPromise;
    }

    /**
     * Convenience helper returning true only when Discovery is accessible for the current user.
     * @returns {Promise<boolean>}
     */
    async isAvailable() {
        const status = await this.checkAvailability();
        return Boolean(status?.available && status?.userAccessEnabled);
    }

    /**
     * Execute a feed fetcher with in-flight deduplication and 5-minute response caching.
     * @param {string} key
     * @param {() => Promise<any>} fetcher
     * @returns {Promise<any>}
     * @private
     */
    async _fetchFeedCached(key, fetcher) {
        const cached = this._feedCache.get(key);
        if (cached && Date.now() - cached.cachedAt < this._feedCacheTtlMs) {
            return cached.data;
        }

        if (this._feedInFlight.has(key)) {
            return this._feedInFlight.get(key);
        }

        const promise = Promise.resolve()
            .then(fetcher)
            .then((data) => {
                if (this._feedInFlight.get(key) === promise) {
                    this._feedCache.set(key, { data, cachedAt: Date.now() });
                }
                return data;
            })
            .finally(() => {
                if (this._feedInFlight.get(key) === promise) {
                    this._feedInFlight.delete(key);
                }
            });

        this._feedInFlight.set(key, promise);
        return promise;
    }

    /**
     * Fetch personalized "For You" Seerr Discovery recommendations.
     * @returns {Promise<Object|null>}
     */
    async getForYou() {
        return this._fetchFeedCached('for-you', async () => {
            const raw = await api.get(DISCOVERY_BASE);
            return normalizeDiscoveryResult(raw);
        });
    }

    /**
     * Fetch personal Trakt recommendations for the current user.
     * Returns { linked: boolean, result: Object|null, disabled?: boolean }.
     * @returns {Promise<{ linked: boolean, result: Object|null, disabled?: boolean }>}
     */
    async getTraktPersonal() {
        return this._fetchFeedCached('trakt', async () => {
            try {
                const raw = await api.get(`${DISCOVERY_BASE}/Trakt`, null, { timeout: TRAKT_FEED_TIMEOUT });
                return {
                    linked: Boolean(raw?.Linked ?? raw?.linked),
                    result: normalizeDiscoveryResult(raw?.Result ?? raw?.result ?? null),
                    disabled: false
                };
            } catch (err) {
                if (err?.status === 403) {
                    const msg = String(err?.message || '').toLowerCase();
                    // Only treat 403 as "Trakt disabled" when Discovery itself is enabled;
                    // if Discovery user access is disabled globally, propagate the 403.
                    if (msg.includes('user access is disabled')) {
                        throw err;
                    }
                    return { linked: false, result: null, disabled: true };
                }
                throw err;
            }
        });
    }

    /**
     * Fetch global Trakt Trending recommendations scored for the current user.
     * Returns { result: Object|null, disabled?: boolean }.
     * @returns {Promise<{ result: Object|null, disabled?: boolean }>}
     */
    async getTraktTrending() {
        return this._fetchFeedCached('trakt-trending', async () => {
            try {
                const raw = await api.get(`${DISCOVERY_BASE}/Trakt/Trending`, null, {
                    timeout: TRAKT_FEED_TIMEOUT
                });
                return {
                    result: normalizeDiscoveryResult(raw),
                    disabled: false
                };
            } catch (err) {
                if (err?.status === 403) {
                    const msg = String(err?.message || '').toLowerCase();
                    if (msg.includes('user access is disabled')) {
                        throw err;
                    }
                    return { result: null, disabled: true };
                }
                throw err;
            }
        });
    }

    /**
     * Record impressions for visible cards in a delivered batch so JellyfinHelper's
     * recommendation feedback loop can learn from shown items.
     * @param {string} deliveryId
     * @param {Array<{ tmdbId: number, mediaType: string }>} items
     * @returns {Promise<void>}
     */
    async recordImpressions(deliveryId, items) {
        if (!deliveryId || !Array.isArray(items) || items.length === 0) return;
        if (this._reportedDeliveries.has(deliveryId)) return;

        // Server enforces 1..20 items per impression request
        const payloadItems = items
            .filter((item) => item && item.tmdbId > 0)
            .slice(0, 20)
            .map((item) => ({
                TmdbId: item.tmdbId,
                MediaType: item.mediaType === 'tv' ? 'tv' : 'movie'
            }));

        if (payloadItems.length === 0) return;

        this._reportedDeliveries.add(deliveryId);
        try {
            await api.post(`${DISCOVERY_BASE}/Impressions`, {
                DeliveryId: deliveryId,
                Items: payloadItems
            });
        } catch (err) {
            // Best-effort telemetry; remove from dedup set so a later render can retry if needed
            this._reportedDeliveries.delete(deliveryId);
            log.debug('Failed to record discovery impressions', err?.message || err);
        }
    }

    /**
     * Fetch the current user's Seerr request permissions and allowed quality profiles.
     * @param {'radarr'|'sonarr'} serviceType
     * @param {'movie'|'tv'} mediaType
     * @returns {Promise<Object>}
     */
    async getRequestPermissions(serviceType, mediaType) {
        const raw = await api.get(
            `${DISCOVERY_BASE}/RequestPermissions/${encodeURIComponent(serviceType)}?mediaType=${encodeURIComponent(mediaType)}`
        );
        const profilesRaw = raw?.Profiles ?? raw?.profiles ?? [];
        return {
            canRequest: Boolean(raw?.CanRequest ?? raw?.canRequest),
            canSelectQualityProfile: Boolean(raw?.CanSelectQualityProfile ?? raw?.canSelectQualityProfile),
            deniedReason: raw?.DeniedReason ?? raw?.deniedReason ?? null,
            isTransient: Boolean(raw?.IsTransient ?? raw?.isTransient),
            profiles: Array.isArray(profilesRaw)
                ? profilesRaw.map((p) => ({
                      serverId: p.ServerId ?? p.serverId ?? 0,
                      serverName: p.ServerName ?? p.serverName ?? '',
                      profileId: p.ProfileId ?? p.profileId ?? 0,
                      profileName: p.ProfileName ?? p.profileName ?? '',
                      isDefault: Boolean(p.IsDefault ?? p.isDefault),
                      rootFolder: p.RootFolder ?? p.rootFolder ?? ''
                  }))
                : []
        };
    }

    /**
     * Fetch configured Radarr/Sonarr service info if the user has request permission.
     * @param {'radarr'|'sonarr'} serviceType
     * @returns {Promise<Array>}
     */
    async getServices(serviceType) {
        return api.get(`${DISCOVERY_BASE}/Services/${encodeURIComponent(serviceType)}`);
    }

    /**
     * Submit a media request through JellyfinHelper's user-scoped Seerr proxy.
     * @param {Object} params
     * @param {string|null} [params.deliveryId]
     * @param {number} params.tmdbId
     * @param {'movie'|'tv'} params.mediaType
     * @param {number|null} [params.serverId]
     * @param {number|null} [params.profileId]
     * @param {string|null} [params.rootFolder]
     * @returns {Promise<{ success: boolean, alreadyRequested: boolean, message: string }>}
     */
    async submitRequest({ deliveryId, tmdbId, mediaType, serverId = null, profileId = null, rootFolder = null }) {
        const body = {
            TmdbId: tmdbId,
            MediaType: mediaType === 'tv' ? 'tv' : 'movie'
        };
        if (deliveryId) body.DeliveryId = deliveryId;
        if (serverId !== null && serverId !== undefined) body.ServerId = serverId;
        if (profileId !== null && profileId !== undefined) body.ProfileId = profileId;
        if (rootFolder) body.RootFolder = rootFolder;

        const raw = await api.post(`${DISCOVERY_BASE}/Request`, body);
        this.invalidateFeedCache();
        return {
            success: Boolean(raw?.Success ?? raw?.success),
            alreadyRequested: Boolean(raw?.AlreadyRequested ?? raw?.alreadyRequested),
            message: raw?.Message ?? raw?.message ?? ''
        };
    }

    /**
     * Dismiss a recommendation so it is excluded from future pools and replaced by backfill.
     * @param {Object} params
     * @param {string|null} [params.deliveryId]
     * @param {number} params.tmdbId
     * @param {'movie'|'tv'} params.mediaType
     * @returns {Promise<{ success: boolean, message: string }>}
     */
    async dismissItem({ deliveryId, tmdbId, mediaType }) {
        const body = {
            TmdbId: tmdbId,
            MediaType: mediaType === 'tv' ? 'tv' : 'movie'
        };
        if (deliveryId) body.DeliveryId = deliveryId;

        const raw = await api.post(`${DISCOVERY_BASE}/Dismiss`, body);
        this.invalidateFeedCache();
        return {
            success: Boolean(raw?.Success ?? raw?.success),
            message: raw?.Message ?? raw?.message ?? ''
        };
    }

    /**
     * Fetch and cache JellyfinHelper's translation dictionary for reason keys.
     * @returns {Promise<Object<string, string>>}
     */
    async getTranslations() {
        if (this._translations) return this._translations;
        if (this._translationsPromise) return this._translationsPromise;

        this._translationsPromise = api
            .get('/JellyfinHelper/Translations')
            .then((data) => {
                this._translations = data && typeof data === 'object' ? data : {};
                return this._translations;
            })
            .catch((err) => {
                log.debug('Failed to fetch JellyfinHelper translations', err?.message || err);
                return {};
            })
            .finally(() => {
                this._translationsPromise = null;
            });

        return this._translationsPromise;
    }

    /**
     * Resolve a recommendation reason key (e.g. 'reasonGenre' + relatedInfo) using
     * JellyfinHelper's translation dictionary, substituting {0} placeholders and
     * falling back cleanly when translations or relatedInfo are absent.
     * @param {string|null} reasonKey
     * @param {string|null} fallbackReason
     * @param {string|null} [relatedInfo]
     * @returns {string}
     */
    resolveReason(reasonKey, fallbackReason, relatedInfo = null) {
        if (!reasonKey && !fallbackReason) return '';
        const dict = this._translations || {};
        const key = reasonKey || '';
        const anchor = relatedInfo ? String(relatedInfo).trim() : '';

        if (anchor && REASON_TEMPLATES[key]) {
            const template = dict[key] || REASON_TEMPLATES[key];
            return template.replace('{0}', anchor);
        }

        if (REASON_PHRASES[key]) {
            return dict[key] || REASON_PHRASES[key];
        }

        if (key && dict[key]) {
            const val = dict[key];
            if (val.includes('{0}')) {
                return anchor ? val.replace('{0}', anchor) : '';
            }
            return val;
        }

        // Fallback for raw "reasonKey: anchor" text or bare "reason*" tokens
        if (fallbackReason && fallbackReason.startsWith('reason')) {
            const sepIndex = fallbackReason.indexOf(': ');
            if (sepIndex !== -1) {
                const rawKey = fallbackReason.slice(0, sepIndex);
                const rawAnchor = fallbackReason.slice(sepIndex + 2);
                return this.resolveReason(rawKey, null, rawAnchor);
            }
            if (dict[fallbackReason]) {
                const val = dict[fallbackReason];
                if (val.includes('{0}')) {
                    return anchor ? val.replace('{0}', anchor) : '';
                }
                return val;
            }
            return REASON_PHRASES[fallbackReason] || '';
        }

        return fallbackReason || '';
    }

    /**
     * Resolve a TMDB poster path into a full image URL.
     * @param {string|null} posterPath
     * @param {string} [size='w342']
     * @returns {string}
     */
    getPosterUrl(posterPath, size = 'w342') {
        if (!posterPath) return '';
        const trimmed = String(posterPath).trim();
        if (/^https?:\/\//i.test(trimmed)) return tmdbImage(trimmed);
        const normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
        return tmdbUrl(size, normalized) || '';
    }
}

export const jellyfinHelper = new JellyfinHelperClient();
export default JellyfinHelperClient;
