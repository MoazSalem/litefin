import { bindMediaActions } from '../../ui/MediaCardActions.js';
import CardRenderer from '../../utils/CardRenderer.js';
import { animeMarkerService } from '../../utils/AnimeMarkerService.js';
import { storage } from '../../utils/StorageService.js';

export const LibrarySession = {
    _initializeLibraryState() {
        // --- State Management ---
        this.state = {
            libraryId: null,
            libraryInfo: null,
            viewType: 'Items', // 'Items', 'Suggestions', 'Favorites', 'Trailers', etc.

            // Query Params
            sortBy: 'SortName',
            sortOrder: 'Ascending',
            filters: {}, // E.g. { IsUnplayed: true, Genres: 'Action,Comedy' }
            nameStartsWith: null, // For Alpha Picker

            // Pagination
            startIndex: 0,
            isInfinite: storage.getItem('pref:libraryPageSize') === 'unlimited',
            limit:
                storage.getItem('pref:libraryPageSize') === 'unlimited'
                    ? 100
                    : parseInt(storage.getItem('pref:libraryPageSize') || 50, 10),
            totalRecordCount: 0,

            // Data Cache
            items: [],

            /*
             * ---------------------------------------------------------------
             * VIRTUAL GRID WINDOW STATE
             * ---------------------------------------------------------------
             * Instead of rendering all N items at once, we maintain a sliding
             * "window" of DOM nodes. Only items[gridWindowStart..gridWindowEnd-1]
             * exist in the DOM at any time. A spacer <div> at the top of the
             * grid holds the height of the removed top rows so scroll position
             * is not disturbed when items are evicted.
             *
             *   gridWindowStart  — first item index currently in DOM
             *   gridWindowEnd    — one past the last item index currently in DOM
             *   gridCardRowHeight — measured height of one card row (px), cached
             * ---------------------------------------------------------------
             */
            gridWindowStart: 0,
            gridWindowEnd: 0,
            gridCardRowHeight: null,

            alphaPickerChars: '#ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''),

            /*
             * View Mode: controls how the main grid renders cards.
             * Persisted per-library via StorageService key:
             *   pref:library:viewMode:<libraryId>
             *
             * Valid values:
             *   'poster'       — 2:3 portrait card (default for most libraries)
             *   'small-poster' — tighter portrait card (~150px wide, ~10 per row)
             *   'thumb'        — 16:9 landscape card (~330px, ~5 per row)
             *   'banner'       — full-width horizontal strip with small thumbnail
             *   'list'         — full-width row with thumb + title + meta on right
             *
             * Music libraries default to 'square' (album-cover style), which maps to
             * CardRenderer type 'square' rather than adding a 6th viewMode constant.
             */
            // Initialize view mode with user-configured global default (fallback to 'poster')
            viewMode: storage.getItem('pref:defaultLibraryViewMode') || 'poster',
            gridMode: 'dynamic',
            // Default column count resolved dynamically from configured default
            gridColumns: 7
        };
    },

    _startLibrarySession() {
        const refresh = () => this._loadItems();
        bindMediaActions(this, {
            groups: () => {
                const items = this.state.items || [];
                return Array.isArray(items[0]?.items) ? items.map(row => row.items) : [items];
            },
            accept: card => !!card.closest('#library-content') && this.state.viewType !== 'Networks',
            remember: (card, section) => this._saveState(section, card.dataset.itemId),
            refresh,
            afterUpdate: (_, action) => {
                const filters = this.state.filters || {};
                if (action === 'favorite' ? filters.IsFavorite || this.state.viewType === 'Favorites'
                    : filters.IsPlayed || filters.IsUnplayed) return refresh();
            }
        });

        this.setLoading(true);

        // ANDROID PORTRAIT: re-resolve grid columns when the viewport rotates.
        // Self-limiting — a no-op on TVs/unscaled viewports (see handler).
        this._boundViewportColumnsChanged = this._onViewportColumnsChanged.bind(this);
        window.addEventListener('resize', this._boundViewportColumnsChanged, { passive: true });

        // Reset alphabet quick-jump offset cache on fresh library load
        this._scrollLetterSeq = 0;
        this._letterOffsetCache = new Map();
        this._letterOffsetCache.set('#', 0);
        this.state.libraryId = this.params.id;

        // Auto-refresh library cards when series anime markers resolve in background
        this._markerUnsub = animeMarkerService.onMarkersLoaded(() => {
            if (this._isDestroyed) return;
            const hasEpisodes =
                this.state.viewType === 'Episodes' || this.state.items?.some((i) => i.Type === 'Episode');
            if (hasEpisodes) {
                CardRenderer.clearCache();
                const grid = this.$('#library-grid');
                if (grid && this.state.items?.length > 0) {
                    const columns = this.state._gridColumns || 4;
                    const currentRow =
                        this._lastFocusItemIndex != null
                            ? Math.floor(this._lastFocusItemIndex / columns)
                            : this._currentStartRow || 0;
                    this._syncVirtualGrid(currentRow, this._lastFocusItemIndex);
                }
            }
        });
    }
};
