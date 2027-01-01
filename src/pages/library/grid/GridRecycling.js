import { focusManager } from '../../../ui/FocusManager.js';
import { scrollController } from '../../../ui/ScrollController.js';
import { lazyLoader } from '../../../utils/LazyLoader.js';

export const GridRecycling = {
    /**
     * =========================================================================
     * O(1) NODE RECYCLING VIRTUAL GRID SYNCHRONIZER
     * =========================================================================
     * Synchronizes the fixed DOM row pool (.virtual-grid-row) with the active
     * viewport position. Instead of allocating/destroying DOM cards or adjusting
     * flex spacer heights, off-screen row elements are detached and repositioned
     * to the opposite boundary using pure CSS position: absolute.
     *
     * • Downward navigation: The top off-screen row is detached, re-pointed to
     *   the new bottom row, populated with new cards, and appended to the grid.
     * • Upward navigation: The bottom off-screen row is detached, re-pointed to
     *   the new top row, populated with new cards, and prepended before row 0.
     * • Batch jumps (alphabet rail / fast page navigation): Pool rows are
     *   re-indexed in a single linear pass around the target row without
     *   intermediate layout thrashing.
     *
     * Because DOM rows are moved in and out of the grid element in strict
     * sequential order, FocusManager's querySelectorAll('.media-card') remains
     * perfectly sorted in row-major order across the entire rendered window.
     *
     * @param {number} currentRow - The active row index (0-based)
     * @param {number|null} [targetItemIndex=null] - Specific focused item index
     * =========================================================================
     */
    _syncVirtualGrid(currentRow, targetItemIndex = null) {
        const grid = this.$('#library-grid');
        const items = this.state.items;
        const columns = this.state._gridColumns;
        if (!grid || !items || !items.length || !columns) return;
        // A deferred re-centering always uses the latest position
        if (this._deferredGridSync) this._deferredGridSync = [currentRow, targetItemIndex];

        // Synchronize real-time Alphabet Rail button indicator
        this._updateAlphaPickerActiveLetter(currentRow, items, columns, targetItemIndex);

        const totalRows = Math.ceil(items.length / columns);
        const isListView = this.state.viewMode === 'list';
        const isSkipLazy = !this.state.isInfinite && this.state.limit < 60;
        const POOL_ROWS = isSkipLazy ? totalRows : this._gridPoolRows || (isListView ? 22 : 14);

        /*
         * Ensure rows currently entering or visible at the bottom of the viewport
         * are loaded immediately on legacy engines (e.g. Tizen 3/4) where
         * IntersectionObserver is absent or unreliable inside overflow containers.
         */
        if (!isSkipLazy) {
            this._loadVisibleGridRows(grid, currentRow, totalRows);
        }

        // If total rows fit entirely within the pool (or skip lazy mode is active),
        // all cards exist in the DOM and no row recycling is needed.
        if (isSkipLazy || totalRows <= POOL_ROWS) {
            return;
        }

        const BUFFER_ABOVE = this._gridBufferAbove || (isListView ? 6 : 4);
        const poolRows = Math.min(totalRows, POOL_ROWS);
        const rowHeight = this.state.gridCardRowHeight || this._measureGridRowHeight(grid, columns) || 350;

        // Compute ideal start and end row indices bounded within valid library range
        let idealStartRow = Math.max(0, currentRow - BUFFER_ABOVE);
        let idealEndRow = idealStartRow + poolRows - 1;
        if (idealEndRow >= totalRows) {
            idealEndRow = totalRows - 1;
            idealStartRow = Math.max(0, idealEndRow - poolRows + 1);
        }

        let startRow = this._currentStartRow != null ? this._currentStartRow : 0;
        let endRow = this._currentEndRow != null ? this._currentEndRow : startRow + poolRows - 1;

        // Guard: If the pool already encompasses the ideal window, no DOM mutation needed
        if (startRow === idealStartRow && endRow === idealEndRow) {
            return;
        }

        const rowNodes = grid.querySelectorAll('.virtual-grid-row');
        if (!rowNodes.length) return;

        // Detect large jumps (e.g. alphabet letter jump or fast page scroll)
        // If the jump delta exceeds half the pool, perform an O(N) full re-index
        if (Math.abs(idealStartRow - startRow) >= Math.floor(poolRows / 2)) {
            // Rebuilding the rows destroys the focused card; remember its item so focus
            // can stay on it (it fell back to the first card, rows above, after a batch load)
            let keepFocusIndex = -1;
            const focused = focusManager.getFocused();
            if (focused && grid.contains(focused)) {
                const before = grid.querySelectorAll('.media-card');
                for (let i = 0; i < before.length; i++) {
                    if (before[i] === focused) {
                        keepFocusIndex = this.state.gridWindowStart + i;
                        break;
                    }
                }
            }

            const rowsArray = Array.from(rowNodes);
            for (let i = 0; i < rowsArray.length; i++) {
                const targetRowIndex = idealStartRow + i;
                const rowEl = rowsArray[i];
                const rowStart = targetRowIndex * columns;
                const rowEnd = Math.min(items.length, (targetRowIndex + 1) * columns);
                const chunkItems = items.slice(rowStart, rowEnd);

                rowEl.dataset.rowIndex = targetRowIndex;
                rowEl.style.top = `${targetRowIndex * rowHeight}px`;
                rowEl.innerHTML = this._buildGridChunkHtml(chunkItems);
                delete rowEl.dataset.skeleton;
                rowEl.removeAttribute('data-skeleton');
            }

            this._currentStartRow = idealStartRow;
            this._currentEndRow = idealStartRow + rowsArray.length - 1;
            this.state.gridWindowStart = idealStartRow * columns;
            this.state.gridWindowEnd = Math.min(items.length, (this._currentEndRow + 1) * columns);

            this._hookGridCards(grid.querySelectorAll('.media-card'), false);
            // Guarantee immediate image loading for the visible rows at the jump target
            this._loadVisibleGridRows(grid, currentRow, totalRows);
            // Restore focus/navigation state immediately across the re-indexed grid
            focusManager.invalidateCache('library-grid');
            if (keepFocusIndex >= this.state.gridWindowStart && keepFocusIndex < this.state.gridWindowEnd) {
                const card = grid.querySelectorAll('.media-card')[keepFocusIndex - this.state.gridWindowStart];
                if (card) {
                    this._refocusingGrid = true;
                    try {
                        focusManager.focusElement(card, { skipScroll: true });
                    } finally {
                        this._refocusingGrid = false;
                    }
                }
            }
            // Schedule speculative lookahead image pre-warm after the navigation frame settles
            this._schedulePreWarm(this._currentEndRow + 1, 1);
            return;
        }

        // Incremental recycling for continuous scrolling and step-by-step D-pad navigation
        let domChanged = false;

        // While content is gliding, rebuild only the rows needed now (the screen
        // around the focus plus the next press); the rest of the re-centering waits
        // until the glide ends. Rebuilding off-screen rows mid-glide forced a heavy
        // main-thread frame into the motion on every press (TV: repeated frames).
        let limitDownStart = idealStartRow;
        let limitUpStart = idealStartRow;
        const gliding = scrollController.isAnimating;
        if (gliding) {
            const NEEDED_BELOW = 4;
            const NEEDED_ABOVE = 2;
            limitDownStart = Math.min(idealStartRow, startRow + Math.max(0, currentRow + NEEDED_BELOW - endRow));
            limitUpStart = Math.max(idealStartRow, startRow - Math.max(0, startRow - (currentRow - NEEDED_ABOVE)));
        }

        // Navigate DOWN: recycle top rows to the bottom
        while (startRow < limitDownStart && endRow < totalRows - 1) {
            const topRow = grid.firstElementChild;
            if (!topRow || !topRow.classList.contains('virtual-grid-row')) break;

            const nextRowIndex = endRow + 1;
            const rowStart = nextRowIndex * columns;
            const rowEnd = Math.min(items.length, (nextRowIndex + 1) * columns);
            const chunkItems = items.slice(rowStart, rowEnd);

            topRow.dataset.rowIndex = nextRowIndex;
            topRow.style.top = `${nextRowIndex * rowHeight}px`;
            topRow.innerHTML = this._buildGridChunkHtml(chunkItems);
            delete topRow.dataset.skeleton;
            topRow.removeAttribute('data-skeleton');

            // Detach and append to the bottom to maintain ascending row-major order
            grid.appendChild(topRow);

            startRow++;
            endRow++;
            domChanged = true;

            // Register cards with observers without synchronous image force-load
            this._hookGridCards(topRow.querySelectorAll('.media-card'), false);
        }

        // Navigate UP: recycle bottom rows to the top
        while (startRow > limitUpStart && startRow > 0) {
            const bottomRow = grid.lastElementChild;
            if (!bottomRow || !bottomRow.classList.contains('virtual-grid-row')) break;

            const prevRowIndex = startRow - 1;
            const rowStart = prevRowIndex * columns;
            const rowEnd = Math.min(items.length, (prevRowIndex + 1) * columns);
            const chunkItems = items.slice(rowStart, rowEnd);

            bottomRow.dataset.rowIndex = prevRowIndex;
            bottomRow.style.top = `${prevRowIndex * rowHeight}px`;
            bottomRow.innerHTML = this._buildGridChunkHtml(chunkItems);
            delete bottomRow.dataset.skeleton;
            bottomRow.removeAttribute('data-skeleton');

            // Detach and prepend before the first row to maintain ascending order
            grid.insertBefore(bottomRow, grid.firstElementChild);

            startRow--;
            endRow--;
            domChanged = true;

            // Register cards with observers without synchronous image force-load
            this._hookGridCards(bottomRow.querySelectorAll('.media-card'), false);

            /*
             * IMMEDIATE RE-ENTRY LOAD
             * When scrolling UP, prepended rows immediately cross into the visible
             * screen area. Force-loading images on entering recycled rows ensures
             * returning to previously visited cards renders art without blank popping.
             */
            const enteringImgs = bottomRow.querySelectorAll('img[data-src]');
            for (let j = 0; j < enteringImgs.length; j++) {
                lazyLoader.forceLoad(enteringImgs[j]);
            }
        }

        this._currentStartRow = startRow;
        this._currentEndRow = endRow;
        this.state.gridWindowStart = startRow * columns;
        this.state.gridWindowEnd = Math.min(items.length, (endRow + 1) * columns);

        if (domChanged) {
            // Restore focus/navigation state immediately across the recycled grid
            focusManager.invalidateCache('library-grid');
            // Schedule speculative lookahead image pre-warming after the navigation frame
            this._schedulePreWarm(endRow + 1, 1);
        }

        // Finish the re-centering once nothing moves (latest position wins)
        if (startRow !== idealStartRow) {
            this._deferredGridSync = [currentRow, targetItemIndex];
            if (!this._cancelDeferredGridSync) {
                this._cancelDeferredGridSync = scrollController.whenIdle(() => {
                    this._cancelDeferredGridSync = null;
                    const pending = this._deferredGridSync;
                    this._deferredGridSync = null;
                    if (pending && !this._suspended && this.$('#library-grid')) {
                        this._syncVirtualGrid(pending[0], pending[1]);
                    }
                });
            }
        }
    }
};
