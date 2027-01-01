import { focusManager } from '../../../ui/FocusManager.js';
import { layoutManager } from '../../../ui/LayoutManager.js';
import { state } from '../../../core/StateManager.js';
import { eventBus } from '../../../core/EventBus.js';
import { GRID_SCROLL_READ_LATER } from '../LibraryConfig.js';

export const GridNavigation = {
    _registerGridNavigation(grid, columns) {

        // Calculate expected alpha visibility (avoids DOM race conditions with _updateHeaderVisibility)
        const collectionType = this.state.libraryInfo?.CollectionType;
        const viewType = this.state.viewType;
        const isMovieMain = collectionType === 'movies' && viewType === 'Items';
        const isTVMain = collectionType === 'tvshows' && viewType === 'Items';
        const isMusicMain =
            collectionType === 'music' &&
            (viewType === 'Albums' || viewType === 'Artists' || viewType === 'AlbumArtists' || viewType === 'Songs');
        const isCollections = (collectionType === 'boxsets' || collectionType === 'playlists') && viewType === 'Items';
        const isFolderMain = this.state.isFolderLibrary && viewType === 'Items';
        const isEpisodes = viewType === 'Episodes';
        const isAlphaVisible =
            isMovieMain || isTVMain || isMusicMain || isEpisodes || isCollections || isFolderMain || this._isSubView();

        // Update Alpha Picker navigation to point to grid based on current orientation
        const isRightPosNav = layoutManager.getAlphaPickerPosition() === 'right';
        if (isAlphaVisible) {
            if (isRightPosNav) {
                focusManager.register('alpha-picker', this.$('#alpha-picker'), {
                    orientation: 'vertical',
                    leaveUp: 'library-controls',
                    leaveDown: null,
                    leaveLeft: 'library-grid',
                    leaveRight: null,
                    enterTo: 'active-element'
                });
            } else {
                focusManager.register('alpha-picker', this.$('#alpha-picker'), {
                    orientation: 'horizontal',
                    leaveUp: 'library-controls',
                    leaveDown: 'library-grid',
                    leaveLeft: 'sidebar',
                    leaveRight: null,
                    enterTo: 'active-element'
                });
            }
        }

        // Re-register focus for grid items
        const currentColumns = this.state.viewMode === 'list' ? 1 : columns;

        // When alpha selector is on the right, pressing UP goes straight to controls
        let gridLeaveUp = 'library-controls';
        if (!isRightPosNav && isAlphaVisible) {
            gridLeaveUp = 'alpha-picker';
        }

        focusManager.register('library-grid', grid, {
            orientation: 'grid',
            columns: currentColumns,
            leaveUp: gridLeaveUp,
            leaveDown:
                this.state.isInfinite && this.state.items.length < this.state.totalRecordCount
                    ? null
                    : this.state.isInfinite
                      ? null
                      : 'library-pagination',
            leaveLeft: 'sidebar',
            leaveRight: isRightPosNav && isAlphaVisible ? 'alpha-picker' : null,
            selector: '.media-card',
            scrollOffsetTop: 100,

            // =================================================================
            // VIRTUAL GRID EDGE GUARD
            // =================================================================
            // When the user presses UP on the first rendered DOM row, FocusManager
            // would normally fire leaveUp because no card exists above in the DOM.
            // But if gridWindowStart > 0 there ARE real items above — they were
            // just evicted from the DOM to keep the node count small.
            //
            // We intercept the UP move here (before FocusManager acts on it),
            // prepend the missing rows back into the DOM, and return false.
            // FocusManager then re-queries the grid (cache was invalidated by
            // _hookGridCards) and finds the card directly above — allowing it
            // to move focus there naturally, just as if the rows had always been
            // in the DOM. The result: no accidental focus jumps to tabs/controls
            // while holding UP through a windowed grid.
            // =================================================================
            // =================================================================
            // VIRTUAL GRID EDGE GUARDS (Up & Down)
            // =================================================================
            // When the user navigates across window boundaries, FocusManager
            // may not find the adjacent card because it was either evicted
            // or hasn't yet been appended to the DOM.
            //
            // We intercept the directional move here BEFORE FocusManager queries
            // focusables:
            //   - For UP moves on the first row: prepend evicted rows.
            //   - For DOWN moves on the last row: append the next chunk.
            //
            // Prepending/appending invalidates the FocusManager cache synchronously.
            // Returning false lets FocusManager proceed with its move, re-querying
            // the fresh DOM and landing on the new card naturally without sticking
            // or jumping out of section.
            // =================================================================
            onMove: (direction, focusedElement) => {
                if (!focusedElement) return false;

                const columns = currentColumns || 1;
                const allCards = grid.querySelectorAll('.media-card');
                let domIndex = -1;
                for (let i = 0; i < allCards.length; i++) {
                    if (allCards[i] === focusedElement) {
                        domIndex = i;
                        break;
                    }
                }
                if (domIndex < 0) return false;

                // Intercept UP navigation when on the first rendered row in the pool
                if (direction === 'up') {
                    if (domIndex < columns && (this._currentStartRow || 0) > 0) {
                        this._syncVirtualGrid(Math.max(0, (this._currentStartRow || 0) - 1));
                        return false;
                    }
                }

                // Intercept DOWN navigation when on the last rendered row in the pool
                if (direction === 'down') {
                    const totalRows = Math.ceil(this.state.items.length / columns);
                    if (domIndex + columns >= allCards.length) {
                        if ((this._currentEndRow || 0) < totalRows - 1) {
                            this._syncVirtualGrid(Math.min(totalRows - 1, (this._currentEndRow || 0) + 1));
                        } else if (this.state.isInfinite) {
                            const hasMore =
                                this.state._hasMoreInfinite !== false &&
                                (!this.state.totalRecordCount || this.state.items.length < this.state.totalRecordCount);
                            if (hasMore) {
                                this._loadNextInfiniteBatch();
                            }
                        }
                    }
                }

                return false;
            }
        });

        // ====================================================================
        // MERGED PROGRESSIVE DOM TRIGGER — shared evaluation engine
        // ====================================================================
        // Combines the two former evaluation paths (focus:changed for D-pad,
        // native scroll for mouse/magic remote) into a SINGLE rAF-backed
        // evaluation point. Both paths write their latest input to shared
        // state and call _scheduleGridEval(), which guarantees at most one
        // evaluation per frame regardless of how many input events fire.
        //
        // This eliminates:
        //   1. Double append/prepend when both scroll and focus fire in
        //      the same frame (e.g. scroll ends → focus settles on a card)
        //   2. Duplicate _syncGridWindow calls operating on stale DOM
        //   3. Separate rAF IDs competing for the same work
        // ====================================================================
        this._gridEvalPending = false;
        this._gridEvalFrameId = null;
        this._gridFocusElement = null;
        this._gridScrollTop = null;
        this._pendingFocusEval = false;
        this._pendingScrollEval = false;

        if (this._onGridFocusChanged) {
            eventBus.off('focus:changed', this._onGridFocusChanged);
        }
        this._onGridFocusChanged = (element) => {
            if (this._suspended || !element || !grid.contains(element)) return;
            if (!element.classList.contains('media-card')) return;

            // Direct D-pad focus takes precedence over manual scroll tracking
            this._isManualScroll = false;
            this._lastFocusTime = Date.now();
            // The grid putting focus back after a re-index is not a press
            if (!this._refocusingGrid) this._noteGridPress();

            this._gridFocusElement = element;
            this._pendingFocusEval = true;
            this._scheduleGridEval();
        };
        eventBus.on('focus:changed', this._onGridFocusChanged);

        const scrollContainer = this.$('#library-scroll-container') || this.el.querySelector('.page-content');
        if (scrollContainer) {
            // Clean up any previously attached scroll/wheel/touch handlers
            if (this._onGridScroll) {
                scrollContainer.removeEventListener('scroll', this._onGridScroll);
                window.removeEventListener('scroll', this._onGridScroll);
                scrollContainer.removeEventListener('wheel', this._onGridWheel);
                scrollContainer.removeEventListener('touchmove', this._onGridTouch);
            }
            this._lastGridScrollTop = 0;
            this._onGridScroll = () => {
                // The position is read in _evaluateGrid, and only when no D-pad focus drives the
                // grid: reading scrollTop here forced a style + layout pass on every press
                // (Samsung Tizen 9: 3-6 ms per press in Films) that the focus path then ignored.
                this._gridScrollTop = GRID_SCROLL_READ_LATER;
                this._pendingScrollEval = true;
                this._scheduleGridEval();
            };
            this._onGridWheel = () => {
                // Mark manual scroll active when user spins wheel or magic remote
                this._isManualScroll = true;
                this._lastManualScrollTime = Date.now();
                this._gridScrollTop =
                    scrollContainer.scrollTop || window.pageYOffset || document.documentElement.scrollTop || 0;
                this._pendingScrollEval = true;
                this._scheduleGridEval();
            };
            this._onGridTouch = () => {
                // Mark manual scroll active when user touch-flings or drags
                this._isManualScroll = true;
                this._lastManualScrollTime = Date.now();
            };
            scrollContainer.addEventListener('scroll', this._onGridScroll, { passive: true });
            window.addEventListener('scroll', this._onGridScroll, { passive: true });
            scrollContainer.addEventListener('wheel', this._onGridWheel, { passive: true });
            scrollContainer.addEventListener('touchmove', this._onGridTouch, { passive: true });
        }

        // Register pagination footer — the grid's leaveDown points here.
        // Without this registration the section is a ghost and focus is silently
        // dropped when the user presses DOWN from the last grid row.
        focusManager.register('library-pagination', this.$('#library-pagination'), {
            orientation: 'horizontal',
            leaveUp: 'library-grid',
            leaveLeft: 'sidebar',
            selector: 'button:not(:disabled)',
            enterTo: 'default-element' // Land on first enabled (Prev or Next)
        });

        const hasTabs = this.$('#library-tabs')?.style.display !== 'none';
        // When alpha selector is on the right, controls point DOWN to grid and RIGHT to alpha-picker
        let controlsLeaveDownNav = 'library-grid';
        if (!isRightPosNav && isAlphaVisible) {
            controlsLeaveDownNav = 'alpha-picker';
        }

        this.registerFocusSection('library-controls', this.$('#library-controls'), {
            orientation: 'horizontal',
            leaveUp: hasTabs ? 'library-tabs' : null,
            leaveDown: controlsLeaveDownNav,
            leaveLeft: 'sidebar',
            leaveRight: isRightPosNav && isAlphaVisible ? 'alpha-picker' : null,
            selector: 'button'
        });

        // Ensure focus goes to first element in grid if subview and NOT restoring focus and user hasn't moved
        if (this._isSubView() && !this._pendingNavState && !state.has(this._getCacheKey())) {
            requestAnimationFrame(() => {
                // If user already moved focus via D-pad while loading, do not override their cursor
                if (this._initTimestamp && focusManager.getLastMoveTime() > this._initTimestamp) {
                    return;
                }
                const currentFocus = focusManager.getFocused();
                if (!currentFocus || !document.contains(currentFocus)) {
                    const firstItem = grid.querySelector('.media-card');
                    if (firstItem) {
                        focusManager.setActiveSection('library-grid', false);
                        focusManager.focusElement(firstItem, { instantScroll: true });
                    }
                }
            });
        }
    }
};
