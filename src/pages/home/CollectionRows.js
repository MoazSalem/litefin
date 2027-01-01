import { api } from '../../api/index.js';
import { storage } from '../../utils/StorageService.js';
import { i18n } from '../../utils/i18n.js';
import { log } from './HomeConfig.js';

// Keep the original promise chain so a failed playlist can fall back to a box set.
function playlist(id, limit) {
    return api.getPlaylistItems(id, { Limit: limit }, { suppressUnauthorized: true, warnOnError: true })
        .catch(() => null);
}

function boxSet(id, limit, type) {
    const params = { ParentId: id, Limit: limit };
    if (type) params.IncludeItemTypes = type;
    params.Fields = 'PrimaryImageAspectRatio,CanFilter,UserData';
    params.Recursive = true;
    return api.getItems(params, { suppressUnauthorized: true, warnOnError: true }).catch(() => null);
}

/** Share a single collections request across both trending slots for this descriptor pass. */
export function collectionRows(homeRowLimit) {
    // ── Priority 1: Trending / Em Alta (Movies & Series custom slots) ───
    // Shared memoized promise to avoid duplicate recursive collections queries
    // across concurrent Movie & Series trending descriptors.
    let sharedCollectionsPromise = null;
    const getSharedCollections = () => {
        if (!sharedCollectionsPromise) {
            // Fetch BoxSets and Playlists recursively once and share among descriptors
            sharedCollectionsPromise = api
                .getItems({
                    IncludeItemTypes: 'BoxSet,Playlist',
                    Recursive: true,
                    EnableTotalRecordCount: false
                })
                .then((res) => res?.Items || [])
                .catch((err) => {
                    log.warn('Failed to query smart collections for trending rows:', err);
                    return [];
                });
        }
        return sharedCollectionsPromise;
    };

    // Check if user enabled custom collection name headers
    const useTrendingColName = storage.getItem('pref:useTrendingCollectionName') === 'true';

    const createTrendingDescriptor = (id, type, settingKey, nameKey, defaultTitleKey) => {
        if (storage.getItem('pref:enableCollectionRows') !== 'true') return null;
        const settingVal = storage.getItem(settingKey) || 'none';
        if (settingVal === 'none') return null;

        const storedName = storage.getItem(nameKey);
        // If user selected a specific collection and custom name is requested, use its stored name immediately
        const title =
            useTrendingColName && settingVal !== 'auto' && settingVal !== 'top-rated' && storedName
                ? storedName
                : i18n.t(defaultTitleKey);

        const descriptor = {
            id,
            title,
            priority: 1,
            layout: 'portrait',
            cardType: 'poster',
            contextType: 'trending',
            fetchFn: async () => {
                try {
                    // 1. If a specific collection or playlist ID is chosen, fetch directly from it
                    if (settingVal !== 'auto' && settingVal !== 'top-rated') {
                        let items = null;
                        try {
                            items = (await playlist(settingVal, homeRowLimit))?.Items;
                        } catch (_) {}

                        if (!items || items.length === 0) {
                            items = (await boxSet(settingVal, homeRowLimit, type))?.Items;
                            if (!items || items.length === 0) {
                                items = (await boxSet(settingVal, homeRowLimit))?.Items;
                            }
                        }
                        // If items were retrieved from the specified collection, return them
                        if (items && items.length > 0) {
                            return items;
                        }
                    }

                    // 2. If 'auto', search for matching SmartLists or Jellyfin collections
                    if (settingVal === 'auto') {
                        // Await the shared collections promise so only 1 network request is made
                        const collections = await getSharedCollections();
                        const keywords =
                            type === 'Movie'
                                ? [/filmes?\s*em\s*alta/i, /em\s*alta/i, /trending.*movies?/i, /trending/i]
                                : [
                                      /s[eé]ries?\s*em\s*alta/i,
                                      /tv.*trending/i,
                                      /trending.*shows?/i,
                                      /trending.*series/i
                                  ];

                        let smartCollection = null;
                        for (const pattern of keywords) {
                            smartCollection = collections.find((c) => pattern.test(c.Name || ''));
                            if (smartCollection) break;
                        }

                        if (smartCollection) {
                            log.info(`Found smart trending collection for ${type}: "${smartCollection.Name}"`);
                            // If preference is active, dynamically use the detected smart collection's name
                            if (useTrendingColName && smartCollection.Name) {
                                descriptor.title = smartCollection.Name;
                            }

                            let items = null;
                            if (smartCollection.Type === 'Playlist') {
                                items = (await playlist(smartCollection.Id, homeRowLimit))?.Items;
                            } else {
                                items = (await boxSet(smartCollection.Id, homeRowLimit, type))?.Items;
                                if (!items || items.length === 0) {
                                    items = (await boxSet(smartCollection.Id, homeRowLimit))?.Items;
                                }
                            }

                            if (items && items.length > 0) {
                                return items;
                            }
                        }
                    }

                    // 3. Fallback: Query top rated & popular items of the respective type
                    log.info(`Querying top rated ${type} for trending fallback`);
                    // In Jellyfin, Series items are folders (IsFolder: true).
                    // Applying Filters: 'IsNotFolder' would completely wipe out TV series results.
                    const queryParams = {
                        IncludeItemTypes: type,
                        SortBy: 'CommunityRating,PremiereDate',
                        SortOrder: 'Descending',
                        Recursive: true,
                        Limit: homeRowLimit
                    };
                    if (type !== 'Series') {
                        queryParams.Filters = 'IsNotFolder';
                    }

                    const fallbackRes = await api.getItems(queryParams);

                    return fallbackRes?.Items?.length > 0 ? fallbackRes.Items : null;
                } catch (err) {
                    log.warn(`Failed to fetch trending ${type}:`, err);
                    return null;
                }
            }
        };

        return descriptor;
    };

    const trendingMoviesDesc = createTrendingDescriptor(
        'trending',
        'Movie',
        'pref:trendingMoviesCollection',
        'pref:trendingMoviesCollectionName',
        'HeaderTrendingMovies'
    );

    const trendingSeriesDesc = createTrendingDescriptor(
        'trending-series',
        'Series',
        'pref:trendingSeriesCollection',
        'pref:trendingSeriesCollectionName',
        'HeaderTrendingSeries'
    );

    // ── Additional Custom Collection Rows ─────────────────────────────
    const customColRaw = storage.getItem('pref:customCollectionRows');
    let customCollections = [];
    if (customColRaw && storage.getItem('pref:enableCollectionRows') === 'true') {
        try {
            customCollections = JSON.parse(customColRaw);
            if (!Array.isArray(customCollections)) customCollections = [];
        } catch (_) {
            customCollections = [];
        }
    }

    const customCollectionDescriptors = customCollections.map((col) => {
        return {
            id: `collection-${col.id}`,
            title: col.name,
            priority: 1,
            layout: 'portrait',
            cardType: 'poster',
            contextType: 'collection',
            fetchFn: async () => {
                try {
                    let items = null;
                    try {
                        items = (await playlist(col.id, homeRowLimit))?.Items;
                    } catch (_) {}

                    if (!items || items.length === 0) {
                        items = (await boxSet(col.id, homeRowLimit, 'Movie,Series'))?.Items;
                        if (!items || items.length === 0) {
                            items = (await boxSet(col.id, homeRowLimit))?.Items;
                        }
                    }

                    return items?.length > 0 ? items : null;
                } catch (err) {
                    log.warn(`Failed to fetch custom collection ${col.name}:`, err);
                    return null;
                }
            }
        };
    });

    return [trendingMoviesDesc, trendingSeriesDesc, ...customCollectionDescriptors].filter(Boolean);
}
