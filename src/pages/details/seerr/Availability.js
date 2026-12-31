import { findCatalogMatch } from '../../../core/MediaActions.js';
import { api } from '../../../api/ApiClient.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { TrailerPlayer } from '../../../components/TrailerPlayer.js';
import { PlayerSettings } from '../../../utils/PlayerSettings.js';
import { themeSongPlayer } from '../../../utils/ThemeSongPlayer.js';
import { logger } from '../../../utils/Logger.js';

const log = logger.create('SeerrDetailsPage');

export const Availability = {
    async _checkJellyfinMediaAvailability(mediaType, tmdbId) {
        let jfId = this._item ? this._item._jellyfinMediaId : null;

        // Seerr's serviceId/externalServiceId is NOT guaranteed to be a valid
        // Jellyfin item id. When it is stale (or a Seerr-internal media id), the
        // player navigates to /player/<badId> and Jellyfin answers
        // "GET /Items/<badId> -> 400 The value '<badId>' is not valid", which the
        // UI shows as "Playback Error / HTTP 400". Validate before trusting it.
        if (jfId) {
            try {
                const probe = await api.getItem(jfId);
                if (!probe || !probe.Id) jfId = null;
            } catch (e) {
                log.warn('Seerr media id is not a valid Jellyfin item, resolving by TMDB id instead:', jfId, e);
                jfId = null;
            }
        }

        if (this._isDestroyed) return;
        if (!jfId) {
            try {
                const exact = await findCatalogMatch({ mediaType, tmdbId });
                jfId = exact?.Id;
            } catch (e) {
                log.debug('Jellyfin media lookup failed for tmdb ID', tmdbId, e);
            }
        }

        if (this._isDestroyed) return;
        if (!jfId && this._item && this._item.Name) {
            try {
                const searchRaw = await api.getItems({
                    Recursive: true,
                    IncludeItemTypes: mediaType === 'tv' ? 'Series' : 'Movie',
                    SearchTerm: this._item.Name,
                    Fields: 'ProviderIds,ProductionYear',
                    Limit: 10
                });
                if (this._isDestroyed) return;
                const searchRes = searchRaw?.Items || (Array.isArray(searchRaw) ? searchRaw : []);
                if (searchRes.length > 0) {
                    const match = searchRes.find((item) => {
                        const tmdbVal = item.ProviderIds?.Tmdb || item.ProviderIds?.tmdb;
                        const tmdbMatch = tmdbVal && String(tmdbVal) === String(tmdbId);
                        const yearMatch =
                            !this._item.ProductionYear || item.ProductionYear === this._item.ProductionYear;
                        return tmdbMatch || yearMatch;
                    });
                    if (match) jfId = match.Id;
                }
            } catch (e) {
                log.debug('Jellyfin fallback title search failed', e);
            }
        }

        if (jfId && !this._isDestroyed) {
            this._jellyfinMediaId = jfId;
            this._updatePlayButton();
            this._registerFocus();
        }
    },

    _updatePlayButton() {
        const playBtn = this.$('.seerr-play-btn');
        const jellyfinBtn = this.$('.seerr-jellyfin-btn');
        if (!playBtn) return;

        const isAvailable = !!this._jellyfinMediaId;

        // Play button — shown whenever the Jellyfin media ID is resolved
        playBtn.classList.toggle('hidden', !isAvailable);
        playBtn.tabIndex = isAvailable ? 0 : -1;

        const showJellyfinBtn = isAvailable;
        if (jellyfinBtn) {
            jellyfinBtn.classList.toggle('hidden', !showJellyfinBtn);
            jellyfinBtn.tabIndex = showJellyfinBtn ? 0 : -1;
        }

        focusManager.invalidateCache('seerr-details-actions');
    },

    _updateTrailerButton() {
        const trailerBtn = this.$('.seerr-trailer-btn');
        if (!trailerBtn) return;
        const hasTrailers =
            this._item && Array.isArray(this._item.RemoteTrailers) && this._item.RemoteTrailers.length > 0;
        trailerBtn.classList.toggle('hidden', !hasTrailers);
        trailerBtn.tabIndex = hasTrailers ? 0 : -1;
    },

    _showRemoteTrailerPlayer() {
        themeSongPlayer.stopInstant();
        const mode = PlayerSettings.get('trailerPlaybackMode');
        const trailers = (this._item && this._item.RemoteTrailers) || [];
        if (!trailers.length) return;

        if (mode === 'external') {
            TrailerPlayer.launchExternal(trailers, this);
        } else if (mode === 'internal_iframe') {
            TrailerPlayer.showLegacy(trailers, this);
        } else {
            TrailerPlayer.show(trailers, this);
        }
    }
};
