import { storage } from '../../utils/StorageService.js';

export const RowSizing = {
    /**
     * Compute optimal VirtualCardRow sizing (visibleCount / initialWindow)
     * based on actual card dimensions and viewport width.
     *
     * Card widths mirror the constants in VirtualCardRow constructor:
     *   Classic: landscape=400, portrait=240, margin=24
     *   Modern:  landscape=600, portrait=225, square=338, margin=40
     *   Scale factor from user preference (pref:classicCardSizeScale or
     *   pref:modernCardSizeScale).
     *
     * visibleCount = viewport + 2 (small buffer for smooth scrolling),
     * clamped to [6, 10]. This keeps DOM/GPU memory light on TV hardware
     * while giving enough lookahead for comfortable right-scrolling.
     *
     * initialWindow matches visibleCount so boot render and the first
     * interaction window are identical — no sudden DOM expansion on
     * the first right-press.
     *
     * @param {boolean} isLandscape
     * @param {string} cardType
     * @param {number} [containerWidth=0] - Measured row container width in
     *   design-canvas px (already unaffected by root display-scale zoom).
     * @returns {{ visibleCount: number, initialWindow: number }}
     */
    _computeRowSizing(isLandscape, cardType, containerWidth = 0) {
        const mediaLayout = document.documentElement.getAttribute('data-layout-media-rows');
        const isModern = mediaLayout === 'modern';
        const isExpanded = mediaLayout === 'expanded';
        const isModernPosters = mediaLayout === 'modern-posters';
        const isExpanding = mediaLayout === 'expanding';
        const VIEWPORT_WIDTH = this._getRowSizingWidth(containerWidth);
        const SIDE_PADDING = 60;
        const MAX_VISIBLE = Math.ceil(parseInt(storage.getItem('pref:homeRowsLimit') || 12, 10) * 0.8);

        let itemWidth, itemMargin;

        if (isExpanded) {
            const scale = parseFloat(storage.getItem('pref:expandedCardSizeScale')) || 1.2;

            if (cardType === 'square' || cardType === 'artist' || (isExpanded && cardType === 'person')) {
                itemWidth = Math.round(223 * scale);
            } else {
                itemWidth = Math.round(396 * scale);
            }
            itemMargin = Math.round(26 * scale);
        } else if (isModern || isModernPosters) {
            const scale = isModernPosters
                ? parseFloat(storage.getItem('pref:modernPostersCardSizeScale')) || 1.2
                : parseFloat(storage.getItem('pref:modernCardSizeScale')) || 1.2;

            if (cardType === 'square' || cardType === 'artist') {
                itemWidth = Math.round(223 * scale);
                itemMargin = Math.round(26 * scale);
            } else if (isLandscape) {
                itemWidth = Math.round(396 * scale);
                itemMargin = Math.round(26 * scale);
            } else {
                itemWidth = Math.round(212 * scale);
                itemMargin = Math.round(26 * scale);
            }
        } else if (isExpanding) {
            const scale = parseFloat(storage.getItem('pref:expandingCardSizeScale')) || 1.0;

            if (isLandscape) {
                itemWidth = Math.round(468 * scale);
            } else if (cardType === 'square' || cardType === 'artist') {
                itemWidth = Math.round(264 * scale);
            } else {
                itemWidth = Math.round(175.5 * scale);
            }
            itemMargin = Math.round(31 * scale);
        } else {
            const scale = parseFloat(storage.getItem('pref:classicCardSizeScale')) || 1.0;
            itemWidth = Math.round((isLandscape ? 400 : 240) * scale);
            itemMargin = Math.round(24 * scale);
        }

        const totalItemWidth = itemWidth + itemMargin;
        const usableWidth = Math.max(1, VIEWPORT_WIDTH - SIDE_PADDING * 2);
        // Round up so a partially visible card at the right edge is counted as
        // visible; otherwise the row can stop one card short and leave a gap.
        const visibleInViewport = Math.max(1, Math.ceil(usableWidth / totalItemWidth));

        // Viewport + 2 small buffer, clamped [6, 10]. initialWindow matches visibleCount
        // so the first right-press doesn't trigger a sudden DOM expansion.
        const visibleCount = Math.max(6, Math.min(MAX_VISIBLE, visibleInViewport + 2));
        const initialWindow = visibleCount;

        return { visibleCount, initialWindow };
    },

    /**
     * Resolve the row sizing width in design-canvas pixels.
     *
     * Uses the measured row container width when available. Falls back to the
     * viewport width divided by the active root display-scale zoom — CSS zoom
     * on <html> makes the raw window.innerWidth smaller than the layout canvas,
     * which otherwise undercounts how many cards fit on auto-scaled displays.
     *
     * @param {number} [containerWidth=0] - Measured container width
     * @returns {number} Width in design-canvas pixels
     * @private
     */
    _getRowSizingWidth(containerWidth = 0) {
        if (containerWidth > 0) return containerWidth;

        const rawWidth = window.innerWidth || 1920;
        let zoom = 1;
        try {
            if (typeof getComputedStyle === 'function') {
                zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
            }
            if (zoom === 1 && document.documentElement?.style) {
                const inlineZoom = parseFloat(document.documentElement.style.zoom);
                if (inlineZoom > 0) zoom = inlineZoom;
            }
        } catch (_) {
            // Ignore getComputedStyle failures on restricted platforms
        }
        return rawWidth / (zoom > 0 ? zoom : 1);
    }
};
