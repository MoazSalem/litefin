import { api } from '../../../api/index.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { scrollController } from '../../../ui/ScrollController.js';
import { animeMarkerService } from '../../../utils/AnimeMarkerService.js';
import { i18n } from '../../../utils/i18n.js';
import { eventBus } from '../../../core/EventBus.js';
import { catalogQueryFromLibraryParams, fetchCatalogPage } from '../../../api/SeerrCatalog.js';
import { log } from '../LibraryConfig.js';

export const InfiniteLoading = {
    /**
     * =========================================================================
     * INFINITE SCROLL BATCH FETCHER
     * =========================================================================
     * Requests the subsequent slice of items from the server using the identical
     * active query parameters (filters, sorting, parent collection) as the initial load.
     * @param {number} startIndex - Starting offset
     * @param {number} limit - Number of items to fetch
     * @returns {Promise<Array>} Array of item objects
     * =========================================================================
     */
    async _fetchItemsBatch(startIndex, limit) {
        if (!this._lastFetchContext) return [];
        const ctx = this._lastFetchContext;

        if (ctx.isSeerr) {
            const seerrPage = Math.floor(startIndex / 100) + 1;
            let items = [];
            try {
                // Contexts restored from older navigation snapshots predate catalogQuery
                const catalogQuery =
                    ctx.catalogQuery ||
                    catalogQueryFromLibraryParams(
                        {
                            seerrType: ctx.seerrType,
                            mediaType: ctx.mediaType,
                            keywordId: ctx.keywordId,
                            studioId: ctx.studioId,
                            networkId: ctx.networkId
                        },
                        { genre: ctx.genreId, language: ctx.language, certification: ctx.certification },
                        ctx.seerrSortBy
                    );
                items = await fetchCatalogPage(catalogQuery, seerrPage);
            } catch (err) {
                log.warn('Failed to load Seerr batch', err);
                items = [];
            }
            return items || [];
        }

        const batchParams = {
            ...ctx.params,
            StartIndex: startIndex,
            Limit: limit,
            EnableTotalRecordCount: true
        };

        let result = null;
        try {
            if (ctx.viewType === 'AlbumArtists') {
                result = await api.getAlbumArtists(batchParams);
            } else if (ctx.viewType === 'Artists') {
                result = await api.getMusicArtists(batchParams);
            } else {
                result = await api.getItems(batchParams);
            }

            if (result && typeof result.TotalRecordCount === 'number' && result.TotalRecordCount > 0) {
                this.state.totalRecordCount = result.TotalRecordCount;
            }
        } catch (err) {
            log.warn('Failed to load next items batch', err);
            return [];
        }

        return result?.Items || [];
    },

    /**
     * =========================================================================
     * LOAD NEXT INFINITE SCROLL BATCH
     * =========================================================================
     * Triggered proactively when the user scrolls near the end of the currently
     * loaded media items or via background idle prefetching. Streams the next
     * chunk, enriches metadata if needed, expands container geometry, and
     * synchronizes the virtual row pool.
     *
     * @param {boolean} [silent=false] - When true, background prefetch runs without
     * displaying the bottom activity indicator to keep scrolling uninterrupted.
     * =========================================================================
     */
    async _loadNextInfiniteBatch(silent = false) {
        if (this._isLoadingMore || this._isDestroyed) return;
        if (!this.state.isInfinite) return;
        if (this.state._hasMoreInfinite === false) return;
        if (this.state.totalRecordCount > 0 && this.state.items.length >= this.state.totalRecordCount) return;

        // No waiting for the scroll to settle: callers ask for the next batch when focus
        // is within a few rows of the loaded end, and with fast presses the glides chain,
        // so a wait for scroll:finished started the fetch only once the user hit the end
        // and stopped (TV: 2.5 s stuck on the last loaded row). The far-ahead background
        // prefetch (_scheduleLibraryIdlePrefetch) still waits for idle by itself.
        this._isLoadingMore = true;

        // Only display visible loading indicator when the user explicitly reaches the edge
        if (!silent) {
            this._showInfiniteLoading(true);
        }

        try {
            const startIndex = this.state.items.length;
            const batchSize = this.state.limit || 100;
            const nextItems = await this._fetchItemsBatch(startIndex, batchSize);

            if (!this._isDestroyed) {
                // If fewer items than batchSize returned, we have reached the end of the collection
                if (!nextItems || nextItems.length < batchSize) {
                    this.state._hasMoreInfinite = false;
                }

                if (nextItems && nextItems.length > 0) {
                    // Preload series anime markers for any newly fetched episode items
                    const eps = nextItems.filter((i) => i.Type === 'Episode' && i.SeriesId);
                    if (eps.length > 0) {
                        const uniqueIds = [...new Set(eps.map((e) => e.SeriesId))];
                        await Promise.all(
                            uniqueIds.map((sId) => animeMarkerService.fetchSeriesMarkers(sId).catch(() => null))
                        );
                    }

                    this.state.items = this.state.items.concat(nextItems);

                    const collectionType = this.state.libraryInfo?.CollectionType;
                    if ((collectionType === 'playlists' || collectionType === 'boxsets') && nextItems.length > 0) {
                        await this._enrichCollectionItems(nextItems, collectionType);
                    }

                    const grid = this.$('#library-grid');
                    if (grid) {
                        const columns = this.state._gridColumns || 7;
                        const rowHeight =
                            this.state.gridCardRowHeight || this._measureGridRowHeight(grid, columns) || 350;
                        const totalRows = Math.ceil(this.state.items.length / columns);

                        // Expand container height to fit the full item count geometry
                        grid.style.height = `${totalRows * rowHeight}px`;

                        // Re-sync virtual row pool to ensure the forward buffer is loaded
                        const currentRow =
                            this._lastFocusItemIndex != null
                                ? Math.floor(this._lastFocusItemIndex / columns)
                                : this._currentStartRow || 0;
                        this._syncVirtualGrid(currentRow, this._lastFocusItemIndex);

                        // Invalidate spatial navigation cache
                        focusManager.invalidateCache('library-grid');
                    }

                    const countIndicator = this.$('#count-indicator');
                    if (countIndicator) {
                        const total = this.state.totalRecordCount || this.state.items.length;
                        countIndicator.textContent = i18n.t('ListPaging', [1, this.state.items.length, total]);
                    }

                    // Pre-warm upcoming images into browser HTTP cache (scheduled after navigation frame)
                    const currentEnd = this._currentEndRow || 0;
                    this._schedulePreWarm(currentEnd + 1, 1);

                    // If collection still contains further unloaded items, schedule continuous background prefetch
                    if (
                        this.state._hasMoreInfinite &&
                        (!this.state.totalRecordCount || this.state.items.length < this.state.totalRecordCount)
                    ) {
                        this._scheduleLibraryIdlePrefetch(300);
                    }
                }
            }
        } catch (err) {
            log.warn('Error loading next infinite batch', err);
        } finally {
            this._isLoadingMore = false;
            this._showInfiniteLoading(false);
        }
    },

    /**
     * =========================================================================
     * SCHEDULE LIBRARY IDLE PREFETCH
     * =========================================================================
     * Schedules a low-priority background idle prefetch. Silently streams the
     * subsequent slice of items ahead of time so media is already decoded and
     * resident in memory before the user navigates or scrolls down to it.
     *
     * @param {number} [delay=400] - Inactivity delay in milliseconds before triggering
     * =========================================================================
     */
    _scheduleLibraryIdlePrefetch(delay = 400) {
        if (this._libraryIdlePrefetchTimer) clearTimeout(this._libraryIdlePrefetchTimer);
        this._libraryIdlePrefetchTimer = setTimeout(() => {
            this._libraryIdlePrefetchTimer = null;
            if (this._isDestroyed || !this.state.isInfinite || this.state._hasMoreInfinite === false) return;
            if (this.state.totalRecordCount > 0 && this.state.items.length >= this.state.totalRecordCount) return;

            // Defer if scroll animation is actively in flight
            if (
                scrollController.isVerticalAnimating ||
                (window.__scrollController && window.__scrollController.isAnimating)
            ) {
                const onScrollFinish = () => {
                    eventBus.off('scroll:finished', onScrollFinish);
                    if (!this._isDestroyed && !this._suspended) {
                        this._scheduleLibraryIdlePrefetch(200);
                    }
                };
                eventBus.on('scroll:finished', onScrollFinish);
                return;
            }

            this._loadNextInfiniteBatch(true);
        }, delay);
    }
};
