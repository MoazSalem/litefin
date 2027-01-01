import { api } from '../../../api/index.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { animeMarkerService } from '../../../utils/AnimeMarkerService.js';
import { i18n } from '../../../utils/i18n.js';
import { fetchCatalogPage } from '../../../api/SeerrCatalog.js';
import { log } from '../LibraryConfig.js';

export const LibraryLoading = {
    async _loadItems() {
        this.setLoading(true);

        // Special handling for Seerr discovery library
        if (this.state.libraryId === 'seerr') {
            const { catalogQuery, seerrPage } = this._prepareSeerrQuery();

            let items = [];
            try {
                items = await fetchCatalogPage(catalogQuery, seerrPage);
            } catch (err) {
                log.error('Failed to load Seerr category items', err);
                items = [];
            }

            this._showSeerrPage(catalogQuery, seerrPage, items);
            return;
        }

        // Capture starting viewType to prevent race conditions
        const capturedViewType = this.state.viewType;

        const isLandscape = this._prepareLibraryLayout();
        const isInfinite = this._resolvePageLimit(isLandscape);

        try {
            const params = this._buildLibraryQuery(capturedViewType, isInfinite);

            // Handle View Types
            let result;
            const viewType = this.state.viewType;

            if (this.params.includeItemTypes === 'Person') {
                result = await api.searchPeople(params.SearchTerm || '', {
                    StartIndex: params.StartIndex,
                    Limit: params.Limit
                });
            } else if (viewType === 'Items' || viewType === 'Movies' || viewType === 'Shows') {
                this._applyMainItemTypes(params);
                result = await api.getItems(params);
            } else if (viewType === 'Suggestions') {
                // Fetch multiple rows for Suggestions with Recommendations.
                // Each source is individually try/catched so one failing API call
                // doesn't kill the entire Suggestions page — we render what we get.
                const rows = [];

                const collectionType = this.state.libraryInfo?.CollectionType;

                if (collectionType === 'music') {
                    const results = await this._requestMusicSuggestions();
                    this._appendMusicSuggestions(rows, results);
                    this._showSuggestionRows(rows, capturedViewType, collectionType);
                    return;
                }
                if (collectionType === 'musicvideos') {
                    const results = await this._requestMusicVideoSuggestions();
                    this._appendMusicVideoSuggestions(rows, results);
                    this._showSuggestionRows(rows, capturedViewType, collectionType);
                    return;
                }

                const suggestionTypes = collectionType === 'tvshows' ? 'Series' : 'Movie,Series';

                const [resume, nextUp, latest] = await this._requestVideoSuggestions(suggestionTypes);
                this._appendVideoSuggestions(rows, collectionType, resume, nextUp, latest);

                // ------------------------------------------------------------------
                // 2. "Because You Watch..." — based on active resume items
                // ------------------------------------------------------------------
                if (resume.Items && resume.Items.length > 0) {
                    // Pick a random item from likely candidates
                    const candidates = resume.Items.slice(0, 3);
                    const sourceItem = candidates[Math.floor(Math.random() * candidates.length)];

                    // If it's an episode, use the Series ID for better suggestions
                    const targetId =
                        sourceItem.Type === 'Episode' && sourceItem.SeriesId ? sourceItem.SeriesId : sourceItem.Id;
                    const targetName =
                        sourceItem.Type === 'Episode' && sourceItem.SeriesName
                            ? sourceItem.SeriesName
                            : sourceItem.Name;

                    try {
                        const similar = await api.getSimilar(targetId, {
                            Limit: 12,
                            IncludeItemTypes: suggestionTypes
                        });
                        if (similar.Items && similar.Items.length > 0) {
                            rows.push({
                                title: i18n.t('SimilarTo', [targetName]),
                                items: similar.Items,
                                contextType: 'suggestion'
                            });
                        }
                    } catch (e) {
                        log.warn('Failed to load similar suggestions', e);
                    }
                }

                // ------------------------------------------------------------------
                // 3. "Because You Like..." — based on random Favorite in this library
                // ------------------------------------------------------------------
                try {
                    const favorites = await api.getItems({
                        ParentId: this.state.libraryId,
                        IsFavorite: true,
                        SortBy: 'Random',
                        Limit: 1,
                        Recursive: true,
                        IncludeItemTypes: 'Movie,Series'
                    });

                    if (favorites.Items && favorites.Items.length > 0) {
                        const favItem = favorites.Items[0];
                        const similarFav = await api.getSimilar(favItem.Id, {
                            Limit: 12,
                            IncludeItemTypes: suggestionTypes
                        });
                        if (similarFav.Items && similarFav.Items.length > 0) {
                            rows.push({
                                title: i18n.t('RecommendationBecauseYouLike', [favItem.Name]),
                                items: similarFav.Items,
                                contextType: 'suggestion'
                            });
                        }
                    }
                } catch (e) {
                    log.warn('Failed to load favorite suggestions', e);
                }

                this._showSuggestionRows(rows, capturedViewType, collectionType);
                return; // Skip grid render
            } else if (viewType === 'Genres' || viewType === 'MusicGenres') {
                // Fetch Genres List
                const genreFetchMethod = viewType === 'MusicGenres' ? 'getMusicGenres' : 'getGenres';
                result = await api[genreFetchMethod]({
                    ParentId: this.state.libraryId,
                    SortBy: 'SortName',
                    SortOrder: 'Ascending',
                    Limit: 50 // Fetch top 50 genres max to keep requests reasonable
                });

                if (this.state.viewType !== capturedViewType) return;

                const loadedRows = (await this._requestGenreRows(result)).filter((r) => r && r.items.length > 0);

                // Guard: Check if we are still on the same tab
                if (this.state.viewType !== capturedViewType) {
                    log.info('Genre rows fetch finished but user switched tabs. Aborting render.');
                    return;
                }

                this.state.items = loadedRows; // Store rows for caching/restoration
                this._renderHorizontalRows(this.state.items);
                this._updatePaginationUI();
                return;
            } else if (viewType === 'Upcoming') {
                // Fetch upcoming items
                result = await api.getUpcoming({ ParentId: this.state.libraryId, Limit: 60 });

                if (this.state.viewType !== capturedViewType) return;

                this.state.items = this._groupUpcomingItems(result);
                // CRITICAL: Reset totalRecordCount to prevent stale pagination footer
                this.state.totalRecordCount = 0;

                // Guard: Check if we are still on the same tab
                if (this.state.viewType !== capturedViewType) return;

                this._renderHorizontalRows(this.state.items);
                this._updatePaginationUI();
                return;
            } else if (viewType === 'Episodes') {
                // Flattened episodes view: ensure SeriesId, MediaSources, and MediaStreams are requested
                params.IncludeItemTypes = 'Episode';
                params.Fields =
                    'DateCreated,ProductionYear,CommunityRating,OfficialRating,MediaSourceCount,Genres,Tags,ProviderIds,Path,SortName,MediaSources,MediaStreams,SeriesId,SeriesName';
                result = await api.getItems(params);
            } else if (viewType === 'Favorites') {
                params.Filters = 'IsFavorite';
                result = await api.getItems(params);
            } else if (viewType === 'Networks') {
                // Fetch studios/networks for this library
                result = await api.getStudios({ ParentId: this.state.libraryId });
            } else if (viewType === 'Collections') {
                params.IncludeItemTypes = 'BoxSet';
                params.Recursive = true;
                result = await api.getItems(params);
            } else if (viewType === 'Albums') {
                params.IncludeItemTypes = 'MusicAlbum';
                params.Recursive = true;
                result = await api.getItems(params);
            } else if (viewType === 'AlbumArtists') {
                result = await api.getAlbumArtists({
                    ParentId: this.state.libraryId,
                    StartIndex: params.StartIndex,
                    Limit: params.Limit,
                    NameStartsWith: params.NameStartsWith,
                    NameLessThan: params.NameLessThan
                });
            } else if (viewType === 'Artists') {
                result = await api.getMusicArtists({
                    ParentId: this.state.libraryId,
                    StartIndex: params.StartIndex,
                    Limit: params.Limit,
                    NameStartsWith: params.NameStartsWith,
                    NameLessThan: params.NameLessThan
                });
            } else if (viewType === 'Songs') {
                params.IncludeItemTypes = 'Audio';
                params.Recursive = true;
                params.SortBy = 'Album,SortName';
                result = await api.getItems(params);
            } else if (viewType === 'Playlists') {
                params.IncludeItemTypes = 'Playlist';
                params.Recursive = true;
                result = await api.getItems(params);
            } else if (viewType === 'Folders') {
                // Explicitly handled Folders tab – always non-recursive
                params.Recursive = false;
                result = await api.getItems(params);
            } else if (viewType === 'Photos') {
                params.IncludeItemTypes = 'Photo,Video';
                params.Recursive = true;
                result = await api.getItems(params);
            } else if (viewType === 'PhotoAlbums') {
                params.IncludeItemTypes = 'PhotoAlbum';
                params.Recursive = true;
                result = await api.getItems(params);
            } else if (viewType === 'Videos') {
                params.IncludeItemTypes = 'Video';
                params.Recursive = true;
                result = await api.getItems(params);
            }

            // Guard: Check if we are still on the same tab before rendering grid
            if (this.state.viewType === capturedViewType) {
                this.state.items = result?.Items || [];
                this.state.totalRecordCount = result?.TotalRecordCount || 0;

                // Preload series anime markers for any episode items so badges render synchronously
                const episodeItems = (this.state.items || []).filter(
                    (item) => item.Type === 'Episode' && item.SeriesId
                );
                if (episodeItems.length > 0) {
                    const uniqueSeriesIds = [...new Set(episodeItems.map((ep) => ep.SeriesId))];
                    await Promise.all(
                        uniqueSeriesIds.map((seriesId) =>
                            animeMarkerService.fetchSeriesMarkers(seriesId).catch(() => null)
                        )
                    );
                }

                // Enrich individual playlist/collection items with Primary images from their contents
                const collectionType = this.state.libraryInfo?.CollectionType;
                if ((collectionType === 'playlists' || collectionType === 'boxsets') && this.state.items.length > 0) {
                    await this._enrichCollectionItems(this.state.items, collectionType);
                }

                this._renderGrid(this.state.items);
                this._updatePaginationUI();
            } else {
                log.info(`Stale grid load for ${capturedViewType} discarded (current: ${this.state.viewType})`);
            }
        } catch (e) {
            log.error('Failed to load items', e);
            // Clear pending navigation state so the spinner is never trapped waiting for focus
            this._pendingNavState = null;
            const gridEl = this.$('#library-grid');
            if (gridEl) {
                gridEl.innerHTML = `<p class="error-msg">${i18n.t('FailedToLoadContent')}</p>`;
            }
        } finally {
            // Keep loading active if focus restoration is pending;
            // onScrollFocusRestored or the safety timer will release it once focus settles.
            if (!this._pendingNavState) {
                this.setLoading(false);
            }
            // Apply Header visibility and specialization AFTER content is loaded
            this._updateControlsVisibility();
            this._updateHeaderVisibility();

            // Force Focus Check - Ensure we don't drop focus after load
            // Especially for BoxSets where tabs are hidden and initial focus might be lost.
            // Check focusManager.getFocused() as native focus is disabled across the app.
            const currentFocused = focusManager.getFocused();
            if (!currentFocused || !document.contains(currentFocused)) {
                const collectionType = this.state.libraryInfo?.CollectionType;
                if (collectionType === 'boxsets' || collectionType === 'playlists') {
                    // Force controls or grid
                    if (this.$('#library-controls')?.style.display !== 'none') {
                        this.setActiveSection('library-controls');
                    } else {
                        this.setActiveSection('library-grid');
                    }
                }
            }
        }
    }
};
