import { focusManager } from '../../../ui/FocusManager.js';
import { scrollController } from '../../../ui/ScrollController.js';
import { lazyLoader } from '../../../utils/LazyLoader.js';
import { platformInfo } from '../../../utils/PlatformInfo.js';
import { storage } from '../../../utils/StorageService.js';

export const GridPosters = {
    /**
     * Fast scrolling (a held button, or presses as quick as one): rows pass by faster
     * than their posters can load and appear, and that image work is most of the
     * dropped frames (Samsung Tizen 9 TV, holding Down in a 195-film grid: 16-17%
     * repeated frames with images, 6% without). While presses come this fast no image
     * starts loading and the cards keep a plain placeholder; once they stop, the rows
     * are loaded nearest to the focus first, one row per frame.
     * @private
     */
    _noteGridPress() {
        // Presses closer together than this count as fast (Settings > Performance, 150-250 ms)
        const fastSetting = parseInt(storage.getItem('pref:libraryFastScrollMs'), 10);
        const FAST_PRESS_MS = fastSetting >= 100 && fastSetting <= 400 ? fastSetting : 175;
        // Stopped = no press for this long. Longer than FAST_PRESS_MS: tapping is not even,
        // and one slower tap ended fast mode mid-scroll and loaded a screen of images while
        // the presses went on (Samsung Tizen 9, Films, taps 180-290 ms apart: 35 image
        // requests during the taps -> 0, frames made late 10% -> 2.5%).
        const STOPPED_MS = 500;
        const now = performance.now();
        const fast = this._lastGridPressAt !== undefined && now - this._lastGridPressAt < FAST_PRESS_MS;
        this._lastGridPressAt = now;
        if (!fast && !this._fastScroll) return;

        this._fastScroll = true;
        // Expires by itself, so a page left mid-scroll never blocks images elsewhere
        lazyLoader.holdLoadsUntil = now + STOPPED_MS + 600;
        if (this._fastLoadFrame) {
            cancelAnimationFrame(this._fastLoadFrame);
            this._fastLoadFrame = null;
        }
        clearTimeout(this._fastScrollTimer);
        this._fastScrollTimer = setTimeout(() => {
            this._fastScrollTimer = null;
            this._cancelFastScrollIdle = scrollController.whenIdle(() => {
                this._cancelFastScrollIdle = null;
                this._loadAfterFastScroll();
            });
        }, STOPPED_MS);
    },

    /**
     * Whether a fixed-size page may keep all its grid rows (and load all its posters):
     * modern-tier engines outside Low VRAM mode.
     * @returns {boolean}
     * @private
     */
    _canKeepAllGridRows() {
        if (platformInfo.isLegacyEngine || platformInfo.layoutTier !== 'modern') return false;
        return document.documentElement.getAttribute('data-low-vram') !== 'true';
    },

    /**
     * Setting "Load All Posters When a Library Opens" (off by default): once a fixed-size
     * page has built its rows, every poster of the page is put in place, one row per idle
     * moment (never during a scroll), nearest to the focus first. The first pass through
     * the page then scrolls like a page seen before, instead of loading and revealing
     * posters while it moves. The poster files are already in memory (poster pre-load);
     * the browser keeps decoded copies in its own size-limited cache.
     * @param {HTMLElement} grid
     * @private
     */
    _loadAllGridPosters(grid) {
        if (storage.getItem('pref:libraryLoadAllPosters') !== 'true') return;
        if (this._cancelLoadAllPosters) this._cancelLoadAllPosters();
        const step = () => {
            this._cancelLoadAllPosters = null;
            if (this._isDestroyed || this._suspended || !grid.isConnected) return;
            // Fast scrolling holds image loads: try again once it has stopped
            const held = lazyLoader.holdLoadsUntil - performance.now();
            if (held > 0) {
                const timer = setTimeout(() => {
                    this._cancelLoadAllPosters = scrollController.whenIdle(step);
                }, held + 50);
                this._cancelLoadAllPosters = () => clearTimeout(timer);
                return;
            }
            const pendingRows = [];
            const rows = grid.querySelectorAll('.virtual-grid-row');
            for (let i = 0; i < rows.length; i++) {
                if (rows[i].querySelector('img[data-src]:not(.loaded):not([data-lazy-loading])'))
                    pendingRows.push(rows[i]);
            }
            if (!pendingRows.length) return;
            const focused = grid.querySelector('.media-card.focused');
            const focusRowEl = focused && focused.closest('.virtual-grid-row');
            const focusRow = focusRowEl ? parseInt(focusRowEl.dataset.rowIndex, 10) || 0 : 0;
            let nearest = pendingRows[0];
            for (let i = 1; i < pendingRows.length; i++) {
                const d = Math.abs((parseInt(pendingRows[i].dataset.rowIndex, 10) || 0) - focusRow);
                if (d < Math.abs((parseInt(nearest.dataset.rowIndex, 10) || 0) - focusRow)) nearest = pendingRows[i];
            }
            const imgs = nearest.querySelectorAll('img[data-src]:not(.loaded)');
            for (let i = 0; i < imgs.length; i++) lazyLoader.forceLoad(imgs[i]);
            this._cancelLoadAllPosters = scrollController.whenIdle(step);
        };
        this._cancelLoadAllPosters = scrollController.whenIdle(step);
    },

    /** @private */
    _loadAfterFastScroll() {
        this._fastScroll = false;
        lazyLoader.holdLoadsUntil = 0;
        const grid = this.$('#library-grid');
        if (!grid || this._suspended || this._isDestroyed) return;

        const rows = Array.from(grid.querySelectorAll('.virtual-grid-row'));
        const focused = focusManager.getFocused();
        const focusRow = focused && grid.contains(focused) ? focused.closest('.virtual-grid-row') : null;
        const center = Math.max(0, rows.indexOf(focusRow));
        // Focus row first, then alternately below and above it
        const order = rows
            .map((row, i) => ({ row, d: i >= center ? (i - center) * 2 : (center - i) * 2 + 1 }))
            .sort((a, b) => a.d - b.d)
            .map((o) => o.row);

        const step = () => {
            this._fastLoadFrame = null;
            if (this._fastScroll || this._suspended || this._isDestroyed) return;
            const row = order.shift();
            if (!row) return;
            if (row.isConnected) {
                const imgs = row.querySelectorAll('img[data-src]');
                for (let i = 0; i < imgs.length; i++) lazyLoader.forceLoad(imgs[i]);
            }
            if (order.length) this._fastLoadFrame = requestAnimationFrame(step);
        };
        step();
    },

    /** @private */
    _cancelFastScroll() {
        clearTimeout(this._fastScrollTimer);
        this._fastScrollTimer = null;
        if (this._cancelFastScrollIdle) {
            this._cancelFastScrollIdle();
            this._cancelFastScrollIdle = null;
        }
        if (this._fastLoadFrame) {
            cancelAnimationFrame(this._fastLoadFrame);
            this._fastLoadFrame = null;
        }
        if (this._fastScroll) lazyLoader.holdLoadsUntil = 0;
        this._fastScroll = false;
    },

    /**
     * Loads any unloaded images in the active viewport window [currentRow - 1 .. currentRow + 3].
     * Ensures rows entering from below load reliably on legacy TV engines where
     * IntersectionObserver cannot track overflow-scrolled virtual tracks.
     *
     * @param {HTMLElement} grid - The #library-grid container
     * @param {number} currentRow - Active 0-based row index
     * @param {number} totalRows - Total rows in the current item list
     * @private
     */
    _loadVisibleGridRows(grid, currentRow, totalRows) {
        const visibleBottomRow = Math.min(totalRows - 1, currentRow + 3);
        // While the camera glides, only the rows that can be on screen load now; the rows
        // below wait until the glide ends (still off screen then, so nothing visible
        // changes). An image that arrived mid-glide was decoded, rasterized and uploaded
        // while the screen moved (Samsung Tizen 9, Films, posters already in the memory
        // cache: 12 single presses 47 -> 5 repeated frames).
        let lastRow = visibleBottomRow;
        if (scrollController.isAnimating) {
            lastRow = Math.min(visibleBottomRow, currentRow + 1);
            this._deferredRowLoad = { grid, currentRow, totalRows };
            if (!this._cancelDeferredRowLoad) {
                this._cancelDeferredRowLoad = scrollController.whenIdle(() => {
                    this._cancelDeferredRowLoad = null;
                    const pending = this._deferredRowLoad;
                    this._deferredRowLoad = null;
                    if (pending && !this._isDestroyed && pending.grid.isConnected) {
                        this._loadVisibleGridRows(pending.grid, pending.currentRow, pending.totalRows);
                    }
                });
            }
        }
        for (let r = Math.max(0, currentRow - 1); r <= lastRow; r++) {
            const rowEl = grid.querySelector(`.virtual-grid-row[data-row-index="${r}"]`);
            if (!rowEl || rowEl.dataset.skeleton === 'true') continue;

            const imgs = rowEl.querySelectorAll('img[data-src]');
            for (let j = 0; j < imgs.length; j++) {
                lazyLoader.forceLoad(imgs[j]);
            }
        }
    }
};
