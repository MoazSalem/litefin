import { api } from '../../api/index.js';
import { storage } from '../../utils/StorageService.js';
import { imageService } from '../../utils/ImageService.js';
import { log } from './HomeConfig.js';

export const LibraryThumbnails = {
    /**
     * Resolves and attaches dynamic backdrop URLs to library objects.
     * Overrides the default folder image in CardRenderer.
     *
     * Fetches random items from each library and picks a usable artwork URL.
     * In 'static' mode, resolved URLs are cached in localStorage to avoid
     * repeated API calls across sessions.
     *
     * @param {Array} libraries
     * @param {'static'|'dynamic'} mode
     */
    async _enrichLibrariesWithDynamicThumbs(libraries, mode) {
        if (!libraries || libraries.length === 0) return;

        // Try single-pass batch fetch for all uncached libraries via Litefin plugin
        const uncachedLibs = libraries.filter((lib) => {
            if (mode === 'static') {
                const cacheKey = `libThumb:${lib.Id}`;
                const cachedUrl = storage.getItem(cacheKey);
                if (cachedUrl) {
                    lib._dynamicThumbUrl = cachedUrl;
                    this._applyDynamicThumbToCard(lib.Id, cachedUrl, lib.Name);
                    return false;
                }
            }
            return true;
        });

        let batchMap = null;
        if (uncachedLibs.length > 0) {
            const libIds = uncachedLibs.map((lib) => lib.Id);
            const rawBatch = await api.getLibraryThumbnails(libIds);
            if (rawBatch) {
                batchMap = {};
                for (const [key, val] of Object.entries(rawBatch)) {
                    batchMap[key.replace(/-/g, '').toLowerCase()] = val;
                }
            }
        }

        // Process libraries using batched candidates or fallback queries
        await Promise.all(
            libraries.map(async (lib) => {
                try {
                    const cacheKey = `libThumb:${lib.Id}`;

                    if (mode === 'static') {
                        const cachedUrl = storage.getItem(cacheKey);
                        if (cachedUrl) {
                            lib._dynamicThumbUrl = cachedUrl;
                            this._applyDynamicThumbToCard(lib.Id, cachedUrl, lib.Name);
                            return;
                        }
                    }

                    const normalizedId = String(lib.Id || '')
                        .replace(/-/g, '')
                        .toLowerCase();
                    const batchEntry = batchMap ? batchMap[normalizedId] : undefined;

                    // New plugin format: {Items: [...], ResolvedUrl: "..."}
                    // Old format: flat array [{...}, ...] (backwards compat)
                    const preResolvedUrl = batchEntry && !Array.isArray(batchEntry) ? batchEntry.ResolvedUrl : null;
                    let items = batchEntry ? (Array.isArray(batchEntry) ? batchEntry : batchEntry.Items || []) : [];

                    // Short-circuit: use pre-resolved URL from plugin directly
                    if (preResolvedUrl) {
                        lib._dynamicThumbUrl = preResolvedUrl;
                        this._applyDynamicThumbToCard(lib.Id, preResolvedUrl, lib.Name);
                        if (mode === 'static') {
                            storage.setItem(cacheKey, preResolvedUrl);
                        }
                        return;
                    }

                    // Fallback to individual API call if batch map didn't contain this library
                    if (!batchMap || batchEntry === undefined) {
                        const includeItemTypes = (() => {
                            switch (lib.CollectionType) {
                                case 'music':
                                    return 'MusicAlbum';
                                case 'musicvideos':
                                    return 'MusicVideo';
                                case 'livetv':
                                    return 'TvChannel';
                                case 'boxsets':
                                    return 'BoxSet';
                                case 'photos':
                                case 'homevideos':
                                    return 'Photo,Video';
                                case 'playlists':
                                    return 'Playlist';
                                default:
                                    return 'Movie,Series';
                            }
                        })();

                        if (lib.CollectionType === 'livetv') {
                            const ltvResponse = await api.getLiveTvChannels({
                                Limit: 50,
                                EnableImageTypes: 'Primary,Thumb,Backdrop',
                                Fields: 'ImageTags,BackdropImageTags'
                            });
                            const ltvItems = ltvResponse?.Items || [];
                            const validLtvItems = ltvItems.filter(
                                (item) =>
                                    item.ImageTags?.Primary ||
                                    item.ImageTags?.Thumb ||
                                    item.BackdropImageTags?.length > 0
                            );
                            items = validLtvItems.sort(() => 0.5 - Math.random()).slice(0, 5);
                        } else {
                            const response = await api.getItems({
                                ParentId: lib.Id,
                                SortBy: 'Random',
                                Recursive: true,
                                Limit: 5,
                                Fields: 'BackdropImageTags,ImageTags',
                                ImageTypeLimit: 1,
                                IncludeItemTypes: includeItemTypes,
                                EnableImageTypes: 'Backdrop,Thumb,Primary',
                                Filters: 'HasImage'
                            });
                            items = response?.Items || [];
                        }
                    }

                    if (items && items.length > 0) {
                        const { maxWidth, maxHeight, quality } = imageService.getParams('card-backdrop');
                        let resolvedUrl = null;

                        // Iterate candidates until we find a usable image URL
                        for (const item of items) {
                            if (lib.CollectionType === 'music') {
                                // Music: album art (Primary) → Thumb → Backdrop
                                if (item.ImageTags?.Primary) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Primary', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Primary
                                    });
                                } else if (item.ImageTags?.Thumb) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Thumb', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Thumb
                                    });
                                } else if (item.BackdropImageTags?.length > 0) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Backdrop', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.BackdropImageTags[0]
                                    });
                                }
                            } else if (lib.CollectionType === 'playlists') {
                                // Playlists: item's own Primary → Thumb → Backdrop
                                if (item.ImageTags?.Primary) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Primary', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Primary
                                    });
                                } else if (item.ImageTags?.Thumb) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Thumb', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Thumb
                                    });
                                } else if (item.BackdropImageTags?.length > 0) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Backdrop', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.BackdropImageTags[0]
                                    });
                                }
                            } else if (lib.CollectionType === 'boxsets') {
                                // Boxsets: item's own Primary → Thumb → Backdrop
                                if (item.ImageTags?.Primary) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Primary', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Primary
                                    });
                                } else if (item.ImageTags?.Thumb) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Thumb', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Thumb
                                    });
                                } else if (item.BackdropImageTags?.length > 0) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Backdrop', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.BackdropImageTags[0]
                                    });
                                }
                            } else if (
                                lib.CollectionType === 'photos' ||
                                lib.CollectionType === 'homevideos' ||
                                lib.CollectionType === 'musicvideos' ||
                                lib.CollectionType === 'livetv'
                            ) {
                                if (item.ImageTags?.Primary) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Primary', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Primary
                                    });
                                } else if (item.ImageTags?.Thumb) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Thumb', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Thumb
                                    });
                                }
                            } else {
                                // Standard: Backdrop → Thumb → Primary
                                if (item.BackdropImageTags?.length > 0) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Backdrop', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.BackdropImageTags[0]
                                    });
                                } else if (item.ImageTags?.Thumb) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Thumb', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Thumb
                                    });
                                } else if (item.ImageTags?.Primary) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Primary', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Primary
                                    });
                                }
                            }

                            if (resolvedUrl) break; // Stop at first valid result
                        }

                        // Broad fallback: if typed candidates had no usable image,
                        // cast a wider net without IncludeItemTypes restriction.
                        if (!resolvedUrl) {
                            log.debug(
                                `[DynamicThumb] ${lib.Name}: typed candidates had no image, trying broad fallback`
                            );

                            let fallbackResponse;
                            if (lib.CollectionType === 'livetv') {
                                // -----------------------------------------------------
                                // Live TV Fallback Thumbnail Randomization
                                // -----------------------------------------------------
                                // Query a wider set of 50 channels with image types enabled.
                                // We filter to channels with valid images and shuffle them locally
                                // to guarantee a working fallback thumbnail.
                                // -----------------------------------------------------
                                const ltvFallback = await api.getLiveTvChannels({
                                    Limit: 50,
                                    EnableImageTypes: 'Primary,Thumb,Backdrop',
                                    Fields: 'ImageTags,BackdropImageTags'
                                });

                                // Extract items safely
                                const ltvFallbackItems = ltvFallback?.Items || [];

                                // Keep only channels that have valid visual assets
                                const validFallbackItems = ltvFallbackItems.filter(
                                    (item) =>
                                        item.ImageTags?.Primary ||
                                        item.ImageTags?.Thumb ||
                                        item.BackdropImageTags?.length > 0
                                );

                                // Randomize the list of candidate fallback cards
                                const shuffledFallback = validFallbackItems.sort(() => 0.5 - Math.random());
                                fallbackResponse = { Items: shuffledFallback.slice(0, 10) };
                            } else {
                                fallbackResponse = await api.getItems({
                                    ParentId: lib.Id,
                                    SortBy: 'Random',
                                    Recursive: true,
                                    Limit: 10,
                                    Fields: 'BackdropImageTags,ImageTags',
                                    ImageTypeLimit: 1,
                                    EnableImageTypes: 'Backdrop,Thumb,Primary',
                                    Filters: 'HasImage'
                                });
                            }

                            for (const item of fallbackResponse?.Items ?? []) {
                                if (item.BackdropImageTags?.length > 0) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Backdrop', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.BackdropImageTags[0]
                                    });
                                } else if (item.ImageTags?.Primary) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Primary', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Primary
                                    });
                                } else if (item.ImageTags?.Thumb) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Thumb', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Thumb
                                    });
                                }
                                if (resolvedUrl) break;
                            }
                        }

                        if (resolvedUrl) {
                            lib._dynamicThumbUrl = resolvedUrl;
                            this._applyDynamicThumbToCard(lib.Id, resolvedUrl, lib.Name);
                            // Persist the resolved URL via StorageService in static mode so
                            // subsequent home page loads skip the API call entirely.
                            // Using storage.setItem() (not localStorage directly) keeps the
                            // in-memory cache consistent — the quota guard in flush() will
                            // auto-evict these keys if storage fills up.
                            if (mode === 'static') {
                                storage.setItem(cacheKey, resolvedUrl);
                            }
                        }
                    }
                } catch (e) {
                    log.warn(`Failed to fetch dynamic thumb for library ${lib.Name}`, e);
                }
            })
        );
    }
};
