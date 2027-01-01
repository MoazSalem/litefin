import { storage } from '../../../utils/StorageService.js';
import { log } from '../LibraryConfig.js';

export const LibraryColumns = {
    _getDefaultColumnsForMode(mode) {
        // Supported grid column options map for each distinct layout mode
        const colOptionsMap = {
            poster: [4, 5, 6, 7],
            'small-poster': [8, 9, 10, 12],
            thumb: [3, 4, 5, 6],
            banner: [2, 3, 4, 5],
            list: [1]
        };

        // Check if user has explicitly saved a default column preference for this layout mode
        const savedModeCols = parseInt(storage.getItem(`pref:defaultLibraryGridColumns:${mode}`), 10);
        const validOpts = colOptionsMap[mode] || [];
        if (validOpts.includes(savedModeCols)) {
            return savedModeCols;
        }

        // Check generic global default column setting if the target mode matches the active default view mode
        const defaultViewMode = storage.getItem('pref:defaultLibraryViewMode') || 'poster';
        if (mode === defaultViewMode) {
            const genericSavedCols = parseInt(storage.getItem('pref:defaultLibraryGridColumns'), 10);
            if (validOpts.includes(genericSavedCols)) {
                return genericSavedCols;
            }
        }

        // Fall back to native Litefin standard static column counts
        switch (mode) {
            case 'small-poster':
                return 9;
            case 'thumb':
                return 4;
            case 'banner':
                return 3;
            case 'list':
                return 1;
            case 'poster':
            default:
                return 7;
        }
    },

    /**
     * Single source of truth for the effective dynamic-grid column count.
     * Used by _renderGrid, the chunk-size computation, AND the Android
     * portrait rotation handler, so every consumer always agrees.
     * Reproduces the stock resolution (user preference > forced-landscape
     * thumb > default-per-mode) and then applies the ANDROID PORTRAIT
     * override, which returns null for landscape viewports so stock values
     * pass through untouched.
     * @param {string} viewMode - Current grid view mode
     * @returns {number} Effective column count for the current viewport.
     * @private
     */
    _resolveDynamicGridColumns(viewMode) {
        const isForcedLandscape =
            this.state.viewType === 'Episodes' ||
            this.state.viewType === 'Upcoming' ||
            this.state.viewType === 'Networks' ||
            this.params.includeItemTypes === 'Episode';
        const effectiveMode = isForcedLandscape ? 'thumb' : viewMode;
        let columns = this.state.gridColumns;
        if (isForcedLandscape && viewMode !== 'thumb') {
            const isSeerr = this.state.libraryId === 'seerr' || this.state.libraryInfo?.CollectionType === 'seerr';
            const savedThumbCols = parseInt(
                storage.getItem(
                    isSeerr ? 'pref:seerr:gridColumns:thumb' : `pref:library:gridColumns:${this.state.libraryId}:thumb`
                ),
                10
            );
            columns = !isNaN(savedThumbCols) ? savedThumbCols : this._getDefaultColumnsForMode('thumb');
        } else if (!columns) {
            columns = this._getDefaultColumnsForMode(effectiveMode);
        }
        // ANDROID PORTRAIT: phone column counts on the scaled portrait canvas
        // (bigger posters, vertical scrolling). Landscape viewports return
        // null here — every stock value passes through unchanged.
        const portraitCols = this._getPortraitColumnOverride(effectiveMode);
        if (portraitCols) columns = portraitCols;
        return columns;
    },

    /**
     * ANDROID PORTRAIT rotation handler. The --grid-columns custom property
     * is computed once at render time, so rotating the device would leave
     * the grid sized for the previous orientation. Re-renders the grid from
     * cached items (no refetch) — but ONLY when the effective column count
     * for the current viewport actually differs. TVs never fire resize
     * events and unscaled viewports resolve stock counts, so this is a
     * no-op everywhere except a scaled Android viewport that rotated.
     * @private
     */
    _onViewportColumnsChanged() {
        try {
            const grid = this.$('#library-grid');
            if (!grid || !grid.classList.contains('mode-dynamic')) return;
            if (!this.state.items || this.state.items.length === 0) return;

            const expected = this._resolveDynamicGridColumns(this.state.viewMode);
            const current = parseInt(grid.style.getPropertyValue('--grid-columns'), 10);
            if (!isNaN(current) && expected && expected !== current) {
                this._renderGrid(this.state.items);
                return;
            }

            // When the window resizes without changing column count (e.g. desktop
            // window drag), dynamic cards scale proportionally via CSS while
            // virtual-grid-row top offsets still use the cached rowHeight.
            // Re-measure and reposition rows so scaled cards never overlap.
            if (grid.classList.contains('virtual-active')) {
                if (this._resizeRelayoutTimer) {
                    clearTimeout(this._resizeRelayoutTimer);
                }
                this._resizeRelayoutTimer = setTimeout(() => {
                    this._resizeRelayoutTimer = null;
                    if (this._isDestroyed) return;
                    const activeGrid = this.$('#library-grid');
                    if (!activeGrid || !activeGrid.classList.contains('virtual-active')) return;

                    const prevHeight = this.state.gridCardRowHeight;
                    this.state.gridCardRowHeight = null;
                    const cols = this.state._gridColumns || current || 5;
                    const newHeight = this._measureGridRowHeight(activeGrid, cols);
                    if (!newHeight || newHeight === prevHeight) return;

                    const rowNodes = activeGrid.querySelectorAll('.virtual-grid-row');
                    for (let i = 0; i < rowNodes.length; i++) {
                        const rowEl = rowNodes[i];
                        const rowIdx = parseInt(rowEl.dataset.rowIndex, 10);
                        if (!isNaN(rowIdx)) {
                            rowEl.style.top = `${rowIdx * newHeight}px`;
                        }
                    }

                    const totalRows = Math.ceil(this.state.items.length / cols);
                    activeGrid.style.height = `${totalRows * newHeight}px`;
                }, 60);
            }
        } catch (e) {
            log.warn('Grid rotation re-render failed:', e);
        }
    },

    _getPortraitColumnOverride(mode) {
        try {
            // Only the Android shell sets data-litefin-scaled (display scaling)
            if (!document.documentElement.hasAttribute('data-litefin-scaled')) return null;
            // Landscape viewports keep stock column counts
            if (window.innerWidth >= window.innerHeight) return null;
            switch (mode) {
                case 'poster':
                    return 3;
                case 'small-poster':
                    return 4;
                case 'thumb':
                    return 2;
                case 'banner':
                    return 2;
                default:
                    return null; // 'list' and unknown modes untouched
            }
        } catch (_) {
            return null;
        }
    }
};
