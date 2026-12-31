/**
 * ============================================================================
 * Item playback and trailer resolution shared by Details and media action dialogs.
 * ============================================================================
 */
import { api } from '../api/index.js';
import { router } from '../core/Router.js';
import { eventBus } from '../core/EventBus.js';
import { state } from '../core/StateManager.js';
import { imageService } from '../utils/ImageService.js';
import BackdropManager from '../utils/BackdropManager.js';
import { PlayerSettings } from '../utils/PlayerSettings.js';
import { logger } from '../utils/Logger.js';
import { toast } from '../ui/Toast.js';
import { i18n } from '../utils/i18n.js';
import { themeSongPlayer } from '../utils/ThemeSongPlayer.js';
import TrailerDialog from '../components/TrailerDialog.js';
import { TrailerPlayer } from '../components/TrailerPlayer.js';

const log = logger.create('MediaPlayback');

export function isGame(item) {
    return Array.isArray(item?.Tags) && item.Tags.includes('JellyEmu');
}

export default class MediaPlayback {
    constructor(host, item, options = {}) {
        this._host = host;
        this._item = item;
        this._itemId = item.Id;
        this._episodes = options.episodes;
        this._nextUp = options.nextUp;
        this._playlistItems = options.playlistItems;
        this._additionalParts = options.additionalParts;
        this._selectedMediaSourceId = options.mediaSourceId;
        this._selectedAudioIndex = options.audioStreamIndex;
        this._selectedSubtitleIndex = options.subtitleStreamIndex;
        this._backdropUrl = options.backdropUrl;
        this._fromBrowse = options.fromBrowse;
        this._autoChain = options.autoChain;
    }

    get trailers() {
        const item = this._item;
        const local = item.LocalTrailerCount > 0;
        const remote = !!item.RemoteTrailers?.length;
        const proxy =
            !remote &&
            ['Movie', 'Series', 'Season'].includes(item.Type) &&
            PlayerSettings.get('trailerPlaybackMode') === 'internal_proxy' &&
            PlayerSettings.canUseTrailerProxy();
        return { local, remote: remote || proxy, proxy };
    }

    async play({ resume = false, isShufflePlay = false, ghostMode = false, targetItem = null } = {}) {
        /*
         * Allow initiating playback directly from a specific target item (e.g. Part 2 or Part 3
         * selected from the Additional Parts section on the details page).
         */
        let itemToPlay = targetItem || this._item;

        // If this item is a JellyEmu game ROM, bypass video player completely
        // and navigate directly to the dedicated EmulatorPage host.
        if (isGame(this._item)) {
            log.info('JellyEmu Game detected. Navigating to EmulatorPage for item ID:', this._item.Id);
            router.navigate(`/emulator/${this._item.Id}`);
            return;
        }

        // If it's a Live TV Program, play the parent Channel instead
        if (this._item.Type === 'Program' && this._item.ChannelId) {
            log.info('Live TV Program detected. Playing parent Channel instead.');
            itemToPlay = {
                Id: this._item.ChannelId,
                Type: 'TvChannel',
                Name: this._item.ChannelName || this._item.Name
                // Pass along other context if needed, but Id and Type are the critical ones for PlayQueue
            };
        } else if (this._item.Type === 'BoxSet') {
            try {
                // Fetch first item in collection (recursive)
                // We prefer Movies over Episodes to match the visual row priority
                let sortBy = 'PremiereDate';
                if (this._item?.DisplayOrder === 'SortName') {
                    sortBy = 'SortName';
                } else if (this._item?.DisplayOrder === 'Default') {
                    sortBy = 'DateModified';
                } else if (this._item?.DisplayOrder === 'PremiereDate') {
                    sortBy = 'PremiereDate';
                }

                const sortParams = isShufflePlay ? { SortBy: 'Random' } : { SortBy: sortBy, SortOrder: 'Ascending' };
                const [movies, episodes, audio] = await Promise.all([
                    api.getItems({
                        ParentId: this._item.Id,
                        Recursive: true,
                        IncludeItemTypes: 'Movie',
                        Limit: 1,
                        ...sortParams
                    }),
                    api.getItems({
                        ParentId: this._item.Id,
                        Recursive: true,
                        IncludeItemTypes: 'Episode',
                        Limit: 1,
                        ...sortParams
                    }),
                    api.getItems({
                        ParentId: this._item.Id,
                        Recursive: true,
                        IncludeItemTypes: 'Audio',
                        Limit: 1,
                        ...sortParams
                    })
                ]);

                if (isShufflePlay) {
                    const allItems = [...(movies.Items || []), ...(episodes.Items || []), ...(audio.Items || [])];
                    if (allItems.length > 0) {
                        itemToPlay = allItems[Math.floor(Math.random() * allItems.length)];
                    } else {
                        return; // Empty collection
                    }
                } else {
                    if (movies.Items && movies.Items.length > 0) {
                        itemToPlay = movies.Items[0];
                    } else if (episodes.Items && episodes.Items.length > 0) {
                        itemToPlay = episodes.Items[0];
                    } else if (audio.Items && audio.Items.length > 0) {
                        itemToPlay = audio.Items[0];
                    } else {
                        return; // Empty collection
                    }
                }
                // If the item doesn't have a CollectionType, try to infer it from its Type
                if (!itemToPlay.CollectionType) {
                    if (['MusicAlbum', 'MusicArtist', 'Audio', 'MusicGenre'].includes(itemToPlay.Type)) {
                        itemToPlay.CollectionType = 'music';
                    } else if (['Series', 'Season', 'Episode', 'TvChannel'].includes(itemToPlay.Type)) {
                        itemToPlay.CollectionType = 'tvshows';
                    } else if (['Movie', 'BoxSet'].includes(itemToPlay.Type)) {
                        itemToPlay.CollectionType = 'movies';
                    }
                }

                // Attach context so PlayQueue knows this is a collection play.
                // We also pass the resolved sortBy so _initBoxSetQueue can order
                // the full queue the same way the display grid is ordered.
                itemToPlay.contextType = 'boxset';
                itemToPlay.contextId = this._item.Id;
                itemToPlay.boxsetSortBy = sortBy;
            } catch (e) {
                log.error('Failed to play collection', e);
                return;
            }
        } else if (this._item.Type === 'Season') {
            if (this._episodes?.length > 0) {
                let target;
                if (isShufflePlay) {
                    target = this._episodes[Math.floor(Math.random() * this._episodes.length)];
                } else if (this._nextUp?.length > 0) {
                    /*
                     * If an upcoming episode within this season was resolved,
                     * prioritize playing it when user triggers playback on the season.
                     */
                    target = this._nextUp[0];
                    if (target.UserData?.PlaybackPositionTicks > 0) {
                        resume = true;
                    }
                } else {
                    target = this._episodes.find((ep) => !ep.UserData?.Played) || this._episodes[0];
                }
                itemToPlay = { ...target };
            } else {
                try {
                    const fields = 'Overview,RunTimeTicks,Chapters';
                    if (isShufflePlay) {
                        const randomEp = await api.getItems({
                            ParentId: this._item.Id,
                            Recursive: true,
                            IncludeItemTypes: 'Episode',
                            Limit: 1,
                            SortBy: 'Random',
                            Fields: fields
                        });
                        if (randomEp && randomEp.Items && randomEp.Items.length > 0) {
                            itemToPlay = randomEp.Items[0];
                        } else {
                            return;
                        }
                    } else {
                        const season = await api.getItems({
                            ParentId: this._item.Id,
                            Recursive: true,
                            IncludeItemTypes: 'Episode',
                            SortBy: 'ParentIndexNumber,IndexNumber',
                            Fields: fields
                        });
                        if (season?.Items?.length) {
                            itemToPlay = season.Items.find((ep) => !ep.UserData?.Played) || season.Items[0];
                            resume = itemToPlay.UserData?.PlaybackPositionTicks > 0;
                        } else {
                            return;
                        }
                    }
                } catch (e) {
                    log.error('Failed to resolve season fallback playback', e);
                    return;
                }
            }
            // Attach context so PlayQueue knows this is a season play
            itemToPlay.contextType = 'season';
            itemToPlay.contextId = this._item.Id;
        } else if (this._item.Type === 'Series') {
            if (this._episodes?.length > 0) {
                if (isShufflePlay) {
                    itemToPlay = this._episodes[Math.floor(Math.random() * this._episodes.length)];
                } else {
                    itemToPlay = this._episodes.find((ep) => !ep.UserData?.Played) || this._episodes[0];
                }
            } else {
                try {
                    if (isShufflePlay) {
                        const randomEp = await api.getItems({
                            ParentId: this._item.Id,
                            Recursive: true,
                            IncludeItemTypes: 'Episode',
                            Limit: 1,
                            SortBy: 'Random'
                        });
                        if (randomEp && randomEp.Items && randomEp.Items.length > 0) {
                            itemToPlay = randomEp.Items[0];
                        } else {
                            return;
                        }
                    } else {
                        // 1. Try to get "Next Up" for this series
                        let nextUp;
                        if (api.isEmby()) {
                            // On Emby, /Shows/NextUp does not filter by SeriesId.
                            // Fetch the oldest unplayed episode via /Items.
                            const embyParams = {
                                ParentId: this._item.Id,
                                Recursive: true,
                                IncludeItemTypes: 'Episode',
                                Limit: 1,
                                SortBy: 'ParentIndexNumber,IndexNumber',
                                Filters: 'IsUnplayed',
                                // Include SeriesPrimaryImageTag for complete artwork fallback chains
                                Fields: 'SeriesPrimaryImageTag,SeriesThumbImageTag,ParentThumbImageTag,BackdropImageTags,ParentBackdropImageTags'
                            };
                            nextUp = await api.getItems(embyParams);
                        } else {
                            // On Jellyfin, query next up directly using SeriesId parameter.
                            nextUp = await api.getNextUp({ SeriesId: this._item.Id, Limit: 1 });
                        }

                        if (nextUp && nextUp.Items && nextUp.Items.length > 0) {
                            itemToPlay = nextUp.Items[0];
                            // Auto-resume if it has progress
                            if (itemToPlay.UserData?.PlaybackPositionTicks > 0) {
                                resume = true;
                            }
                        } else {
                            // 2. Fallback to first episode ever (e.g. S1E1)
                            const firstEp = await api.getItems({
                                ParentId: this._item.Id,
                                Recursive: true,
                                IncludeItemTypes: 'Episode',
                                Limit: 1,
                                SortBy: 'SortName'
                            });
                            if (firstEp && firstEp.Items && firstEp.Items.length > 0) {
                                itemToPlay = firstEp.Items[0];
                            } else {
                                return;
                            }
                        }
                    }
                } catch (e) {
                    log.error('Failed to resolve series playback', e);
                    return;
                }
            }
        }

        // ── Playlist playback ────────────────────────────────────────────────
        // Playlists have no direct MediaSource, so we resolve the first item
        // (or a random one for shuffle) and hand contextType:'playlist' to the
        // PlayQueue so it fetches and sequences the entire list for auto-advance.
        if (this._item.Type === 'Playlist') {
            if (this._playlistItems?.length > 0) {
                // Use the already-fetched items (instant, no extra network round-trip)
                itemToPlay = isShufflePlay
                    ? this._playlistItems[Math.floor(Math.random() * this._playlistItems.length)]
                    : this._playlistItems[0];
            } else {
                // Items not yet loaded (user pressed Play before the grid rendered)
                try {
                    const result = await api.getPlaylistItems(this._item.Id, isShufflePlay ? {} : { Limit: 1 });
                    if (result?.Items?.length > 0) {
                        itemToPlay = result.Items[isShufflePlay ? Math.floor(Math.random() * result.Items.length) : 0];
                    } else {
                        log.warn('Playlist is empty, nothing to play');
                        return;
                    }
                } catch (e) {
                    log.error('Failed to resolve playlist playback item', e);
                    return;
                }
            }
            // Tag context so PlayQueue._initPlaylistQueue() builds the full ordered list
            itemToPlay.contextType = 'playlist';
            itemToPlay.contextId = this._item.Id;
        }

        // ====================================================================
        // Player Transition Backdrop Reuse
        // ====================================================================
        // Reuse the exact cached backdrop URL rendered in _loadImages() to
        // ensure an immediate browser cache hit without forcing the server to
        // perform on-the-fly 4K bilinear upscaling or lossy recompression.
        // Falls back to imageService details-backdrop settings if called early.
        // ====================================================================
        const backdropParams = imageService.getParams('details-backdrop');
        const backdropUrl =
            this._backdropUrl ||
            BackdropManager.getBackdropUrl(this._item, {
                maxWidth: backdropParams.maxWidth,
                quality: backdropParams.quality
            });

        // Extract exact resume ticks when resuming playback
        let startPositionTicks = null;
        if (resume && !ghostMode) {
            startPositionTicks = itemToPlay.UserData?.PlaybackPositionTicks || 0;
        }

        // The primary movie's media source and track indices are not valid for another file.
        // Let PlayerPage resolve that part's own defaults and saved track preferences.
        const isOtherPart = targetItem && String(targetItem.Id) !== String(this._item.Id);
        const additionalParts = this._additionalParts;
        eventBus.emit('player:play', {
            fromBrowse: this._fromBrowse,
            item: itemToPlay,
            additionalParts:
                additionalParts &&
                (additionalParts.rootId === itemToPlay.Id ||
                    additionalParts.items.some((part) => part.Id === itemToPlay.Id))
                    ? additionalParts
                    : null,
            reuseItem: !this._fromBrowse && itemToPlay === this._item && !isShufflePlay,
            resume: ghostMode ? false : resume,
            startPositionTicks,
            mediaSourceId: isOtherPart ? null : this._selectedMediaSourceId,
            audioStreamIndex: isOtherPart ? null : this._selectedAudioIndex,
            subtitleStreamIndex: isOtherPart ? null : this._selectedSubtitleIndex,
            backdropUrl,
            ghostMode,
            isShufflePlay
        });
    }

    /**
     * Called when the trailer button is pressed.
     *
     * Decision tree:
     *   - Both local AND remote trailers exist → show TrailerDialog selection
     *   - Only local  → play immediately via native player
     *   - Only remote → open inline iframe player (Phase 2)
     */
    playTrailer() {
        const { local: hasLocal, remote: hasRemote } = this.trailers;

        if (hasLocal && hasRemote) {
            // ----------------------------------------------------------------
            // Auto-chain mode: skip the dialog entirely and play the local
            // trailer immediately via the native player. When it ends (or the
            // user presses Next on the OSD), the remote player opens instead.
            // ----------------------------------------------------------------
            if (this._autoChain && PlayerSettings.get('trailerAutoChain')) {
                this._playLocalTrailer(true);
                return;
            }

            // Both available and auto-chain is OFF — let the user choose
            TrailerDialog.show(
                { hasLocal, hasRemote },
                this._host,
                () => this._playLocalTrailer(),
                () => this.showRemoteTrailer()
            );
            return;
        }

        // Only one type available — skip the dialog entirely
        if (hasLocal) {
            this._playLocalTrailer();
            return;
        }
        if (hasRemote) {
            this.showRemoteTrailer();
            return;
        }
    }

    /**
     * Fetch local trailers from the server and route the first one
     * into the native player via the standard eventBus player:play event.
     *
     * Local trailers are proper Jellyfin items with their own Ids,
     * so the existing player pipeline handles them without any modifications.
     */
    async _playLocalTrailer(chain = false) {
        try {
            const trailers = await api.getLocalTrailers(this._itemId);

            if (!trailers || trailers.length === 0) {
                // Shouldn't normally happen (button is gated on LocalTrailerCount > 0),
                // but guard against stale data anyway.
                log.warn('getLocalTrailers returned empty for item', this._itemId);
                toast.show(i18n.t('NoLocalTrailersFound') || 'No local trailers found.');
                return;
            }

            const trailerItem = trailers[0];
            const parentName = this._item?.Name || this._item?.OriginalTitle || 'Video';

            // Jellyfin often names local trailers generically (e.g. "Trailer" or "Trailers").
            // Prefix it with the parent item's name so it looks good in the OSD title.
            // e.g. "Inception - Trailer (2010)" instead of "Trailers (2010)".
            if (trailerItem.Name) {
                // If it's just "trailer" or "trailers", or starts with the parent name, clean it up.
                if (/^(trailer|trailers|official trailer)s?$/i.test(trailerItem.Name.trim())) {
                    trailerItem.Name = `${parentName} - Trailer`;
                } else if (!trailerItem.Name.toLowerCase().startsWith(parentName.toLowerCase())) {
                    // Capitalize 'trailers' if it's oddly lowercased by the backend
                    let tName = trailerItem.Name;
                    if (tName === 'trailers') tName = 'Trailer';
                    trailerItem.Name = `${parentName} - ${tName}`;
                }
            } else {
                trailerItem.Name = `${parentName} - Trailer`;
            }

            // Sync the year so the OSD displays the Movie's year, not the trailer file's metadata year
            if (this._item && this._item.ProductionYear) {
                trailerItem.ProductionYear = this._item.ProductionYear;
            } else {
                delete trailerItem.ProductionYear;
            }

            log.info(`Playing local trailer "${trailerItem.Name}" (${trailerItem.Id})`);

            // ================================================================
            // Local Trailer Backdrop Alignment
            // ================================================================
            // Match the exact _loadImages parameters and pre-cached image URL
            // so the loading screen seamlessly displays the parent background.
            // ================================================================
            const backdropParams = imageService.getParams('details-backdrop');
            const backdropUrl =
                this._backdropUrl ||
                BackdropManager.getBackdropUrl(this._item, {
                    maxWidth: backdropParams.maxWidth,
                    quality: backdropParams.quality
                });

            if (chain) state.set('details:autoChainRemote', this._itemId);

            // Emit the standard player:play event — same path as normal item playback.
            // No resume position, no audio/subtitle override.
            eventBus.emit('player:play', {
                fromBrowse: this._fromBrowse,
                item: trailerItem,
                resume: false,
                backdropUrl
            });
        } catch (err) {
            log.error('Failed to load local trailers', err);
            toast.show(i18n.t('ErrorFetchingTrailers') || 'Could not load trailers.');
        }
    }

    showRemoteTrailer() {
        // --------------------------------------------------------------------
        // Stop background ambient theme music instantly when starting a
        // remote trailer. This prevents audio overlap since remote trailers
        // are loaded inside a custom iframe overlay rather than navigating
        // away to the dedicated native player page.
        // --------------------------------------------------------------------
        themeSongPlayer.stopInstant();

        const mode = PlayerSettings.get('trailerPlaybackMode');

        let trailers = this._item.RemoteTrailers || [];
        if (this.trailers.proxy && trailers.length === 0) {
            trailers = [
                {
                    Name: (this._item.Name || this._item.OriginalTitle || 'Video') + ' Trailer',
                    Url: '',
                    IsProxyFallback: true,
                    TmdbId: this._item.ProviderIds?.Tmdb,
                    ItemName: this._item.OriginalTitle || this._item.Name,
                    ItemYear: this._item.ProductionYear,
                    ItemType: this._item.Type
                }
            ];
        }

        if (mode === 'external') {
            TrailerPlayer.launchExternal(trailers, this._host);
        } else if (mode === 'internal_iframe') {
            TrailerPlayer.showLegacy(trailers, this._host);
        } else {
            TrailerPlayer.show(trailers, this._host);
        }
    }
}
