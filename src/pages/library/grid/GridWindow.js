import { scrollController } from '../../../ui/ScrollController.js';
import { GRID_SCROLL_READ_LATER } from '../LibraryConfig.js';

export const GridWindow = {
    /**
     * =========================================================================
     * SCHEDULE GRID EVALUATION (shared by focus:changed + scroll)
     * =========================================================================
     * Single rAF-backed evaluation point that handles both D-pad navigation
     * (via _gridFocusElement) and mouse/magic remote scrolling (via
     * _gridScrollTop). Uses one pending flag + one rAF ID so at most one
     * evaluation executes per frame, regardless of how many input events fire.
     *
     * Both focus:changed and scroll handlers delegate to this method, storing
     * their latest input on shared state before scheduling. The downstream
     * _evaluateGrid() reads the most current values from both sources.
     * =========================================================================
     */
    _scheduleGridEval() {
        if (this._gridEvalPending) return;
        this._gridEvalPending = true;
        this._gridEvalFrameId = requestAnimationFrame(() => {
            this._gridEvalFrameId = null;
            this._gridEvalPending = false;
            this._evaluateGrid();
        });
    },

    /**
     * =========================================================================
     * GRID WINDOW EXPANSION FOR TARGET FOCUS ITEM
     * =========================================================================
     * Ensures that the target focus item AND a healthy forward buffer of rows
     * ahead of it (below it in the viewport) are rendered in the DOM.
     *
     * Without appending forward buffer rows, focus lands on the very last card
     * in the rendered window, leaving the rest of the screen below it completely
     * blank and empty until the user scrolls or moves.
     *
     * @param {string|null} targetId - Item ID to locate
     * @param {number} [targetIndex=-1] - Optional fallback index
     * @returns {number} The resolved itemIndex, or -1 if not found
     * =========================================================================
     */
    _ensureGridWindowEncompassesItem(targetId, targetIndex = -1) {
        // Guard: Verify grid and item collection exist
        const grid = this.$('#library-grid');
        if (!grid || !this.state.items || !this.state.items.length) {
            return -1;
        }

        const columns = this.state._gridColumns || 7;
        let itemIndex = -1;

        // Locate item index by unique ID
        if (targetId) {
            const targetStr = String(targetId);
            itemIndex = this.state.items.findIndex(
                (item) => String(item.Id) === targetStr || String(item.id) === targetStr
            );
        }

        // Fallback to numeric index if ID match failed
        if (itemIndex < 0 && targetIndex >= 0 && targetIndex < this.state.items.length) {
            itemIndex = targetIndex;
        }

        // Item could not be located in current items array
        if (itemIndex < 0) {
            return -1;
        }

        // Synchronize virtual row pool directly to encompass the target card
        const currentRow = Math.floor(itemIndex / columns);
        this._syncVirtualGrid(currentRow, itemIndex);

        // Pre-emptively record target item index so the focus direction evaluator starts from this card
        this._lastFocusItemIndex = itemIndex;

        // Proactively stream next batch if approaching end of loaded array in infinite mode
        const prefetchThreshold = this.state.items.length - columns * 4;
        const hasMore =
            this.state._hasMoreInfinite !== false &&
            (!this.state.totalRecordCount || this.state.items.length < this.state.totalRecordCount);
        if (this.state.isInfinite && itemIndex >= prefetchThreshold && hasMore) {
            this._loadNextInfiniteBatch();
        }

        return itemIndex;
    },

    /**
     * =========================================================================
     * EVALUATE GRID BOUNDARIES (merged focus + scroll evaluation)
     * =========================================================================
     * Runs at most once per frame via _scheduleGridEval(). Evaluates grid
     * append/prepend boundaries based on the user's current position.
     *
     * CRITICAL PRIORITY: If a scroll event is pending (_gridScrollTop is not
     * null), the SCROLL-based evaluation runs. This is the correct priority
     * for webOS magic-remote / mouse-wheel users who scroll WITHOUT changing
     * focus: focus:changed never fires during their scrolling, so focus-based
     * evaluation alone would never append rows and the grid would appear
     * stuck at its initial chunk (the reported "only 5 rows" bug).
     *
     * When no scroll input is pending, focus-based evaluation (D-pad)
     * determines the position instead.
     * =========================================================================
     */
    _evaluateGrid() {
        const grid = this.$('#library-grid');
        if (!grid || !document.contains(grid)) return;

        const currentColumns = this.state._gridColumns;
        if (!currentColumns) return;

        const scrollContainer = this.$('#library-scroll-container') || this.el?.querySelector('.page-content');
        const focusedElement = this._gridFocusElement;

        // Guard against grid window eviction and recalculation while focus restoration is in progress
        if (this._isRestoringFocus) {
            return;
        }

        // ------------------------------------------------------------------
        // PRIORITY 1: Focus-based evaluation (D-pad navigation)
        // ------------------------------------------------------------------
        // When navigation is driven by D-pad, the user's active focus element
        // is the single source of truth for viewport positioning.
        // Intermediate scroll events fired by smooth scrolling during D-pad
        // moves represent mid-flight animations, NOT the user's intended position.
        // Deriving grid boundaries from mid-flight scrollTop during smooth scroll
        // would evict the very rows the user is scrolling towards!
        // ------------------------------------------------------------------
        if (this._pendingFocusEval && focusedElement && grid.contains(focusedElement)) {
            this._pendingFocusEval = false;
            this._gridScrollTop = null; // Consume scroll input so mid-flight animation doesn't desync window
            this._pendingScrollEval = false;

            const allCards = grid.querySelectorAll('.media-card');
            let domIndex = -1;
            for (let i = 0; i < allCards.length; i++) {
                if (allCards[i] === focusedElement) {
                    domIndex = i;
                    break;
                }
            }
            if (domIndex >= 0) {
                const itemIndex = this.state.gridWindowStart + domIndex;

                // Direction isolation: only append when moving down,
                // only prepend when moving up (prevents oscillation)
                this._lastFocusItemIndex = itemIndex;

                // Proactively stream next batch silently when within 10 rows of end of loaded array
                const prefetchThreshold = this.state.items.length - currentColumns * 10;
                const hasMore =
                    this.state._hasMoreInfinite !== false &&
                    (!this.state.totalRecordCount || this.state.items.length < this.state.totalRecordCount);
                if (this.state.isInfinite && itemIndex >= prefetchThreshold && hasMore) {
                    this._loadNextInfiniteBatch(true);
                } else if (this.state.isInfinite && hasMore) {
                    // Reschedule background idle prefetch so pipeline stays ahead
                    this._scheduleLibraryIdlePrefetch(500);
                }

                const currentRow = Math.floor(itemIndex / currentColumns);
                // Synchronize virtual row pool directly to active row and card
                this._syncVirtualGrid(currentRow, itemIndex);
                return;
            }
        }

        // ------------------------------------------------------------------
        // PRIORITY 2: Scroll-based evaluation (mouse wheel / magic remote / touch)
        // ------------------------------------------------------------------
        // Runs when scrolling without changing D-pad focus (webOS magic remote,
        // mouse wheel, or touch fling). Focus:changed does not fire during wheel
        // scrolling, so scroll position determines grid window bounds and chunk loading.
        // ------------------------------------------------------------------
        if (scrollContainer && this._gridScrollTop !== null) {
            // Guard: If programmatic vertical scroll animation is actively in flight,
            // ignore intermediate scroll events so we do not evict cards based on transient coordinates.
            if (scrollController.isVerticalAnimating && focusedElement && grid.contains(focusedElement)) {
                this._gridScrollTop = null;
                this._pendingScrollEval = false;
                return;
            }

            const scrollTop =
                this._gridScrollTop === GRID_SCROLL_READ_LATER
                    ? scrollContainer.scrollTop || window.pageYOffset || document.documentElement.scrollTop || 0
                    : this._gridScrollTop;
            this._gridScrollTop = null; // Consume the scroll input
            this._pendingScrollEval = false;

            const rowHeight = this.state.gridCardRowHeight || this._measureGridRowHeight(grid, currentColumns) || 350;

            // Direction tracking
            this._lastGridScrollTop = scrollTop;

            // Calculate grid container top offset relative to scrollContainer
            let gridTop = 0;
            let el = grid;
            while (el && el !== scrollContainer && el !== document.body) {
                gridTop += el.offsetTop || 0;
                el = el.offsetParent;
            }

            const scrolledPastGridTop = Math.max(0, scrollTop - gridTop);
            const totalRows = Math.ceil(this.state.items.length / currentColumns);
            const derivedRow = Math.min(totalRows - 1, Math.floor(scrolledPastGridTop / rowHeight));

            // Keep the focus-based direction cursor in sync if a card is currently focused
            let focusedIndex = null;
            if (focusedElement && grid.contains(focusedElement)) {
                const allCards = grid.querySelectorAll('.media-card');
                for (let i = 0; i < allCards.length; i++) {
                    if (allCards[i] === focusedElement) {
                        focusedIndex = this.state.gridWindowStart + i;
                        this._lastFocusItemIndex = focusedIndex;
                        break;
                    }
                }
            }

            // Proactively stream next batch silently when within 10 rows of end of loaded array
            const hasMoreToFetch =
                this.state._hasMoreInfinite !== false &&
                (!this.state.totalRecordCount || this.state.items.length < this.state.totalRecordCount);
            if (this.state.isInfinite && totalRows - derivedRow <= 10 && hasMoreToFetch) {
                this._loadNextInfiniteBatch(true);
            } else if (this.state.isInfinite && hasMoreToFetch) {
                // Reschedule background idle prefetch while scrolling
                this._scheduleLibraryIdlePrefetch(500);
            }

            if (derivedRow >= 0 && derivedRow < totalRows) {
                const targetIndexForSync = !this._isManualScroll && focusedIndex !== null ? focusedIndex : null;
                this._syncVirtualGrid(derivedRow, targetIndexForSync);
            }
        }
    },

    /**
     * Backward-compatible alias for legacy callers
     */
    _syncGridWindow(grid, items, columns, currentRow, targetItemIndex = null) {
        this._syncVirtualGrid(currentRow, targetItemIndex);
    }
};
