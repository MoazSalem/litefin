/**
 * ============================================================================
 * Shared media item actions and cache updates
 * ============================================================================
 */
import { api } from '../api/index.js';
import { eventBus } from './EventBus.js';
import { state } from './StateManager.js';
import { storage } from '../utils/StorageService.js';
import { getPreferredMediaSource } from '../api/DeviceProfile.js';
import { logger } from '../utils/Logger.js';

const log = logger.create('MediaActions');

export function selectedSource(item) {
    const saved = storage.getItem(`mediaSource:${item.Id}`);
    if (saved && item.MediaSources?.some((source) => source.Id === saved)) return saved;
    const preferred = getPreferredMediaSource(item.MediaSources);
    return preferred && preferred !== item.MediaSources?.[0] ? preferred.Id : null;
}

export function selectVersion(itemId, id) {
    storage.setItem(`mediaSource:${itemId}`, id);
    storage.removeItem(`track:audio:${itemId}`);
    storage.removeItem(`track:subtitle:${itemId}`);
}

export function canPlayGhost(item) {
    return (
        item.Type !== 'Photo' &&
        !window.__syncPlayManager?.isEnabled &&
        storage.getItem('pref:hideGhostMode') !== 'true'
    );
}

export function canShuffle(item) {
    return ['Series', 'Season', 'BoxSet', 'Playlist'].includes(item.Type);
}

export async function setPlayed(item, played) {
    const itemId = item.Id;
    if (played) await api.markPlayed(itemId);
    else await api.unmarkPlayed(itemId);
    // Both endpoints clear the resume position, including Reset Progress.
    const userData = { ...item.UserData, Played: played, PlaybackPositionTicks: 0 };
    item.UserData = userData;

    // A manual change supersedes the last stop, including the snapshot
    // Home and Details use while waiting for the server to commit progress.
    state.delete(`playback:lastStopped:${itemId}`);
    if (state.get('playback:lastStopped')?.itemId === itemId) state.delete('playback:lastStopped');
    const stopped = state.get('playback:lastStoppedMap');
    if (stopped?.[itemId]) {
        const remaining = { ...stopped };
        delete remaining[itemId];
        state.set('playback:lastStoppedMap', remaining);
    }

    // 1. Patch library:state:* caches (library page grid items)
    const allState = state.getAll();
    for (const [key, val] of Object.entries(allState)) {
        if (key.startsWith('library:state:') && val?.stateData?.items) {
            const match = val.stateData.items.find(({ Id }) => Id === itemId);
            if (match) match.UserData = { ...match.UserData, ...userData };
        }
    }

    // 2. Patch details:episodes:* caches (season episode lists)
    for (const [key, episodes] of Object.entries(allState)) {
        if (key.startsWith('details:episodes:') && Array.isArray(episodes)) {
            const match = episodes.find((ep) => ep.Id === itemId);
            if (match) match.UserData = { ...match.UserData, ...userData };
        }
    }

    // 3. Delete home:pageCache — row structure depends on server-side filters
    // (e.g. continue watching = PlaybackPositionTicks > 0), so patching individual
    // item UserData isn't enough. Force a full refetch on next HomePage visit.
    state.delete('home:pageCache');

    // 4. Broadcast the change so kept-alive Home/Library instances can patch
    // cards in place and selectively refresh server-filtered rows on resume.
    eventBus.emit('item:userDataChanged', {
        itemId,
        userData: { ...userData },
        seriesId: item?.SeriesId || null,
        seasonId: item?.SeasonId || null,
        type: item?.Type || null
    });
}

export async function parentSeries(item, cached) {
    if (!item) return null;

    // If active item is already a Series, return it immediately
    if (item.Type === 'Series') {
        return item;
    }

    // Only Season and Episode items belong to a parent Series
    if (item.Type !== 'Season' && item.Type !== 'Episode') {
        return null;
    }

    // Determine the series ID from the item metadata
    let seriesId = item.SeriesId;

    // For Season, ParentId in Jellyfin is the series ID
    if (!seriesId && item.Type === 'Season' && item.ParentId) {
        seriesId = item.ParentId;
    }

    // For Episode, if SeriesId is missing, resolve via season parent
    if (!seriesId && item.Type === 'Episode') {
        const seasonId = item.SeasonId || item.ParentId;
        if (seasonId) {
            // Check if season is already in memory cache
            const cachedSeason = state.get(`details:season:${seasonId}`);
            if (cachedSeason?.SeriesId) {
                seriesId = cachedSeason.SeriesId;
            } else {
                try {
                    const seasonItem = await api.getItem(seasonId);
                    if (seasonItem) {
                        state.set(`details:season:${seasonId}`, seasonItem);
                        seriesId = seasonItem.SeriesId || seasonItem.ParentId;
                    }
                } catch (err) {
                    log.warn('Failed to resolve season parent for episode:', err);
                }
            }
        }
    }

    if (!seriesId) return null;

    // Check if parent series is already cached in memory
    let series = cached || state.get(`details:series:${seriesId}`);

    // If not cached or missing provider IDs, fetch the series from server
    if (!series || (!series.ProviderIds && !series.SeriesTmdbId)) {
        try {
            series = await api.getItem(seriesId, {
                Fields: 'ProviderIds,SeriesTmdbId'
            });
            if (series) {
                state.set(`details:series:${seriesId}`, series);
            }
        } catch (err) {
            log.warn(`Failed to fetch parent series ${seriesId}:`, err);
        }
    }

    return series;
}

export async function seerrTarget(item, cached) {
    if (!item) return null;

    const type = item.Type;

    // 1. Movie handling
    if (type === 'Movie') {
        const tmdbId = item.ProviderIds?.Tmdb || item.ProviderIds?.tmdb || item.ProviderIds?.TMDB;
        if (!tmdbId) return null;
        return { mediaType: 'movie', tmdbId };
    }

    // 2. TV Series, Season, and Episode handling
    if (type === 'Series' || type === 'Season' || type === 'Episode') {
        const series = await parentSeries(item, cached);
        const tmdbId =
            series?.ProviderIds?.Tmdb ||
            series?.ProviderIds?.tmdb ||
            series?.ProviderIds?.TMDB ||
            series?.SeriesTmdbId ||
            item.SeriesTmdbId ||
            item.SeriesProviderIds?.Tmdb ||
            item.SeriesProviderIds?.tmdb;

        if (!tmdbId) return null;
        return { mediaType: 'tv', tmdbId };
    }

    return null;
}

/** Some servers ignore AnyProviderIdEquals. Never offer local actions on a loose match. */
export async function findCatalogMatch({ mediaType, tmdbId }) {
    if (!tmdbId || !['tv', 'movie'].includes(mediaType)) return null;
    const type = mediaType === 'tv' ? 'Series' : 'Movie';
    const result = await api.getItems({
        Recursive: true,
        IncludeItemTypes: type,
        AnyProviderIdEquals: `tmdb.${tmdbId}`,
        Fields: 'ProviderIds,ProductionYear'
    });
    const items = result?.Items || (Array.isArray(result) ? result : []);
    return items.find((item) => {
        const id = item.ProviderIds?.Tmdb || item.ProviderIds?.tmdb || item.ProviderIds?.TMDB;
        return item.Id && item.Type === type && String(id) === String(tmdbId);
    });
}
