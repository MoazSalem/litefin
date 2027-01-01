import CardRenderer from '../../../utils/CardRenderer.js';
import { lazyLoader } from '../../../utils/LazyLoader.js';

export const GridCards = {
    /**
     * =========================================================================
     * GRID CARD HTML GENERATOR (shared by append and prepend)
     * =========================================================================
     * Produces the HTML string for a slice of items[], using the render context
     * stored by _renderGrid so we don't re-derive card type / width / orientation.
     * @param {Array} items - Subset of the full items array to render
     * @returns {string} HTML string
     * =========================================================================
     */
    _buildGridChunkHtml(items) {
        const ctx = this.state._gridRenderContext || {};
        const isLandscape = ctx.isLandscape || false;
        const resolvedCardType = ctx.resolvedCardType || 'poster';
        const cardWidth = ctx.cardWidth || null;

        /*
         * ====================================================================
         * Card Orientation & Metarow Configuration
         * ====================================================================
         * Card renders in landscape orientation when in thumb or banner mode,
         * or when in a landscape collection unless in list or portrait mode.
         * List mode cards display rich metadata on the right edge.
         * ====================================================================
         */
        const isCardLandscape =
            this.state.viewMode === 'thumb' ||
            this.state.viewMode === 'banner' ||
            (isLandscape &&
                this.state.viewMode !== 'list' &&
                this.state.viewMode !== 'poster' &&
                this.state.viewMode !== 'small-poster');

        return items
            .map((item) =>
                CardRenderer.createCardHtml(item, {
                    isLandscape: isCardLandscape,
                    type: this.state.viewMode === 'banner' ? 'banner' : resolvedCardType,
                    contextType:
                        this.state.libraryId === 'seerr' || this.state.libraryInfo?.CollectionType === 'seerr'
                            ? 'discover'
                            : this.state.viewType === 'Upcoming'
                              ? 'upcoming'
                              : this.state.viewType === 'Albums'
                                ? 'music'
                                : 'library',
                    showMeta: !isLandscape && this.state.viewMode === 'list',
                    isGrid: true,
                    cardWidth: cardWidth
                })
            )
            .join('');
    },

    /**
     * =========================================================================
     * MEASURE GRID ROW HEIGHT (cached)
     * =========================================================================
     * Reads the vertical distance between the first and second card row by
     * comparing offsetTop values. Includes any CSS gap/margin automatically.
     * Result is cached in state.gridCardRowHeight so we only force layout once.
     * @param {HTMLElement} grid
     * @param {number} columns
     * @returns {number|null} Row height in px, or null if not yet measurable
     * =========================================================================
     */
    _measureGridRowHeight(grid, columns) {
        if (this.state.gridCardRowHeight) return this.state.gridCardRowHeight;

        const firstCard = grid.querySelector('.media-card');
        if (!firstCard) return null;

        // Calculate exact vertical footprint: card height plus row margin
        const cardHeight = firstCard.offsetHeight;
        let marginBottom = 0;
        try {
            const style = window.getComputedStyle(firstCard);
            marginBottom = parseFloat(style.marginBottom) || 0;
        } catch (_) {
            marginBottom = 0;
        }

        const calculatedHeight = cardHeight + marginBottom;
        if (calculatedHeight > 0) {
            this.state.gridCardRowHeight = calculatedHeight;
            return calculatedHeight;
        }

        // Fallback default estimates per view mode if layout has not yet painted
        const isListView = this.state.viewMode === 'list';
        const fallback = isListView ? 132 : this.state.viewMode === 'banner' ? 180 : 380;
        return fallback;
    },

    /**
     * Stamps explicit pixel widths on dynamic-mode cards for ultra-legacy
     * runtimes that lack native CSS custom properties (--grid-columns) or
     * reliable calc() support. No-op on modern/legacy tiers.
     * @param {NodeList|HTMLElement[]} cards
     * @private
     */
    _applyUltraLegacyCardWidths(cards) {
        if (!cards || !cards.length) return;
        const tier = document.documentElement.getAttribute('data-layout-tier');
        const hasNativeCssVars =
            typeof window !== 'undefined' &&
            window.CSS &&
            typeof window.CSS.supports === 'function' &&
            window.CSS.supports('(--a: 0)');
        if (tier !== 'ultra-legacy' && hasNativeCssVars) return;
        if (this.state.gridMode !== 'dynamic' || this.state.viewMode === 'list') return;

        const cardWidth = this.state._gridRenderContext?.cardWidth;
        if (!cardWidth || cardWidth <= 0) return;

        for (let i = 0; i < cards.length; i++) {
            // Use 'important' to override .library-grid.mode-dynamic .media-card's !important calc() width
            cards[i].style.setProperty('width', `${cardWidth}px`, 'important');
            cards[i].style.setProperty('margin-right', '20px', 'important');
        }
    },

    _hookGridCards(newCards, eagerLoad = false) {
        if (!newCards || !newCards.length) return;

        this._applyUltraLegacyCardWidths(newCards);

        /*
         * Iterate through all newly inserted card elements and connect them
         * to the lightweight observers without blocking critical navigation.
         * Grid images are not given to the IntersectionObserver: the grid loads the
         * rows around the focus or scroll position itself (_loadVisibleGridRows,
         * _loadAfterFastScroll), and an observer on every pooled image recomputed
         * its intersections on every frame of a glide (Samsung Tizen 9: ~1.3 ms per frame).
         */
        for (let i = 0; i < newCards.length; i++) {
            const card = newCards[i];
            const img = card.querySelector('img[data-src]');
            if (img && eagerLoad) {
                // Eagerly force-load initial visible cards on initial render
                lazyLoader.forceLoad(img, true);
            }
            // Register shimmer skeleton with pause observer to conserve TV GPU layers
            const shimmer = card.querySelector('.card-image.skeleton-shimmer');
            if (shimmer && lazyLoader && lazyLoader._shimmerObserver) {
                lazyLoader._shimmerObserver.observe(shimmer);
            }
        }
    },

    /**
     * =========================================================================
     * GRID CHUNK FORWARDER (backward compatibility)
     * =========================================================================
     * Delegates directly to _syncVirtualGrid to maintain compatibility with any
     * legacy callers without mutating the DOM destructively or forcing reflows.
     * =========================================================================
     */
    _appendGridChunk(grid, items, columns) {
        if (!grid || !items || !items.length) return false;

        // Keep container height strictly synchronized with newly available total records
        const rowHeight = this.state.gridCardRowHeight || this._measureGridRowHeight(grid, columns) || 350;
        const totalRows = Math.ceil(items.length / (columns || 1));
        grid.style.height = `${totalRows * rowHeight}px`;

        const currentRow = this._currentEndRow != null ? this._currentEndRow + 1 : 0;
        this._syncVirtualGrid(currentRow);
        return (this._currentEndRow || 0) < totalRows - 1;
    },

    /**
     * =========================================================================
     * GRID CHUNK PREPENDER (backward compatibility)
     * =========================================================================
     * Delegates directly to _syncVirtualGrid to maintain compatibility with any
     * legacy callers without mutating the DOM destructively or forcing reflows.
     * =========================================================================
     */
    _prependGridChunk(grid, items, columns) {
        if (!grid || !items || !items.length) return false;

        // Keep container height strictly synchronized with newly available total records
        const rowHeight = this.state.gridCardRowHeight || this._measureGridRowHeight(grid, columns) || 350;
        const totalRows = Math.ceil(items.length / (columns || 1));
        grid.style.height = `${totalRows * rowHeight}px`;

        const currentRow = this._currentStartRow != null ? Math.max(0, this._currentStartRow - 1) : 0;
        this._syncVirtualGrid(currentRow);
        return (this._currentStartRow || 0) > 0;
    }
};
