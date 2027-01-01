import { focusManager } from '../../../ui/FocusManager.js';
import CardRenderer from '../../../utils/CardRenderer.js';
import { lazyLoader } from '../../../utils/LazyLoader.js';
import { storage } from '../../../utils/StorageService.js';

export const GridRows = {
    _mountGridRows(grid, items, columns, resolvedCardType, isLandscape) {
        /*
         * =====================================================================
         * VIRTUAL ROW POOL INITIALIZATION
         * =====================================================================
         * Instead of relying on a destructive DOM sliding window that repeatedly
         * tears down nodes and grows flex spacers, we initialize a fixed pool
         * of absolutely-positioned row tracks (.virtual-grid-row).
         *
         * The container has its full pixel height defined upfront, completely
         * eliminating spacer resizing and preventing synchronous flexbox layout
         * reflows across the entire grid during navigation.
         * =====================================================================
         */
        grid.classList.add('virtual-active');
        grid.style.position = 'relative';

        // Determine total mathematical rows and capacity for the active layout
        const totalRows = Math.ceil(items.length / columns);
        const isListView = this.state.viewMode === 'list';
        /*
         * DIRECT RENDERING & SKIP LAZY LOADING MODE
         * If the page limit is below 60 items (accommodating last-row alignment for 50 items),
         * we bypass standard IntersectionObserver lazy loading and sliding row recycling.
         * All rows are placed into the DOM upfront, allowing instant D-pad navigation
         * and native GPU scrolling without continuous main-thread layout thrashing.
         */
        const isSkipLazy = !this.state.isInfinite && this.state.limit < 60;
        // A page of fixed size (at most 150 items) keeps all its rows. Recycling rows rebuilt
        // a row's cards and reloaded their posters on almost every single press, while the
        // scroll ran (Samsung Tizen 9, Films, slow presses: repeated frames 8.0 -> 4.8% at
        // 100 items, 5.0 -> 1.9% at 150). Infinite scroll keeps the smaller pools below.
        // Modern-tier engines outside Low VRAM mode only: older engines may keep every
        // decoded poster of the page in memory, so they keep recycling rows.
        const keepAllRows = !isSkipLazy && !this.state.isInfinite && this._canKeepAllGridRows();
        // prettier-ignore
        const POOL_ROWS = isSkipLazy || keepAllRows ? totalRows : (isListView ? 22 : 14);
        let poolRows = Math.min(totalRows, POOL_ROWS);
        this._gridPoolRows = keepAllRows ? totalRows : null;
        this._gridBufferAbove = null;

        // Reset virtual window and row tracking cursors
        this._currentStartRow = 0;
        this._currentEndRow = Math.max(0, poolRows - 1);
        this.state.gridWindowStart = 0;
        this.state.gridWindowEnd = Math.min(items.length, poolRows * columns);
        this.state._hasMoreInfinite = true;
        this.state.gridCardRowHeight = null; // Invalidate cached row height for fresh layout

        // Reset direction cursors so previous scroll state does not misfire
        this._lastFocusItemIndex = 0;
        this._lastGridScrollTop = 0;

        // Reserve viewport clearance at bottom in unlimited mode so last row can center
        grid.style.paddingBottom = this.state.isInfinite ? 'calc(100vh - 250px)' : '';

        /*
         * =====================================================================
         * EAGER VIEWPORT INITIALIZATION + PROGRESSIVE BUFFER HYDRATION
         * =====================================================================
         * Spreading card DOM construction across animation frames completely
         * eliminates the synchronous main-thread freeze on low-power TV chipsets.
         *
         * The visible viewport rows (EAGER_ROWS) are populated with real media cards
         * immediately so the initial frame paints in < 16ms and visible posters
         * start loading without socket contention.
         *
         * Deferred buffer rows in the pool are initially seeded with lightweight
         * skeleton tracks (preserving layout geometry) and hydrated frame-by-frame
         * via requestAnimationFrame before the user can scroll to them.
         * =====================================================================
         */
        const EAGER_ROWS = isListView ? 6 : 3;
        const eagerRowsCount = Math.min(poolRows, EAGER_ROWS);
        const viewMode = this.state.viewMode || 'poster';
        // Match deferred skeleton row geometry to 1:1 square cards in music libraries
        const skeletonViewMode = resolvedCardType === 'square' ? 'square' : viewMode;
        const cardLabelStyle = storage.getItem('pref:cardLabelStyle') || 'default';
        const skeletonHideLabels = cardLabelStyle === 'hidden';

        // Build initial pool: in skip-lazy mode (< 60 items), render all rows with media cards upfront
        let rowsHtml = '';
        for (let r = 0; r < poolRows; r++) {
            const rowStart = r * columns;
            const rowEnd = Math.min(items.length, (r + 1) * columns);
            const rowItems = items.slice(rowStart, rowEnd);

            if (isSkipLazy || r < eagerRowsCount) {
                rowsHtml += `<div class="virtual-grid-row" data-row-index="${r}">${this._buildGridChunkHtml(rowItems)}</div>`;
            } else {
                rowsHtml += `<div class="virtual-grid-row" data-row-index="${r}" data-skeleton="true">${CardRenderer.createSkeletonHtml(rowItems.length, isLandscape, skeletonViewMode, skeletonHideLabels)}</div>`;
            }
        }
        grid.innerHTML = rowsHtml;

        // Ultra-Legacy engines lack native CSS variables (--grid-columns) and may
        // drop unprefixed calc() on dynamic cards. Stamp explicit pixel widths
        // before measuring rowHeight so initial layout and pooling agree.
        this._applyUltraLegacyCardWidths(grid.querySelectorAll('.media-card'));

        // Eagerly measure row step geometry while initial DOM elements are fresh
        const rowHeight = this._measureGridRowHeight(grid, columns) || (isListView ? 132 : 380);

        // Tall rows (at most 3 per screen, e.g. the default poster grid): a smaller pool,
        // rows focus-3 .. focus+5, still covers the screen and what a glide needs (focus-2 ..
        // focus+4). Every pooled card is a compositor layer, and each main frame pays for
        // all of them (Samsung Tizen 9, Films: 14 -> 7 rows took ~3 ms off every frame).
        const TALL_ROW_POOL = 9;
        if (
            !isSkipLazy &&
            !keepAllRows &&
            !isListView &&
            poolRows > TALL_ROW_POOL &&
            rowHeight * 3 >= (window.innerHeight || 1080)
        ) {
            const pooled = grid.querySelectorAll('.virtual-grid-row');
            for (let r = TALL_ROW_POOL; r < pooled.length; r++) grid.removeChild(pooled[r]);
            poolRows = TALL_ROW_POOL;
            this._gridPoolRows = TALL_ROW_POOL;
            this._gridBufferAbove = 3;
            this._currentEndRow = poolRows - 1;
            this.state.gridWindowEnd = Math.min(items.length, poolRows * columns);
        } else if (!isSkipLazy && poolRows < totalRows) {
            // Short rows (banner, list, many columns): more rows fit above a focused row at the
            // bottom of the screen than the default buffer keeps, which left the top of the
            // screen empty. Keep a screenful above the focused row and one below it.
            const perScreen = Math.ceil((window.innerHeight || 1080) / rowHeight);
            const bufferAbove = Math.max(isListView ? 6 : 4, perScreen);
            const wanted = Math.min(totalRows, Math.max(poolRows, bufferAbove + perScreen + 2));
            if (bufferAbove > (isListView ? 6 : 4)) this._gridBufferAbove = bufferAbove;
            if (wanted > poolRows) {
                let extraHtml = '';
                for (let r = poolRows; r < wanted; r++) {
                    const rowItems = items.slice(r * columns, Math.min(items.length, (r + 1) * columns));
                    extraHtml += `<div class="virtual-grid-row" data-row-index="${r}" data-skeleton="true">${CardRenderer.createSkeletonHtml(rowItems.length, isLandscape, skeletonViewMode, skeletonHideLabels)}</div>`;
                }
                grid.insertAdjacentHTML('beforeend', extraHtml);
                poolRows = wanted;
                this._gridPoolRows = wanted;
                this._currentEndRow = poolRows - 1;
                this.state.gridWindowEnd = Math.min(items.length, poolRows * columns);
            }
        }

        // Assign explicit absolute top positions to all pool rows
        const rowElements = grid.querySelectorAll('.virtual-grid-row');
        for (let r = 0; r < rowElements.length; r++) {
            rowElements[r].style.top = `${r * rowHeight}px`;
        }

        // Fix container height upfront to reflect total library geometry
        grid.style.height = `${totalRows * rowHeight}px`;

        // Cancel any pending progressive hydration from a previous render
        if (this._progressiveHydrationFrameId) {
            cancelAnimationFrame(this._progressiveHydrationFrameId);
            this._progressiveHydrationFrameId = null;
        }

        // Cancel any pending idle chunk queue from a previous render
        this._cancelIdleChunkQueue();

        if (isSkipLazy) {
            /*
             * =================================================================
             * SKIP LAZY LOADING PIPELINE (LOW PAGE LIMIT < 60 ITEMS)
             * =================================================================
             * For small paginated batches (e.g. 50 items):
             * 1. All cards exist in the DOM from Frame 1 for instant D-pad navigation.
             * 2. Instead of dumping all 50 src attributes simultaneously (which would
             *    flood sockets and cause a decoding freeze), load the first 14 items
             *    (the visible screen) immediately on Frame 1.
             * 3. Progressively load the remaining 36 items in chunks of 10 using
             *    requestIdleCallback (or a 50ms setTimeout chain).
             * 4. By the time the user scrolls down two rows, the rest of the page
             *    is already loaded and decoded in GPU memory.
             * 5. LazyLoader.observer is completely bypassed for the grid, allowing
             *    butter-smooth native GPU scrolling with 0ms JavaScript overhead.
             * =================================================================
             */
            const allCards = grid.querySelectorAll('.media-card');

            // Hook shimmer observer for off-screen cards while bypassing LazyLoader.observer
            this._hookGridCards(allCards, false);

            // Immediately load visible viewport items (first 14 cards)
            const initialCount = Math.min(14, allCards.length);
            for (let i = 0; i < initialCount; i++) {
                const img = allCards[i].querySelector('img[data-src]');
                if (img) {
                    lazyLoader.forceLoad(img, true);
                }
            }

            // Schedule remaining cards in background idle chunks of 10
            if (allCards.length > initialCount) {
                this._scheduleIdleImageChunks(allCards, initialCount);
            }
        } else {
            // Register initial eager cards with image observer and lazy loader (eagerLoad = true for viewport)
            // prettier-ignore
            this._hookGridCards(grid.querySelectorAll('.virtual-grid-row:not([data-skeleton="true"]) .media-card'), true);

            // Progressively hydrate remaining buffer rows frame-by-frame
            let nextHydrateRow = eagerRowsCount;
            const hydrateNextChunk = () => {
                if (this._isDestroyed || nextHydrateRow >= poolRows) return;
                const rowsToHydrate = Math.min(2, poolRows - nextHydrateRow);
                for (let i = 0; i < rowsToHydrate; i++) {
                    const r = nextHydrateRow + i;
                    const rowEl = grid.querySelector(`.virtual-grid-row[data-row-index="${r}"]`);
                    if (rowEl && rowEl.dataset.skeleton === 'true') {
                        const rowStart = r * columns;
                        const rowEnd = Math.min(items.length, (r + 1) * columns);
                        const chunkItems = items.slice(rowStart, rowEnd);
                        rowEl.innerHTML = this._buildGridChunkHtml(chunkItems);
                        delete rowEl.dataset.skeleton;
                        rowEl.removeAttribute('data-skeleton');
                        this._hookGridCards(rowEl.querySelectorAll('.media-card'), false);
                    }
                }
                nextHydrateRow += rowsToHydrate;
                if (nextHydrateRow < poolRows) {
                    this._progressiveHydrationFrameId = requestAnimationFrame(hydrateNextChunk);
                } else {
                    this._progressiveHydrationFrameId = null;
                    focusManager.invalidateCache('library-grid');
                    // Pool is fully hydrated: schedule lookahead image pre-warm & idle prefetch
                    this._schedulePreWarm(poolRows, 1);
                    if (keepAllRows) this._loadAllGridPosters(grid);
                    if (this.state.isInfinite && this.state.items.length < (this.state.totalRecordCount || 0)) {
                        this._scheduleLibraryIdlePrefetch(400);
                    }
                }
            };

            if (nextHydrateRow < poolRows) {
                this._progressiveHydrationFrameId = requestAnimationFrame(hydrateNextChunk);
            } else {
                this._schedulePreWarm(poolRows, 1);
                if (keepAllRows) this._loadAllGridPosters(grid);
                if (this.state.isInfinite && this.state.items.length < (this.state.totalRecordCount || 0)) {
                    this._scheduleLibraryIdlePrefetch(400);
                }
            }
        }
    }
};
